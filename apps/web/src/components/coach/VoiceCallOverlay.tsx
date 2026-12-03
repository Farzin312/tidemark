'use client';

import { Mic, MicOff, PhoneOff, Send, Sparkles } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, consentGate, notifyDataChanged, type VoiceCapabilitiesDto } from '../../lib/client/api';
import { humanizeError } from '../../lib/client/humanize';
import { grantConsent } from '../../lib/client/vision';
import { TideMascot } from '../mascot/TideMascot';
import { ConfirmDialog, NoticeBanner, Sheet, Skeleton } from '../ui/kit';
import { useCoach } from './CoachProvider';
import { Thinking, useCoachToday } from './CoachThread';
import { Waveform } from './VoiceRecorder';

type VoiceMode = VoiceCapabilitiesDto['preferences']['tts_mode'];
type Phase = 'idle' | 'requesting' | 'listening' | 'thinking' | 'speaking';

const USAGE = 'Voice Call listens and speaks back each turn. Free Browser Voice uses $0 extra API credits; Provider Cloud Voice (Whisper/TTS) uses extra audio credits on your connected provider.';
const CLOUD_PERMISSION = 'Allow the connected audio provider to transcribe recordings and read Coach replies aloud. Reuse the connected OpenAI key for audio when there is no dedicated speech model.';
const BARS = 16;
const QUIET_MS = 1800;
const MAX_RECORDING_MS = 40_000;

interface Recognizer {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string; confidence: number } }> }) => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

interface CapturedSpeech {
  browserText: string;
  confidence?: number;
  audio: Blob | null;
  duration: number;
}

interface CaptureOptions {
  signal: AbortSignal;
  cloud: boolean;
  onReady: (sendNow: () => void) => void;
  onLevels: (levels: number[]) => void;
  onTranscript: (text: string) => void;
}

function microphoneError(error: unknown): Error {
  switch (error instanceof DOMException ? error.name : '') {
    case 'NotAllowedError':
    case 'SecurityError':
      return new Error('Allow microphone access in your browser, or type a message below.');
    case 'NotFoundError':
      return new Error('No microphone was found. Connect one or type a message below.');
    default:
      return new Error('The microphone could not start. Try again or type a message below.');
  }
}

