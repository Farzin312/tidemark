'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { parseOfflineCommand, type OfflineCommand } from '@cadence/domain';
import type { CommandResultDto, ModelConnectionDto } from '@cadence/contracts';
import { api, ApiError, notifyDataChanged, type CommandResponse, type ServerCoachMode, type UndoAction, type VisionAnalysisDto } from '../../lib/client/api';
import { localDate, slotForHour, uuid } from '../../lib/client/format';
import { useApi } from '../../lib/client/hooks';
import { humanizeError } from '../../lib/client/humanize';
import { playSound } from '../../lib/client/sound';
import { stageFromText, type StagedRow } from '../../lib/client/staging';
import { parseRoutine, type RoutineLine } from '../../lib/client/training-math';
import { analyzePhoto, classifyVisionError, grantConsent, type VisionFailure } from '../../lib/client/vision';
import { detectAutoInstrument } from './auto-tools';

export type CoachMode = 'quick' | 'nutritionist' | 'strength' | 'tdee' | 'prep';

export const COACH_MODES: { id: CoachMode; label: string; blurb: string; placeholder: string }[] = [
  { id: 'quick', label: 'Auto', blurb: 'Automatically picks tools for logs, questions, plans & quests.', placeholder: 'Ask anything, run a tool, or log a meal, lift, or water…' },
  { id: 'nutritionist', label: 'Nutritionist', blurb: 'Macro gaps, yield, micronutrients.', placeholder: '45g protein under 420 kcal?' },
  { id: 'strength', label: 'Strength', blurb: 'Overload, warm-ups, cycle insight.', placeholder: 'Warm-up ramp to 100 kg' },
  { id: 'tdee', label: 'TDEE', blurb: 'Expenditure math, spike filtering.', placeholder: 'Why did my TDEE move this week?' },
  { id: 'prep', label: 'Meal Prep', blurb: 'Recipe yield, batch splitting.', placeholder: 'Split my chili into Mon–Fri lunches' },
];

export type InstrumentKind =
  | 'macro_gap'
  | 'yield_check'
  | 'micro_audit'
  | 'warmup_ramp'
  | 'overload'
  | 'cycle_insight'
  | 'tdee_math'
  | 'spike_filter'
  | 'prep_split'
  | 'finisher'
  | 'week_recap';

export type ThreadItem =
  | { id: string; kind: 'user'; text: string; mode: CoachMode; via: 'text' | 'voice' | 'photo'; /** Object URL of an attached photo. */ image?: string }
  | { id: string; kind: 'pending'; label: string }
  | VisionThreadItem
  | { id: string; kind: 'result'; text: string; result: CommandResponse; preview: OfflineCommand | null }
  | { id: string; kind: 'staging'; rows: StagedRow[]; date: string; source: string }
  | { id: string; kind: 'sets'; lines: RoutineLine[] }
  | { id: string; kind: 'instrument'; tool: InstrumentKind; seed: string }
  | { id: string; kind: 'note'; tone: 'info' | 'attn' | 'err'; title: string; text: string; retry?: string; details?: Record<string, unknown>; undo?: UndoAction };

/**
 * A photo sent to the vision model. The file stays in memory so a consent grant or a retry can replay the
 * request; the reading is a draft until the user presses its action.
 */
export interface VisionThreadItem {
  id: string;
  kind: 'vision';
  file: File;
  note: string;
  /** The day a meal or weigh-in read from the photo would be logged on. */
  date: string;
  state: 'working' | 'granting' | 'done' | 'failed';
  result?: VisionAnalysisDto;
  failure?: VisionFailure;
}

export interface EngineInfo {
  /** null while unknown (models not loaded or not served). */
  model: Pick<ModelConnectionDto, 'model_id' | 'display_name' | 'data_egress' | 'provider_label'> | null;
  hasModel: boolean;
  loading: boolean;
}

interface CoachReply {
  text: string;
  saved?: boolean;
  needsReview?: boolean;
}

