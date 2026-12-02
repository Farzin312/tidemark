'use client';

import { Loader2, Mic, MicOff, Square, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, consentGate, errorMessage, type ConsentGate } from '../../lib/client/api';
import { fmtClock } from '../../lib/client/format';
import { useNow } from '../../lib/client/hooks';
import { CONSENT_COPY, grantConsent } from '../../lib/client/vision';
import { IconLiveBars } from '../ui/CadenceIcons';
import { cx } from '../ui/kit';

/**
 * Voice capture with a real `MediaRecorder` + a live 16-bar waveform driven by an `AnalyserNode`.
 *
 * Server STT (`POST /api/v1/voice/transcribe`) is tried first. If the instance has no STT adapter the
 * browser's Web Speech API transcript (captured in parallel) is used instead, and the UI says so.
 * It never fails silently: every dead end ends in a visible sentence and the keyboard still works.
 *
 * A remote STT model needs the `remote_stt` consent. When the server answers `CONSENT_REQUIRED` the recording is
 * kept in memory and the notice offers one tap: allow, then transcribe the same audio — nothing is re-recorded.
 */

const BARS = 16;

interface RecognitionAlternative {
  transcript: string;
  confidence: number;
}
interface RecognitionResult {
  isFinal: boolean;
  0: RecognitionAlternative;
}
interface RecognitionEvent {
  resultIndex: number;
  results: { length: number; [index: number]: RecognitionResult };
}
interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: RecognitionEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}
type RecognitionCtor = new () => Recognition;

function recognitionCtor(): RecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export type VoicePhase = 'idle' | 'requesting' | 'recording' | 'transcribing';

export interface VoiceTranscript {
  text: string;
  confidence?: number;
  engine: 'server' | 'browser';
}

export interface VoiceController {
  phase: VoicePhase;
  levels: number[];
  startedAt: number | null;
  interim: string;
  /** A sentence explaining the last failure or fallback; null when there is nothing to say. */
  notice: VoiceNotice | null;
  /** True while the consent is being recorded. */
  granting: boolean;
  supported: boolean;
  start: () => void;
  stop: () => void;
  cancel: () => void;
  clearNotice: () => void;
  /** Records the consent named by `notice.gate`, then transcribes the held recording (when there is one). */
  grantAndRetry: () => void;
}

export interface VoiceNotice {
  tone: 'info' | 'err';
  text: string;
  /** Set when the server refused for lack of consent: the notice then carries the one-tap "allow". */
  gate?: ConsentGate;
  /** True when a recording is held and will be transcribed right after the grant. */
  retry?: boolean;
}

function audioName(blob: Blob): string {
  return `command.${blob.type.includes('mp4') ? 'm4a' : blob.type.includes('ogg') ? 'ogg' : 'webm'}`;
}

