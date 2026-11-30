import { calculateRunCostMicros, type RunCost } from './ledger';
import { defaultSleep, isRecord, joinUrl, num, readJson, requestWithRetry, type RetryPolicy } from './providers/http';
import { ProviderError, type AdapterOptions, type ResolvedConnection } from './providers/types';

/** 02 §5.6: blobs ≤ 10 MB / ≤ 120 s. */
export const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
export const MAX_AUDIO_SECONDS = 120;

export interface TranscribeInput {
  audio: Blob;
  /** e.g. `voice.m4a` (iOS `audio/mp4`) or `voice.webm` (`audio/webm;codecs=opus`). */
  filename: string;
  language?: string;
  /** Optional vocabulary hint (food aliases). */
  prompt?: string;
  /** Client-measured duration, used for pricing and the 120 s cap. */
  durationSeconds?: number;
}

export interface TranscribeResult {
  text: string;
  language?: string;
  durationSeconds?: number;
  /** 0..1 when the server returns segment log-probs (verbose_json), else null. */
  confidence: number | null;
  cost: RunCost;
}

function policyFor(conn: ResolvedConnection, opts: AdapterOptions): RetryPolicy {
  return {
    retries: opts.retries ?? 2,
    baseDelayMs: opts.retryBaseDelayMs ?? 250,
    timeoutMs: conn.timeoutMs ?? (conn.isLocal ? 180_000 : 60_000),
    sleep: opts.sleep ?? defaultSleep,
    random: opts.random ?? Math.random,
  };
}

function authHeaders(conn: ResolvedConnection): Record<string, string> {
  const h: Record<string, string> = {};
  for (const [k, v] of Object.entries(conn.extraHeaders ?? {})) if (k.toLowerCase() !== 'authorization') h[k] = v;
  if (conn.apiKey) h.authorization = `Bearer ${conn.apiKey}`;
  return h;
}

/**
 * OpenAI-compatible STT (`POST {baseUrl}/audio/transcriptions`, multipart). Same shape for hosted
 * Whisper-class APIs and local faster-whisper / whisper.cpp servers. Audio is never persisted here.
 * Remote-STT consent (`consent_records` `remote_stt`) is enforced by `@cadence/app` before calling.
 */
export class OpenAICompatibleSttAdapter {
  readonly connection: ResolvedConnection;
  private readonly fetchFn: AdapterOptions['fetchFn'];
  private readonly policy: RetryPolicy;
  private readonly responseFormat: 'json' | 'verbose_json';

  constructor(opts: AdapterOptions & { responseFormat?: 'json' | 'verbose_json' }) {
    this.connection = opts.connection;
    this.fetchFn = opts.fetchFn;
    this.policy = policyFor(opts.connection, opts);
    this.responseFormat = opts.responseFormat ?? 'json';
  }

  async transcribe(input: TranscribeInput, signal?: AbortSignal): Promise<TranscribeResult> {
    if (input.audio.size > MAX_AUDIO_BYTES) {
      throw new ProviderError('AUDIO_TOO_LARGE', `Audio exceeds ${MAX_AUDIO_BYTES} bytes`);
    }
    if (input.durationSeconds !== undefined && input.durationSeconds > MAX_AUDIO_SECONDS) {
      throw new ProviderError('AUDIO_TOO_LARGE', `Audio exceeds ${MAX_AUDIO_SECONDS} s`);
    }
    const form = new FormData();
    form.append('file', input.audio, input.filename);
    form.append('model', this.connection.model);
    form.append('response_format', this.responseFormat);
    if (input.language) form.append('language', input.language);
    if (input.prompt) form.append('prompt', input.prompt.slice(0, 800));

    // No explicit content-type: fetch sets the multipart boundary.
    const res = await requestWithRetry(
      this.fetchFn,
      joinUrl(this.connection.baseUrl, 'audio/transcriptions'),
      { method: 'POST', headers: authHeaders(this.connection), body: form },
      this.policy,
      signal,
    );
    const json = await readJson(res);
    if (!isRecord(json) || typeof json.text !== 'string') {
      throw new ProviderError('BAD_RESPONSE', 'Transcription response has no text');
    }
    const duration = num(json.duration) ?? input.durationSeconds;
    let confidence: number | null = null;
    if (Array.isArray(json.segments) && json.segments.length > 0) {
      const lps = json.segments.map((s) => (isRecord(s) ? num(s.avg_logprob) : undefined)).filter((v): v is number => v !== undefined);
      if (lps.length > 0) confidence = Math.min(1, Math.max(0, Math.exp(lps.reduce((a, b) => a + b, 0) / lps.length)));
    }
    return {
      text: json.text.trim(),
      ...(typeof json.language === 'string' ? { language: json.language } : {}),
      ...(duration === undefined ? {} : { durationSeconds: duration }),
      confidence,
      cost: calculateRunCostMicros({
        usage: null,
        ...(duration === undefined ? {} : { audioSeconds: duration }),
        isLocal: this.connection.isLocal,
        pricing: this.connection.pricing ?? null,
      }),
    };
  }
}

export interface SpeechResult {
  audio: ArrayBuffer;
  contentType: string;
}

/**
 * Optional OpenAI-compatible TTS (`POST {baseUrl}/audio/speech`). OFF by default (02 §5.6):
 * when enabled, the client forces the MediaRecorder input path and a single `<audio>` element.
 */
export class OpenAICompatibleTtsAdapter {
  readonly connection: ResolvedConnection;
  readonly enabled: boolean;
  private readonly fetchFn: AdapterOptions['fetchFn'];
  private readonly policy: RetryPolicy;
  private readonly voice: string;

  constructor(opts: AdapterOptions & { enabled?: boolean; voice?: string }) {
    this.connection = opts.connection;
    this.fetchFn = opts.fetchFn;
    this.policy = policyFor(opts.connection, opts);
    this.enabled = opts.enabled ?? false;
    this.voice = opts.voice ?? 'alloy';
  }

  async synthesize(text: string, signal?: AbortSignal, format: 'mp3' | 'aac' | 'opus' | 'wav' = 'mp3'): Promise<SpeechResult> {
    if (!this.enabled) throw new ProviderError('TTS_DISABLED', 'Text-to-speech is disabled (enable it in Settings → Voice)');
    const res = await requestWithRetry(
      this.fetchFn,
      joinUrl(this.connection.baseUrl, 'audio/speech'),
      {
        method: 'POST',
        headers: { ...authHeaders(this.connection), 'content-type': 'application/json' },
        body: JSON.stringify({ model: this.connection.model, input: text.slice(0, 4096), voice: this.voice, response_format: format }),
      },
      this.policy,
      signal,
    );
    return { audio: await res.arrayBuffer(), contentType: res.headers.get('content-type') ?? `audio/${format}` };
  }
}