interface CoachApi {
  open: boolean;
  setOpen: (open: boolean) => void;
  docked: boolean;
  setDocked: (docked: boolean) => void;
  mode: CoachMode;
  setMode: (mode: CoachMode) => void;
  thread: ThreadItem[];
  busy: boolean;
  unread: number;
  needsYou: boolean;
  engine: EngineInfo;
  send: (text: string, opts?: { via?: 'text' | 'voice'; confidence?: number; parentRunId?: string; choice?: string; mode?: CoachMode; liveCall?: boolean }) => Promise<CoachReply | undefined>;
  /** Sends a photo (with an optional prompt) to the vision model and shows the reading in the thread. */
  sendImage: (file: File, note?: string, opts?: { date?: string }) => Promise<void>;
  /** Replays a photo that did not get read; `grant` first records the consent the server asked for. */
  retryImage: (id: string, opts?: { grant?: boolean }) => Promise<void>;
  /** Deep link from any screen: opens the Coach in a mode and submits a prompt ("Ask Coach why"). */
  ask: (text: string, mode?: CoachMode) => void;
  runInstrument: (tool: InstrumentKind, seed?: string, prompt?: string, turnMode?: CoachMode) => void;
  /** Opens the Coach with text placed in the composer but not sent (e.g. "dinner: "). */
  compose: (text: string, mode?: CoachMode) => void;
  replace: (id: string, item: ThreadItem) => void;
  append: (item: ThreadItem) => void;
  clear: () => void;
  /** Registers the composer focus function so ⌘K can focus it. */
  focusRef: React.RefObject<(() => void) | null>;
  /** Registers the composer's "set draft" function for `compose`. */
  draftRef: React.RefObject<((text: string) => void) | null>;
}

const CoachContext = createContext<CoachApi | null>(null);

export function useCoach(): CoachApi {
  const ctx = useContext(CoachContext);
  if (!ctx) throw new Error('useCoach must be used inside <CoachProvider>');
  return ctx;
}

const SERVER_MODE: Record<CoachMode, ServerCoachMode> = { quick: 'quick_log', nutritionist: 'nutritionist', strength: 'strength', tdee: 'analyst', prep: 'meal_prep' };

/** Sets look like `4x8`; foods never do. */
function looksLikeRoutine(text: string): boolean {
  const lines = text.split(/\r?\n|;/).map((l) => l.trim()).filter(Boolean);
  return lines.length > 0 && lines.every((l) => /\d\s*[x×]\s*\d/i.test(l));
}

function wroteSomething(result: CommandResultDto): boolean {
  return result.tool_calls.some((c) => c.risk_tier > 0 && (c.status === 'executed' || c.status === 'committed' || c.status === 'undone' || c.status === 'proposal_created'));
}