export function useVoiceRecorder(onTranscript: (t: VoiceTranscript) => void): VoiceController {
  const [phase, setPhase] = useState<VoicePhase>('idle');
  const [levels, setLevels] = useState<number[]>(() => Array.from({ length: BARS }, () => 0));
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [interim, setInterim] = useState('');
  const [notice, setNotice] = useState<VoiceController['notice']>(null);
  const [supported, setSupported] = useState(true);
  const [granting, setGranting] = useState(false);

  /** The recording a consent gate stopped; kept only until it is transcribed, dismissed or replaced. */
  const heldRef = useRef<Blob | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const audioRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const recognitionRef = useRef<Recognition | null>(null);
  const browserText = useRef<{ final: string; confidence: number | null }>({ final: '', confidence: null });
  const cancelled = useRef(false);
  const onTranscriptRef = useRef(onTranscript);

  useEffect(() => {
    onTranscriptRef.current = onTranscript;
  });

  useEffect(() => {
    const hasRecorder = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined';
    setSupported(hasRecorder || recognitionCtor() !== null);
  }, []);

  const teardown = useCallback(() => {
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    void audioRef.current?.close().catch(() => undefined);
    audioRef.current = null;
    try {
      recognitionRef.current?.stop();
    } catch {
      /* already stopped */
    }
    recognitionRef.current = null;
    setLevels(Array.from({ length: BARS }, () => 0));
    setStartedAt(null);
    setInterim('');
  }, []);

  useEffect(() => teardown, [teardown]);

  const startRecognition = useCallback(() => {
    const Ctor = recognitionCtor();
    if (!Ctor) return false;
    try {
      const rec = new Ctor();
      rec.lang = navigator.language || 'en-US';
      rec.continuous = true;
      rec.interimResults = true;
      rec.onresult = (event) => {
        let finalText = browserText.current.final;
        let live = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const result = event.results[i];
          if (!result) continue;
          if (result.isFinal) {
            finalText = `${finalText} ${result[0].transcript}`.trim();
            browserText.current.confidence = result[0].confidence > 0 ? result[0].confidence : browserText.current.confidence;
          } else live += result[0].transcript;
        }
        browserText.current.final = finalText;
        setInterim(`${finalText} ${live}`.trim());
      };
      rec.onerror = () => undefined;
      rec.onend = () => undefined;
      rec.start();
      recognitionRef.current = rec;
      return true;
    } catch {
      return false;
    }
  }, []);

  const finish = useCallback(
    async (blob: Blob | null) => {
      const fallback = browserText.current.final.trim();
      const fallbackConfidence = browserText.current.confidence ?? undefined;
      teardown();
      if (cancelled.current) {
        setPhase('idle');
        return;
      }
      if (blob && blob.size > 0) {
        setPhase('transcribing');
        try {
          const res = await api.voice.transcribe(blob, audioName(blob));
          const text = (res?.text ?? '').trim();
          if (text) {
            setPhase('idle');
            onTranscriptRef.current({ text, confidence: res.confidence ?? undefined, engine: 'server' });
            return;
          }
          if (!fallback) {
            setNotice({ tone: 'err', text: 'No words heard — try again or type.' });
            setPhase('idle');
            return;
          }
        } catch (error) {
          const gate = consentGate(error, 'remote_stt');
          if (gate && !fallback) {
            // Keep the audio: one tap grants the consent and transcribes this same recording.
            heldRef.current = blob;
            setNotice({ tone: 'info', text: CONSENT_COPY[gate.consent_type].body, gate, retry: true });
            setPhase('idle');
            return;
          }
          if (!fallback) {
            const code = error instanceof ApiError ? ` [${error.code}]` : '';
            setNotice({ tone: 'err', text: `Speech-to-text unavailable${code}: ${errorMessage(error)}` });
            setPhase('idle');
            return;
          }
          setNotice(
            gate
              ? { tone: 'info', text: 'Transcribed by this browser — review before sending. Your speech model needs permission to be used.', gate }
              : { tone: 'info', text: 'Transcribed by this browser — review before sending.' },
          );
        }
      }
      setPhase('idle');
      if (fallback) onTranscriptRef.current({ text: fallback, confidence: fallbackConfidence, engine: 'browser' });
      else if (!blob) setNotice({ tone: 'err', text: 'No speech recognised — try again or type.' });
    },
    [teardown],
  );

  const grantAndRetry = useCallback(() => {
    const gate = notice?.gate;
    if (!gate || granting) return;
    const blob = heldRef.current;
    setGranting(true);
    void (async () => {
      try {
        await grantConsent(gate);
      } catch (error) {
        setNotice({ tone: 'err', text: `Permission wasn't saved: ${errorMessage(error)}`, gate, retry: blob !== null });
        setGranting(false);
        return;
      }
      setGranting(false);
      if (!blob) {
        setNotice({ tone: 'info', text: 'Allowed. Your next recording uses the speech model.' });
        return;
      }
      heldRef.current = null;
      setNotice(null);
      setPhase('transcribing');
      try {
        const res = await api.voice.transcribe(blob, audioName(blob));
        const text = (res?.text ?? '').trim();
        if (text) onTranscriptRef.current({ text, confidence: res.confidence ?? undefined, engine: 'server' });
        else setNotice({ tone: 'err', text: 'No words heard — try again or type.' });
      } catch (error) {
        const code = error instanceof ApiError ? ` [${error.code}]` : '';
        setNotice({ tone: 'err', text: `Speech-to-text unavailable${code}: ${errorMessage(error)}` });
      } finally {
        setPhase('idle');
      }
    })();
  }, [notice, granting]);

  const clearNotice = useCallback(() => {
    heldRef.current = null;
    setNotice(null);
  }, []);

  const start = useCallback(() => {
    if (phase !== 'idle') return;
    heldRef.current = null;
    setNotice(null);
    cancelled.current = false;
    browserText.current = { final: '', confidence: null };
    const canRecord = !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined';

    if (!canRecord) {
      // Recognition-only path (no MediaRecorder in this browser).
      if (startRecognition()) {
        setStartedAt(Date.now());
        setPhase('recording');
        setNotice({ tone: 'info', text: "Using this browser's speech recognition." });
      } else {
        setNotice({ tone: 'err', text: 'Voice input not supported in this browser.' });
      }
      return;
    }

    setPhase('requesting');
    navigator.mediaDevices
      .getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
      .then((stream) => {
        streamRef.current = stream;
        chunksRef.current = [];
        const recorder = new MediaRecorder(stream);
        recorderRef.current = recorder;
        recorder.ondataavailable = (event) => {
          if (event.data.size > 0) chunksRef.current.push(event.data);
        };
        recorder.onstop = () => void finish(new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' }));
        recorder.start(250);

        // Live waveform: 16 log-ish bands from the analyser, eased.
        const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (Ctx) {
          const ctx = new Ctx();
          audioRef.current = ctx;
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 128;
          analyser.smoothingTimeConstant = 0.72;
          ctx.createMediaStreamSource(stream).connect(analyser);
          const data = new Uint8Array(analyser.frequencyBinCount);
          let last = 0;
          const tick = (time: number) => {
            rafRef.current = requestAnimationFrame(tick);
            if (time - last < 55) return;
            last = time;
            analyser.getByteFrequencyData(data);
            const usable = Math.floor(data.length * 0.75);
            const size = Math.max(1, Math.floor(usable / BARS));
            const next: number[] = [];
            for (let b = 0; b < BARS; b++) {
              let sum = 0;
              for (let i = 0; i < size; i++) sum += data[b * size + i] ?? 0;
              next.push(Math.min(1, sum / size / 200));
            }
            setLevels(next);
          };
          rafRef.current = requestAnimationFrame(tick);
        }

        startRecognition();
        setStartedAt(Date.now());
        setPhase('recording');
      })
      .catch((error: unknown) => {
        const name = error instanceof DOMException ? error.name : '';
        setPhase('idle');
        setNotice({
          tone: 'err',
          text:
            name === 'NotAllowedError' || name === 'SecurityError'
              ? 'Microphone blocked — allow it in browser settings.'
              : name === 'NotFoundError'
                ? 'No microphone found.'
                : `Microphone couldn't start (${name || 'unknown error'}).`,
        });
      });
  }, [phase, finish, startRecognition]);

  const stop = useCallback(() => {
    if (phase !== 'recording') return;
    const recorder = recorderRef.current;
    recorderRef.current = null;
    if (recorder && recorder.state !== 'inactive') recorder.stop();
    else void finish(null);
  }, [phase, finish]);

  const cancel = useCallback(() => {
    cancelled.current = true;
    const recorder = recorderRef.current;
    recorderRef.current = null;
    if (recorder && recorder.state !== 'inactive') recorder.stop();
    else {
      teardown();
      setPhase('idle');
    }
  }, [teardown]);

  return { phase, levels, startedAt, interim, notice, granting, supported, start, stop, cancel, clearNotice, grantAndRetry };
}