async function captureSpeech({ signal, cloud, onReady, onLevels, onTranscript }: CaptureOptions): Promise<CapturedSpeech> {
  const browser = window as Window & {
    SpeechRecognition?: new () => Recognizer;
    webkitSpeechRecognition?: new () => Recognizer;
    webkitAudioContext?: typeof AudioContext;
  };
  const Recognition = browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
  const canRecord = cloud && typeof MediaRecorder !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia);
  if (!canRecord && !Recognition) throw new Error('Voice input is unavailable in this browser. You can type a message below.');

  let stream: MediaStream | undefined;
  try {
    stream = await navigator.mediaDevices?.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch (error) {
    throw microphoneError(error);
  }
  if (signal.aborted) {
    stream?.getTracks().forEach((track) => track.stop());
    signal.throwIfAborted();
  }

  return new Promise((resolve, reject) => {
    const started = performance.now();
    let recognition: Recognizer | undefined;
    let recorder: MediaRecorder | undefined;
    let audioContext: AudioContext | undefined;
    let frame = 0;
    let finishTimer = 0;
    let limitTimer = 0;
    let silenceTimer = 0;
    let lastVoice = 0;
    let lastFrame = 0;
    let loudFrames = 0;
    let browserText = '';
    let finalText = '';
    let confidence: number | undefined;
    let sendExplicitly = false;
    let stopping = false;
    let keepAudio = false;
    let settled = false;
    let blob: Blob | null = null;
    let recognizerDone = !Recognition;
    let recorderDone = !canRecord;
    const chunks: Blob[] = [];

    function releaseMic() {
      cancelAnimationFrame(frame);
      window.clearTimeout(limitTimer);
      window.clearTimeout(silenceTimer);
      stream?.getTracks().forEach((track) => track.stop());
      if (audioContext && audioContext.state !== 'closed') void audioContext.close().catch(() => undefined);
    }

    function cleanup() {
      window.clearTimeout(finishTimer);
      signal.removeEventListener('abort', abort);
      if (recognition) {
        recognition.onend = recognition.onresult = recognition.onerror = null;
        recognition.abort();
      }
      if (recorder) {
        recorder.ondataavailable = recorder.onstop = recorder.onerror = null;
        if (recorder.state !== 'inactive') recorder.stop();
      }
      releaseMic();
    }

    function fail(error: unknown) {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    }

    function finishIfReady() {
      if (settled || !stopping || !recognizerDone || !recorderDone) return;
      settled = true;
      cleanup();
      resolve({
        browserText: finalText || (sendExplicitly ? browserText : ''),
        confidence,
        audio: keepAudio && blob?.size ? blob : null,
        duration: (performance.now() - started) / 1000,
      });
    }

    function stop(sendAnyway = false, explicit = false) {
      if (stopping || settled) return;
      stopping = true;
      sendExplicitly = explicit;
      keepAudio = sendAnyway || lastVoice > 0 || Boolean(browserText);
      if (!recognizerDone) recognition?.stop();
      if (recorder?.state === 'recording') recorder.stop();
      releaseMic();
      if (!recognizerDone || !recorderDone) {
        finishTimer = window.setTimeout(() => {
          recognizerDone = recorderDone = true;
          finishIfReady();
        }, 850);
      }
      finishIfReady();
    }

    function abort() {
      fail(signal.reason);
    }

    function heardVoice() {
      lastVoice = performance.now();
      window.clearTimeout(silenceTimer);
      silenceTimer = window.setTimeout(() => stop(), QUIET_MS);
    }

    signal.addEventListener('abort', abort, { once: true });
    try {
      if (canRecord && stream) {
        recorder = new MediaRecorder(stream);
        recorder.ondataavailable = (event) => { if (event.data.size > 0) chunks.push(event.data); };
        recorder.onstop = () => {
          blob = new Blob(chunks, { type: recorder?.mimeType || 'audio/webm' });
          recorderDone = true;
          finishIfReady();
        };
        recorder.onerror = () => {
          recorderDone = true;
          if (!recognition) fail(new Error('The recording stopped unexpectedly. Try the microphone again.'));
          else finishIfReady();
        };
        recorder.start(250);
      }
      if (Recognition) {
        recognition = new Recognition();
        recognition.lang = navigator.language || 'en-US';
        recognition.continuous = true;
        recognition.interimResults = true;
        recognition.onresult = (event) => {
          const results = Array.from(event.results);
          const final = results.filter((result) => result.isFinal).map((result) => result[0]);
          const confidences = final.map((result) => result.confidence).filter((value) => value > 0 && value <= 1);
          confidence = confidences.length ? Math.min(...confidences) : undefined;
          finalText = final.map((result) => result.transcript.trim()).filter(Boolean).join(' ');
          browserText = results.map((result) => result[0].transcript.trim()).filter(Boolean).join(' ');
          onTranscript(browserText);
          if (browserText && !stopping) heardVoice();
        };
        recognition.onend = () => {
          recognizerDone = true;
          if (!canRecord || browserText) stop();
          finishIfReady();
        };
        recognition.onerror = ({ error }) => {
          if (stopping || canRecord) return;
          if (error === 'no-speech') return;
          fail(new Error(error === 'not-allowed' ? 'Allow speech recognition in your browser, or type a message below.' : 'Browser speech recognition is unavailable. You can type a message below.'));
        };
        try {
          recognition.start();
        } catch (error) {
          recognizerDone = true;
          if (!canRecord) throw error;
        }
      }

      const AudioContextClass = window.AudioContext ?? browser.webkitAudioContext;
      if (stream && AudioContextClass) {
        const context = new AudioContextClass();
        audioContext = context;
        void context.resume().catch(() => undefined);
        const analyser = context.createAnalyser();
        analyser.fftSize = 512;
        context.createMediaStreamSource(stream).connect(analyser);
        const frequencies = new Uint8Array(analyser.frequencyBinCount);
        const waveform = new Uint8Array(analyser.fftSize);
        const tick = (now: number) => {
          frame = requestAnimationFrame(tick);
          if (now - lastFrame < 60) return;
          lastFrame = now;
          analyser.getByteFrequencyData(frequencies);
          analyser.getByteTimeDomainData(waveform);
          const width = Math.floor(frequencies.length / (2 * BARS));
          onLevels(Array.from({ length: BARS }, (_, i) => {
            const band = frequencies.subarray(i * width, (i + 1) * width);
            return Math.min(1, band.reduce((total, level) => total + level, 0) / (width * 200));
          }));
          const rms = Math.sqrt(waveform.reduce((sum, sample) => sum + ((sample - 128) / 128) ** 2, 0) / waveform.length);
          loudFrames = rms > 0.024 ? loudFrames + 1 : 0;
          // Recognition provides a speech signal for browser mode. The analyser covers cloud-only capture
          // and keeps the silence clock moving while someone speaks between transcript updates.
          if (loudFrames >= 3 && (canRecord || lastVoice > 0)) heardVoice();
        };
        frame = requestAnimationFrame(tick);
      }
      limitTimer = window.setTimeout(() => stop(!audioContext && canRecord), MAX_RECORDING_MS);
      onReady(() => stop(true, true));
    } catch (error) {
      fail(microphoneError(error));
    }
  });
}