export function CoachProvider({ children, enabled }: { children: ReactNode; enabled: boolean }) {
  const [open, setOpenState] = useState(false);
  const [docked, setDocked] = useState(false);
  const [mode, setMode] = useState<CoachMode>('quick');
  const [thread, setThread] = useState<ThreadItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [unread, setUnread] = useState(0);
  const openRef = useRef(open);
  const focusRef = useRef<(() => void) | null>(null);
  const draftRef = useRef<((text: string) => void) | null>(null);
  const threadRef = useRef<ThreadItem[]>(thread);
  /** Thumbnail object URLs owned by the thread; released when it is cleared or unmounted. */
  const imageUrls = useRef<Set<string>>(new Set());

  useEffect(() => {
    threadRef.current = thread;
  }, [thread]);

  useEffect(() => {
    const urls = imageUrls.current;
    return () => {
      for (const url of urls) URL.revokeObjectURL(url);
      urls.clear();
    };
  }, []);

  const models = useApi(enabled ? 'coach-models' : null, (signal) => api.models.list(signal));
  const engine = useMemo<EngineInfo>(() => {
    const chat = (models.data ?? []).filter((m) => m.purpose === 'chat' && m.status !== 'disabled');
    const pick = chat.find((m) => m.is_default) ?? chat[0] ?? null;
    return { model: pick, hasModel: pick !== null, loading: models.initial };
  }, [models.data, models.initial]);

  const setOpen = useCallback((next: boolean) => {
    openRef.current = next;
    setOpenState(next);
    if (next) {
      setUnread(0);
      window.setTimeout(() => focusRef.current?.(), 60);
    }
  }, []);

  const append = useCallback((item: ThreadItem) => {
    setThread((list) => [...list, item]);
    if (!openRef.current && item.kind !== 'user' && item.kind !== 'pending') setUnread((n) => n + 1);
  }, []);

  const replace = useCallback((id: string, item: ThreadItem) => {
    setThread((list) => list.map((t) => (t.id === id ? item : t)));
    if (!openRef.current) setUnread((n) => n + 1);
  }, []);

  const send = useCallback<CoachApi['send']>(
    async (raw, opts = {}) => {
      const text = raw.trim();
      if (!text) return;
      const via = opts.via ?? 'text';
      const activeMode = opts.mode ?? mode;
      append({ id: uuid(), kind: 'user', text: opts.choice ?? text, mode: activeMode, via });

      const isFollowUp = opts.parentRunId !== undefined;
      const autoTool = !isFollowUp ? detectAutoInstrument(text) : null;
      if (autoTool && (!engine.hasModel || autoTool.localOnlyCalculator)) {
        append({ id: uuid(), kind: 'instrument', tool: autoTool.tool, seed: autoTool.seed });
        return { text: 'I opened the tool in your Coach thread.', needsReview: true };
      }

      const preview = isFollowUp ? null : parseOfflineCommand(text);

      // The composer stages bulk text for review. Live calls use the command router and its confirmation rules.
      if (!isFollowUp && !opts.liveCall && (activeMode === 'quick' || activeMode === 'prep')) {
        if (looksLikeRoutine(text)) {
          const lines = parseRoutine(text);
          const totalSets = lines.reduce((n, l) => n + l.sets, 0);
          if (lines.length > 1 || totalSets > 1 || lines.some((l) => !l.ok)) {
            append({ id: uuid(), kind: 'sets', lines });
            return { text: 'Review your sets in the Coach thread before saving.', needsReview: true };
          }
        }
        const isRevision = preview?.kind === 'compound_meal_with_revision' || preview?.kind === 'quantity_revision';
        const multiSegment = text.split(/\r?\n|;/).filter((s) => s.trim()).length > 1;
        const multiFood = preview?.kind === 'meal_log' && preview.parsed.items.length > 1;
        if (!isRevision && (multiSegment || multiFood)) {
          const rows = stageFromText(text, slotForHour(new Date().getHours() + new Date().getMinutes() / 60));
          if (rows.length > 1) {
            append({ id: uuid(), kind: 'staging', rows, date: localDate(), source: text });
            return { text: 'Review your meal in the Coach thread before saving.', needsReview: true };
          }
        }
      }

      const pendingId = uuid();
      append({ id: pendingId, kind: 'pending', label: engine.hasModel ? 'Thinking…' : 'Parsing…' });
      setBusy(true);
      try {
        const result = await api.command.send({
          text,
          channel: via === 'voice' ? 'voice' : activeMode === 'quick' ? 'quick_command' : 'chat',
          input_kind: via === 'voice' ? 'voice_transcript' : 'text',
          ...(opts.confidence !== undefined ? { transcript_confidence: opts.confidence } : {}),
          ...(opts.parentRunId ? { parent_run_id: opts.parentRunId } : {}),
          ...(opts.choice ? { clarification_choice: opts.choice } : {}),
          client_request_id: `cmd_${pendingId.replace(/-/g, '')}`,
          offline_only: !engine.hasModel,
          coach_mode: SERVER_MODE[activeMode],
        });
        replace(pendingId, { id: pendingId, kind: 'result', text, result, preview });
        const saved = result.tool_calls.some((c) => c.risk_tier > 0 && (c.status === 'executed' || c.status === 'committed'));
        if (wroteSomething(result)) {
          // One quiet acknowledgement for a saved write; a change still awaiting approval chimes when approved.
          if (result.status === 'completed' && saved) playSound('log');
          notifyDataChanged();
        }
        const needsReview = result.status === 'awaiting_confirmation' || result.status === 'awaiting_clarification' || result.proposals.length > 0;
        const reply = result.status === 'awaiting_clarification' && result.clarification ? result.clarification.question : result.message;
        const detail = reply.trim() || (result.status === 'completed' ? 'Done.' : "That didn't go through.");
        return { text: needsReview ? `${detail} Open the Coach thread to review this.` : detail, saved, needsReview };
      } catch (error) {
        const api404 = error instanceof ApiError && error.unavailable;
        const offline = error instanceof ApiError && error.offline;
        const detail = offline ? 'Your message is in this thread. Retry when you reconnect.' : humanizeError(error);
        replace(pendingId, {
          id: pendingId,
          kind: 'note',
          tone: offline || api404 ? 'attn' : 'err',
          title: offline ? "You're offline" : api404 ? 'Coach unreachable' : "Didn't go through",
          text: detail,
          retry: text,
          details: error instanceof ApiError ? error.details : undefined,
        });
        return { text: detail };
      } finally {
        setBusy(false);
      }
    },
    [append, replace, mode, engine.hasModel],
  );

  const readPhoto = useCallback(
    async (item: VisionThreadItem) => {
      setBusy(true);
      try {
        const result = await analyzePhoto(item.file, 'auto', item.note || undefined);
        replace(item.id, { ...item, state: 'done', result, failure: undefined });
      } catch (error) {
        replace(item.id, { ...item, state: 'failed', result: undefined, failure: classifyVisionError(error) });
      } finally {
        setBusy(false);
      }
    },
    [replace],
  );

  const sendImage = useCallback<CoachApi['sendImage']>(
    async (file, note = '', opts = {}) => {
      const text = note.trim();
      const url = URL.createObjectURL(file);
      imageUrls.current.add(url);
      append({ id: uuid(), kind: 'user', text, mode, via: 'photo', image: url });
      const item: VisionThreadItem = { id: uuid(), kind: 'vision', file, note: text, date: opts.date ?? localDate(), state: 'working' };
      append(item);
      await readPhoto(item);
    },
    [append, mode, readPhoto],
  );

  const retryImage = useCallback<CoachApi['retryImage']>(
    async (id, opts = {}) => {
      const item = threadRef.current.find((t): t is VisionThreadItem => t.id === id && t.kind === 'vision');
      if (!item || item.state === 'working' || item.state === 'granting') return;
      if (opts.grant && item.failure?.kind === 'consent') {
        replace(id, { ...item, state: 'granting' });
        try {
          await grantConsent(item.failure.gate);
        } catch (error) {
          replace(id, { ...item, state: 'failed', failure: { kind: 'error', error } });
          return;
        }
      }
      const next: VisionThreadItem = { ...item, state: 'working', failure: undefined, result: undefined };
      replace(id, next);
      await readPhoto(next);
    },
    [replace, readPhoto],
  );

  const sendRef = useRef(send);
  useEffect(() => {
    sendRef.current = send;
  }, [send]);

  const ask = useCallback<CoachApi['ask']>(
    (text, askMode) => {
      if (askMode) setMode(askMode);
      setOpen(true);
      void sendRef.current(text, askMode ? { mode: askMode } : {});
    },
    [setOpen],
  );

  const runInstrument = useCallback<CoachApi['runInstrument']>(
    (tool, seed = '', prompt, turnMode = mode) => {
      setOpen(true);
      const label = tool.replaceAll('_', ' ');
      const finisher = seed && !/^\d+$/.test(seed) ? `Build a ${seed.replaceAll('_', ' ')} finisher` : `Build a ${seed || '20'}-minute finisher`;
      const text = prompt ?? (tool === 'finisher' ? finisher : `Show my ${tool === 'tdee_math' ? 'TDEE math' : label}`);
      append({ id: uuid(), kind: 'user', text, mode: turnMode, via: 'text' });
      append({ id: uuid(), kind: 'instrument', tool, seed });
    },
    [append, mode, setOpen],
  );

  const compose = useCallback<CoachApi['compose']>(
    (text, composeMode) => {
      if (composeMode) setMode(composeMode);
      setOpen(true);
      window.setTimeout(() => draftRef.current?.(text), 90);
    },
    [setOpen],
  );

  const clear = useCallback(() => {
    for (const url of imageUrls.current) URL.revokeObjectURL(url);
    imageUrls.current.clear();
    setThread([]);
  }, []);

  // ⌘K / Ctrl+K from anywhere.
  useEffect(() => {
    if (!enabled) return;
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        if (openRef.current) focusRef.current?.();
        else setOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enabled, setOpen]);

  const needsYou = thread.some(
    (t) => t.kind === 'result' && (t.result.status === 'awaiting_confirmation' || t.result.status === 'awaiting_clarification'),
  );

  const value = useMemo<CoachApi>(
    () => ({ open, setOpen, docked, setDocked, mode, setMode, thread, busy, unread, needsYou, engine, send, sendImage, retryImage, ask, runInstrument, compose, replace, append, clear, focusRef, draftRef }),
    [open, setOpen, docked, mode, thread, busy, unread, needsYou, engine, send, sendImage, retryImage, ask, runInstrument, compose, replace, append, clear],
  );

  return <CoachContext.Provider value={value}>{children}</CoachContext.Provider>;
}