/**
 * 16-bar SVG waveform. Every bar is full height and scaled from the centre line with `transform: scaleY`,
 * so level changes are composited (no layout). Under `prefers-reduced-motion` the bars hold a calm,
 * still shape and only the live bars beside the label say "recording".
 */
export function Waveform({ levels, active, className }: { levels: number[]; active: boolean; className?: string }) {
  const w = 5;
  const gap = 4;
  const height = 36;
  return (
    <svg viewBox={`0 0 ${BARS * (w + gap) - gap} ${height}`} className={className} role="img" aria-label={active ? 'Recording audio level' : 'Audio level idle'}>
      {levels.slice(0, BARS).map((level, i) => (
        <g key={i} className="motion-reduce:hidden">
          <rect className="vbar" x={i * (w + gap)} y={0} width={w} height={height} rx={w / 2} fill="currentColor" opacity={0.45 + level * 0.55} style={{ transform: `scaleY(${active ? 0.12 + level * 0.88 : 0.1})` }} />
        </g>
      ))}
      {Array.from({ length: BARS }, (_, i) => {
        const h = height * (0.22 + 0.2 * Math.abs(Math.sin(i * 0.9)));
        return <rect key={`still-${i}`} className="hidden motion-reduce:block" x={i * (w + gap)} y={(height - h) / 2} width={w} height={h} rx={w / 2} fill="currentColor" opacity={0.5} />;
      })}
    </svg>
  );
}