function playProviderAudio(element: HTMLAudioElement, blob: Blob, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  const url = URL.createObjectURL(blob);
  return new Promise((resolve, reject) => {
    let finished = false;
    const abort = () => finish(signal.reason);
    function finish(error?: unknown) {
      if (finished) return;
      finished = true;
      signal.removeEventListener('abort', abort);
      element.onended = element.onerror = null;
      element.pause();
      element.removeAttribute('src');
      element.load();
      URL.revokeObjectURL(url);
      if (error) reject(error);
      else resolve();
    }
    element.onended = () => finish();
    element.onerror = () => finish(new Error('Provider audio could not play.'));
    signal.addEventListener('abort', abort, { once: true });
    element.src = url;
    void element.play().catch(finish);
  });
}

async function speakInBrowser(text: string, signal: AbortSignal) {
  if (!('speechSynthesis' in window)) throw new Error('Browser voice is unavailable. You can read Coach’s reply below.');
  const phrases = text.match(/[^.!?]+[.!?]*|[.!?]+/g) ?? [text];
  for (const phrase of phrases) {
    const chunks = phrase.trim().match(/.{1,200}(?:\s|$)|.{1,200}/g) ?? [];
    for (const chunk of chunks) {
      signal.throwIfAborted();
      await new Promise<void>((resolve, reject) => {
        const utterance = new SpeechSynthesisUtterance(chunk.trim());
        const abort = () => {
          finish(signal.reason);
          window.speechSynthesis.cancel();
        };
        const timeout = window.setTimeout(() => {
          finish(new Error('Browser voice stopped. You can read Coach’s reply below.'));
          window.speechSynthesis.cancel();
        }, 25_000);
        function finish(error?: unknown) {
          window.clearTimeout(timeout);
          signal.removeEventListener('abort', abort);
          utterance.onend = utterance.onerror = null;
          if (error) reject(error);
          else resolve();
        }
        signal.addEventListener('abort', abort, { once: true });
        utterance.onend = () => finish();
        utterance.onerror = () => finish(new Error('Browser voice could not play. You can read Coach’s reply below.'));
        window.speechSynthesis.speak(utterance);
      });
    }
  }
}