export function MicButton({ voice, className }: { voice: VoiceController; className?: string }) {
  const recording = voice.phase === 'recording';
  const working = voice.phase === 'requesting' || voice.phase === 'transcribing';
  if (!voice.supported) {
    return (
      <button type="button" disabled className={cx('btn btn-icon btn-quiet', className)} aria-label="Voice input not supported in this browser" title="Voice input not supported in this browser">
        <MicOff size={17} />
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={recording ? voice.stop : voice.start}
      disabled={working}
      aria-label={recording ? 'Stop recording' : 'Record a voice command'}
      aria-pressed={recording}
      className={cx('btn btn-icon', recording ? 'btn-primary' : 'btn-quiet', className)}
    >
      {recording ? <Square size={14} fill="currentColor" /> : <Mic size={17} />}
    </button>
  );
}

/** The listening strip + any notice. Renders nothing while idle with no notice. */
export function VoicePanel({ voice }: { voice: VoiceController }) {
  const now = useNow(250, voice.phase === 'recording');
  const elapsed = voice.startedAt ? (now - voice.startedAt) / 1000 : 0;
  return (
    <>
      {voice.phase !== 'idle' ? (
        <div className="animate-enter mb-2 flex items-center gap-3 rounded-2xl border border-accent/40 bg-accent-soft px-3 py-2" role="status" aria-live="polite">
          <Waveform levels={voice.levels} active={voice.phase === 'recording'} className="h-8 w-[88px] shrink-0 text-accent sm:w-[120px]" />
          <div className="min-w-0 flex-1">
            <p className="flex items-center gap-1.5 truncate text-[13px] font-semibold text-ink">
              {voice.phase === 'recording' ? <IconLiveBars size={14} tone="accent" className="shrink-0" /> : null}
              {voice.phase === 'requesting' ? 'Microphone…' : voice.phase === 'transcribing' ? 'Transcribing…' : 'Listening…'}
            </p>
            {voice.interim ? <p className="truncate text-[12px] text-ink-3">{voice.interim}</p> : null}
          </div>
          <span className="num shrink-0 text-[14px] font-medium text-accent-ink">{fmtClock(elapsed)}</span>
          {voice.phase === 'recording' ? (
            <button type="button" className="btn btn-quiet btn-icon btn-sm" onClick={voice.cancel} aria-label="Discard recording">
              <X size={15} />
            </button>
          ) : null}
        </div>
      ) : null}
      {voice.notice ? (
        <div
          role={voice.notice.tone === 'err' ? 'alert' : 'status'}
          className={cx(
            'mb-2 flex flex-wrap items-center gap-2 rounded-xl border py-1 pl-3 pr-1 text-[12.5px] leading-snug',
            voice.notice.tone === 'err' ? 'border-err/40 bg-err/5 text-err' : 'border-line bg-surface/60 text-ink-2',
          )}
        >
          <span className="min-w-0 flex-1 break-words py-1">{voice.notice.text}</span>
          {voice.notice.gate ? (
            <button type="button" className="btn btn-sm btn-ink shrink-0" disabled={voice.granting} onClick={voice.grantAndRetry}>
              {voice.granting ? <Loader2 size={13} className="animate-spin" aria-hidden /> : null}
              {voice.notice.retry ? 'Allow & transcribe' : CONSENT_COPY[voice.notice.gate.consent_type].allow}
            </button>
          ) : null}
          <button type="button" onClick={voice.clearNotice} aria-label="Dismiss" className="grid h-8 w-8 shrink-0 place-items-center rounded-full opacity-70 transition-opacity hover:opacity-100">
            <X size={13} />
          </button>
        </div>
      ) : null}
    </>
  );
}

/** Self-contained recorder (mic button + panel), for surfaces without their own composer. */
export function VoiceRecorder({ onTranscript, label = 'Dictate' }: { onTranscript: (t: VoiceTranscript) => void; label?: string }) {
  const voice = useVoiceRecorder(onTranscript);
  return (
    <div>
      <VoicePanel voice={voice} />
      <div className="flex items-center gap-2">
        <MicButton voice={voice} />
        <span className="text-[12.5px] text-ink-3">{voice.phase === 'idle' ? label : ''}</span>
      </div>
    </div>
  );
}