function readableSpeech(text: string) {
  return text.replace(/```[\s\S]*?```/g, ' ').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^[ \t]*[-+>] /gm, '').replace(/[`*#]/g, '').trim();
}

function providerName(caps: VoiceCapabilitiesDto) {
  const provider = caps.chat_provider_label;
  if (!provider) return 'Offline';
  return ({ openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Gemini', lm_studio: 'LM Studio', vllm: 'vLLM', openrouter: 'OpenRouter' } as Record<string, string>)[provider]
    ?? provider.replaceAll('_', ' ').replace(/^./, (letter) => letter.toUpperCase());
}

function canUseProvider(caps: VoiceCapabilitiesDto) {
  return caps.tts_support !== 'browser_only';
}

async function saveVoice(mode: VoiceMode, autoListen: boolean, signal: AbortSignal) {
  let reuseOpenAI = false;
  let cloudInputEnabled = false;
  if (mode === 'provider') {
    const [{ model_defaults: defaults }, current] = await Promise.all([api.settings.get(signal), api.voice.capabilities(signal)]);
    if (!canUseProvider(current)) throw new Error('Provider cloud voice is no longer available. Choose Browser Voice.');
    const sttId = defaults?.default_stt_connection_id ??
      (current.stt_support === 'openai_reusable' ? defaults?.default_chat_connection_id : null);
    const ttsId = defaults?.default_tts_connection_id ??
      (current.tts_support === 'openai_reusable' ? defaults?.default_chat_connection_id : null);
    reuseOpenAI = [current.stt_support, current.tts_support].includes('openai_reusable');
    cloudInputEnabled = Boolean(sttId);
    signal.throwIfAborted();
    await Promise.all([
      sttId && !current.consents.remote_stt ? grantConsent({ consent_type: 'remote_stt', connection_id: sttId }) : undefined,
      ttsId && !current.consents.tts ? grantConsent({ consent_type: 'tts', connection_id: ttsId }) : undefined,
    ]);
  }
  signal.throwIfAborted();
  await api.settings.patch({ preferences: {
    'voice.call_enabled': true,
    'voice.tts_mode': mode,
    'voice.auto_listen': autoListen,
    ...(reuseOpenAI ? { 'voice.reuse_openai_audio': true } : {}),
  } });
  signal.throwIfAborted();
  notifyDataChanged();
  return cloudInputEnabled;
}

export function VoiceCallOverlay({ onClose }: { onClose: () => void }) {
  const [caps, setCaps] = useState<VoiceCapabilitiesDto | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    api.voice.capabilities(controller.signal).then((result) => {
      if (!controller.signal.aborted) setCaps(result);
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setError(humanizeError(cause));
    });
    return () => controller.abort();
  }, [retry]);

  if (caps) return <VoiceCall caps={caps} onClose={onClose} />;
  return (
    <Sheet open onClose={onClose} title="Live Voice Call" side="center">
      {error ? <NoticeBanner tone="err" action={
        <button type="button" className="btn btn-sm" onClick={() => { setError(''); setRetry((value) => value + 1); }}>Retry</button>
      }>{error}</NoticeBanner> : <div role="status" className="space-y-3"><span className="sr-only">Loading voice options…</span><Skeleton className="h-8 w-36" /><Skeleton className="h-12 w-full" /></div>}
    </Sheet>
  );
}

function VoiceCall({ caps, onClose }: { caps: VoiceCapabilitiesDto; onClose: () => void }) {
  const { send, busy, engine } = useCoach();
  const { data, mascotOn } = useCoachToday(true);
  const savedPreferences = caps.preferences;
  const providerEnabled = canUseProvider(caps);
  const cloudReady = providerEnabled && caps.consents.tts &&
    (caps.tts_support !== 'openai_reusable' || savedPreferences.reuse_openai_audio);
  const initialMode = (savedPreferences.tts_mode === 'provider' && !cloudReady) ||
    (savedPreferences.tts_mode === 'off' && !savedPreferences.call_enabled) ? 'browser' : savedPreferences.tts_mode;
  const [active, setActive] = useState(savedPreferences.call_enabled);
  const [mode, setMode] = useState<VoiceMode>(initialMode);
  const [autoListen, setAutoListen] = useState(savedPreferences.auto_listen);
  const [phase, setPhase] = useState<Phase>('idle');
  const [notice, setNotice] = useState<{ text: string; tone: 'info' | 'attn' | 'err' } | null>(null);
  const [saving, setSaving] = useState(false);
  const [askCloud, setAskCloud] = useState(false);
  const [levels, setLevels] = useState<number[]>([]);
  const [interim, setInterim] = useState('');
  const [subtitle, setSubtitle] = useState('');
  const [saved, setSaved] = useState(false);
  const [earnedQuests, setEarnedQuests] = useState<string[]>([]);
  const [muted, setMuted] = useState(false);
  const [typed, setTyped] = useState('');
  const mutedRef = useRef(false);
  const operation = useRef<AbortController | null>(null);
  const settingsSave = useRef<AbortController | null>(null);
  const sendNow = useRef<(() => void) | null>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const questProgress = useRef<{ date: string; complete: Set<string> } | null>(null);
  const summary = data?.gamification;

  useEffect(() => {
    if (!summary) return;
    const completed = summary.daily_quests.filter((quest) => quest.completed);
    const prior = questProgress.current;
    questProgress.current = { date: summary.as_of_date, complete: new Set(completed.map((quest) => quest.id)) };
    if (prior?.date !== summary.as_of_date) return;
    const earned = completed.filter((quest) => !prior.complete.has(quest.id)).map((quest) => quest.title);
    if (earned.length) setEarnedQuests(earned);
  }, [summary]);
  const cloudInput = useRef(caps.consents.remote_stt &&
    (caps.stt_support === 'dedicated' || (caps.stt_support === 'openai_reusable' && savedPreferences.reuse_openai_audio)));

  const stopTurn = () => {
    operation.current?.abort();
    operation.current = null;
    sendNow.current = null;
    setPhase('idle');
    setInterim('');
    setLevels([]);
  };
  const close = () => {
    stopTurn();
    settingsSave.current?.abort();
    onClose();
  };
  useEffect(() => () => {
    operation.current?.abort();
    settingsSave.current?.abort();
  }, []);

  const talk = async (nextMode: VoiceMode, typedMessage?: string) => {
    operation.current?.abort();
    const controller = new AbortController();
    operation.current = controller;
    const { signal } = controller;
    let text = typedMessage;
    setNotice(null);
    try {
      while (!signal.aborted) {
        setSaved(false);
        setInterim('');
        const fromMic = text === undefined;
        let confidence: number | undefined;
        if (fromMic) {
          if (mutedRef.current) break;
          const cloud = nextMode === 'provider' && cloudInput.current;
          setLevels(Array(BARS).fill(0));
          setPhase('requesting');
          const captured = await captureSpeech({
            signal,
            cloud,
            onReady: (stop) => {
              sendNow.current = stop;
              setPhase('listening');
            },
            onLevels: setLevels,
            onTranscript: setInterim,
          });
          signal.throwIfAborted();
          sendNow.current = null;
          setPhase('thinking');
          text = captured.browserText;
          confidence = captured.confidence;
          if (captured.audio) {
            try {
              const extension = captured.audio.type.includes('mp4') ? 'm4a' : captured.audio.type.includes('ogg') ? 'ogg' : 'webm';
              const transcript = await api.voice.transcribe(captured.audio, `call.${extension}`, captured.duration);
              if (transcript.text.trim()) {
                text = transcript.text.trim();
                confidence = transcript.confidence ?? undefined;
              }
            } catch (error) {
              signal.throwIfAborted();
              if (consentGate(error, 'remote_stt')) cloudInput.current = false;
              if (!text) throw error;
              setNotice({ text: 'Provider transcription was unavailable. Using your browser transcript.', tone: 'attn' });
            }
          }
        }
        signal.throwIfAborted();
        if (!text) {
          setNotice({ text: 'No words heard. Tap Talk Now to try again or type below.', tone: 'info' });
          break;
        }
        setPhase('thinking');
        setInterim(text);
        const reply = await send(text, { via: fromMic ? 'voice' : 'text', confidence, liveCall: true });
        signal.throwIfAborted();
        if (!reply) break;

        const spoken = readableSpeech(reply.text) || reply.text;
        setSubtitle(spoken);
        setSaved(reply.saved === true);
        if (nextMode !== 'off') {
          setPhase('speaking');
          try {
            if (nextMode === 'provider' && audio.current) {
              const element = audio.current;
              try {
                const blob = await api.voice.speak(spoken.slice(0, 20_000), savedPreferences.voice_name, signal);
                await playProviderAudio(element, blob, signal);
              } catch {
                signal.throwIfAborted();
                setNotice({ text: 'Provider audio was unavailable. Switching to browser voice for this reply.', tone: 'attn' });
                await speakInBrowser(spoken, signal);
              }
            } else {
              await speakInBrowser(spoken, signal);
            }
          } catch (error) {
            if (!signal.aborted) setNotice({ text: humanizeError(error), tone: 'attn' });
            break;
          }
        }
        if (!autoListen || mutedRef.current || reply.needsReview) break;
        text = undefined;
      }
    } catch (error) {
      if (!signal.aborted) setNotice({ text: humanizeError(error), tone: 'err' });
    } finally {
      if (operation.current === controller) {
        operation.current = null;
        sendNow.current = null;
        setPhase('idle');
      }
    }
  };

  // Start the first turn once the selected Coach engine is available. Subsequent turns belong to talk().
  const [startOnOpen, setStartOnOpen] = useState(savedPreferences.call_enabled);
  useEffect(() => {
    if (!startOnOpen || busy || engine.loading) return;
    const timer = window.setTimeout(() => {
      setStartOnOpen(false);
      void talk(initialMode);
    }, 0);
    return () => window.clearTimeout(timer);
  });

  const persist = async (nextMode: VoiceMode, start = false) => {
    if (settingsSave.current) return;
    stopTurn();
    setStartOnOpen(false);
    setNotice(null);
    setSaving(true);
    const controller = new AbortController();
    settingsSave.current = controller;
    try {
      cloudInput.current = await saveVoice(nextMode, autoListen, controller.signal);
      setMode(nextMode);
      setAskCloud(false);
      setActive(true);
      if (start) void talk(nextMode);
    } catch (error) {
      if (!controller.signal.aborted) setNotice({ text: humanizeError(error), tone: 'err' });
      setAskCloud(false);
    } finally {
      if (!controller.signal.aborted) setSaving(false);
      settingsSave.current = null;
    }
  };

  const toggleMute = () => {
    const next = !mutedRef.current;
    mutedRef.current = next;
    setMuted(next);
    setStartOnOpen(false);
    if (next && (phase === 'listening' || phase === 'requesting')) stopTurn();
  };

  const onTyped = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const text = typed.trim();
    if (!text || busy || saving) return;
    setTyped('');
    setStartOnOpen(false);
    void talk(mode, text);
  };

  const working = phase === 'thinking' || saving;
  const modeOptions = [
    { value: 'browser', label: active ? 'Browser $0' : 'Free Browser Voice ($0 extra)' },
    { value: 'provider', label: active ? 'Cloud (extra usage)' : 'Provider Cloud Voice (extra usage)' },
    ...(active ? [{ value: 'off', label: 'Text only' }] : []),
  ] as const;
  const modePicker = (
    <label className="grid gap-1.5 text-[13px] font-medium text-ink">
      Voice output
      <select className="input" value={mode} disabled={working}
        onChange={(event) => {
          const next = event.target.value as VoiceMode;
          if (!active) setMode(next);
          else if (next === 'provider') setAskCloud(true);
          else void persist(next);
        }}>
        {modeOptions.map(({ value, label }) => <option key={value} value={value} disabled={value === 'provider' && !providerEnabled}>{label}</option>)}
      </select>
      {!providerEnabled ? <span className="text-[12px] font-normal text-ink-3" title="This connection has no provider text-to-speech support.">Cloud voice is unavailable for this connection.</span> : null}
    </label>
  );

  return (
    <>
      <Sheet open title="Live Voice Call" onClose={close} side="center" width={540}>
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <span className="chip border-cobalt/30 bg-cobalt-soft text-cobalt-ink">{providerName(caps)}</span>
            {active && muted ? <span className="chip chip-attn">Mic muted</span> : null}
          </div>
          {!active ? (
            <>
              <p className="text-[13px] leading-relaxed text-ink-2">{caps.provider_note}</p>
              <NoticeBanner>{USAGE}</NoticeBanner>
              {modePicker}
              {mode === 'provider' ? <p className="text-[13px] leading-snug text-ink-2">{CLOUD_PERMISSION}</p> : null}
              <label className="flex min-h-11 items-center gap-2.5 text-[14px] text-ink">
                <input type="checkbox" checked={autoListen} disabled={saving} onChange={(event) => setAutoListen(event.target.checked)} />
                Auto-listen after Coach replies
              </label>
            </>
          ) : (
            <>
              <audio ref={audio} preload="none" />
              <div className="flex flex-col items-center gap-2 rounded-2xl border border-line bg-surface px-4 py-4 text-center">
                {mascotOn ? <TideMascot stage={data?.gamification?.mascot.stage ?? 'steady'} pose={phase === 'listening' || phase === 'requesting' ? 'standing' : saved ? 'celebrating' : 'coaching'} animated size={168} /> : null}
                {phase === 'thinking' ? <Thinking label="Thinking & running tools…" /> : (
                  <p role="status" className="text-[14px] font-semibold text-ink">
                    {phase === 'requesting' ? 'Opening microphone…' : phase === 'listening' ? 'Listening…' : phase === 'speaking' ? 'Coach is speaking…' : 'Ready for your next turn'}
                  </p>
                )}
                {earnedQuests.length > 0 ? (
                  <p className="tide-quest-sparkle inline-flex items-center gap-1.5 rounded-lg bg-cobalt-soft px-2.5 py-1 text-[13px] font-medium text-cobalt-ink" role="status">
                    <Sparkles size={16} className="shrink-0 text-gold-ink" aria-hidden /> {earnedQuests.join(' · ')} complete
                  </p>
                ) : null}
                {phase === 'listening' ? <Waveform levels={levels} active className="h-8 w-36 text-cobalt" /> : null}
                {interim ? <p className="max-w-full break-words text-[13px] text-ink-3">{interim}</p> : null}
                {subtitle && phase !== 'listening' && phase !== 'requesting' ? (
                  <p className="max-h-40 max-w-full overflow-y-auto whitespace-pre-line break-words text-[14px] leading-relaxed text-ink" aria-live="polite">{subtitle}</p>
                ) : null}
              </div>
              {phase === 'idle' ? (
                <form onSubmit={onTyped} className="flex items-center gap-2">
                  <input className="input min-w-0 flex-1" value={typed} onChange={(event) => setTyped(event.target.value)} aria-label="Type a message to Coach" placeholder="Type a message" />
                  <button type="submit" className="btn btn-icon" aria-label="Send message" disabled={!typed.trim() || busy || saving}><Send size={16} aria-hidden /></button>
                </form>
              ) : null}
              {modePicker}
            </>
          )}
          {notice ? <NoticeBanner tone={notice.tone} onDismiss={() => setNotice(null)} dismissible>{notice.text}</NoticeBanner> : null}
          {!active ? (
            <button type="button" className="btn btn-primary w-full" disabled={saving || busy || engine.loading} onClick={() => void persist(mode === 'off' ? 'browser' : mode, true)}>
              {saving ? 'Saving voice settings…' : 'Enable & Start Call'}
            </button>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="btn" aria-pressed={muted} onClick={toggleMute}>
                {muted ? <MicOff size={16} aria-hidden /> : <Mic size={16} aria-hidden />} {muted ? 'Unmute' : 'Mute'}
              </button>
              {phase === 'listening' ? (
                <button type="button" className="btn btn-primary" onClick={() => { sendNow.current?.(); setPhase('thinking'); }}>Send now</button>
              ) : (
                <button type="button" className="btn btn-primary" disabled={working || muted || busy || phase === 'requesting' || engine.loading}
                  onClick={() => { setStartOnOpen(false); void talk(mode); }}>
                  {phase === 'speaking' ? 'Tap to Interrupt' : 'Talk Now'}
                </button>
              )}
              <button type="button" className="btn ml-auto border-coral/50 bg-coral-soft text-coral-ink" onClick={close}>
                <PhoneOff size={16} aria-hidden /> End Call
              </button>
            </div>
          )}
        </div>
      </Sheet>
      <ConfirmDialog open={askCloud} onCancel={() => setAskCloud(false)} onConfirm={() => persist('provider')}
        title="Use provider cloud voice?" description={[USAGE, CLOUD_PERMISSION].join(' ')} confirmLabel="Allow & switch" busy={saving} />
    </>
  );
}
