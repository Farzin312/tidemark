'use client';

import { ArrowUp, Check, ClipboardList, CloudOff, Loader2, MessageCircle, Undo2, X } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { notifyDataChanged, runUndo, type ServerCoachMode } from '../../lib/client/api';
import { localDate, slotForHour } from '../../lib/client/format';
import { useDebounced } from '../../lib/client/hooks';
import {
  combineOutcomeUndo,
  describeAction,
  outcomeFromCommand,
  planQuickLog,
  runQuickAction,
  sendCommand,
  type QuickAction,
  type QuickContext,
  type QuickKind,
  type QuickOutcome,
} from '../../lib/client/quicklog';
import { stageFromText } from '../../lib/client/staging';
import { StagingList } from '../nutrition/StagingList';
import { SetStaging } from '../training/SetStaging';
import { CardioIcon, IconCoach, IconDrop, IconFuel, IconGoals, IconScale, IconSpark, IconTrain, type CadenceIcon } from '../ui/CadenceIcons';
import { celebrateFrom } from '../ui/Celebrate';
import { useToast } from '../ui/Toast';
import { cx } from '../ui/kit';
import { ClarificationCard, ConfirmationCard } from './Cards';
import { useCoach, type CoachMode } from './CoachProvider';
import { MicButton, useVoiceRecorder, VoicePanel } from './VoiceRecorder';

export type QuickLogContext = 'today' | 'nutrition' | 'training' | 'cardio' | 'progress' | 'goals';

interface Preset {
  placeholder: string;
  chips: string[];
  coachMode: ServerCoachMode;
  drawerMode: CoachMode;
  hint: string;
}

const PRESETS: Record<QuickLogContext, Preset> = {
  today: {
    placeholder: 'Log anything — "77.8kg, 500ml water" or "eggs and oats for breakfast"',
    chips: ['77.8kg, 500ml water', 'Log eggs & oats', 'Ran 5km in 24:30'],
    coachMode: 'quick_log',
    drawerMode: 'quick',
    hint: 'Meals, water, weigh-ins, sets and cardio in one sentence.',
  },
  nutrition: {
    placeholder: 'What did you eat? — "200g cooked chicken, 150g rice, 1 tbsp oil"',
    chips: ['200g cooked chicken, 150g rice, 1 tbsp oil', "Copy yesterday's lunch", '500ml water'],
    coachMode: 'nutritionist',
    drawerMode: 'nutritionist',
    hint: 'Say cooked or raw — the basis is never guessed silently.',
  },
  training: {
    placeholder: 'Log sets — "Bench 4x8 @ 85kg, Pull-ups 3x8 BW"',
    chips: ['Bench 4x8 @ 85kg, Pull-ups 3x8 BW', 'Squat 5x5 @ 100kg', 'What should I train next?'],
    coachMode: 'strength',
    drawerMode: 'strength',
    hint: 'SETSxREPS @ load. BW, BW+10kg and BW-20kg are understood.',
  },
  cardio: {
    placeholder: 'Log cardio — "Ran 5km in 24:30 avg hr 156"',
    chips: ['Ran 5km in 24:30 avg hr 156', 'Rowed 2000m in 8:10', 'Walked 40 min'],
    coachMode: 'quick_log',
    drawerMode: 'quick',
    hint: 'Distance, time and heart rate — pace is computed, not typed.',
  },
  progress: {
    placeholder: 'Log a check-in — "Weight 77.8kg, waist 81.5cm"',
    chips: ['Weight 77.8kg, waist 81.5cm, sleep 7.5h', 'Resting HR 52', 'Why did my TDEE move?'],
    coachMode: 'analyst',
    drawerMode: 'tdee',
    hint: 'Weigh-ins and measurements feed the trend immediately.',
  },
  goals: {
    placeholder: 'Set a target — "Target 2350 kcal & 180g protein"',
    chips: ['Target 2350 kcal & 180g protein', 'Goal weight 75kg at -0.4 kg/week', 'Train 4 sessions per week'],
    coachMode: 'nutritionist',
    drawerMode: 'nutritionist',
    hint: 'Targets take effect today; the old ones stay in history.',
  },
};

function iconFor(action: QuickAction): ReactNode {
  const props = { size: 17 } as const;
  switch (action.kind) {
    case 'weight':
    case 'measure':
      return <IconScale {...props} tone="cobalt" />;
    case 'water':
      return <IconDrop {...props} tone="cobalt" />;
    case 'cardio':
      return <CardioIcon type={action.input.activity_type} {...props} />;
    case 'sets':
      return <IconTrain {...props} tone="amber" />;
    case 'goal':
      return <IconGoals {...props} />;
    case 'copy':
    case 'meal':
      return <IconFuel {...props} />;
    case 'ask':
      return <IconCoach {...props} />;
    case 'unsupported':
      return <X size={15} className="text-ink-3" />;
  }
}

const KIND_ICON: Record<QuickKind, CadenceIcon | null> = {
  weight: IconScale,
  measure: IconScale,
  water: IconDrop,
  cardio: null,
  sets: IconTrain,
  goal: IconGoals,
  copy: IconFuel,
  meal: IconFuel,
  ask: IconCoach,
  unsupported: null,
};

type View = { kind: 'idle' } | { kind: 'review'; actions: QuickAction[]; source: string } | { kind: 'receipts'; outcomes: QuickOutcome[] };

/**
 * Inline AI Quick-Log Bar. One sentence, a mic, and two verbs:
 * "Stage / Review" builds an editable plan and writes nothing; "Log Now" writes immediately and leaves a receipt with Undo.
 */
export function QuickLogBar({ context, date, className }: { context: QuickLogContext; date?: string; className?: string }) {
  const preset = PRESETS[context];
  const coach = useCoach();
  const toast = useToast();
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<View>({ kind: 'idle' });
  const [voiceMeta, setVoiceMeta] = useState<{ confidence?: number } | null>(null);

  const ctx = useMemo<QuickContext>(() => ({ date: date ?? localDate(), coachMode: preset.coachMode, hasModel: coach.engine.hasModel }), [date, preset.coachMode, coach.engine.hasModel]);
  const live = useDebounced(text, 140);
  const livePlan = useMemo(() => planQuickLog(live), [live]);

  const voice = useVoiceRecorder((t) => {
    setText((prev) => (prev.trim() ? `${prev.trim()}, ${t.text}` : t.text));
    setVoiceMeta(t.confidence !== undefined ? { confidence: t.confidence } : {});
    setView({ kind: 'idle' });
    inputRef.current?.focus();
  });

  const finishRun = (outcomes: QuickOutcome[]) => {
    setView({ kind: 'receipts', outcomes });
    const wrote = outcomes.filter((o) => o.state === 'ok' || o.state === 'queued');
    const failed = outcomes.filter((o) => o.state === 'failed');
    if (wrote.some((o) => o.kind !== 'ask')) notifyDataChanged();
    const logged = wrote.filter((o) => o.kind !== 'ask');
    if (logged.length > 0) {
      const first = logged[0];
      toast.push({
        title: logged.length === 1 && first ? first.title : `Logged ${logged.length} things`,
        detail: logged.length === 1 ? (first?.detail ?? undefined) : logged.map((o) => o.title).join(' · '),
        tone: failed.length > 0 ? 'attn' : 'ok',
        undo: combineOutcomeUndo(logged),
      });
      if (logged.some((o) => o.kind === 'goal')) celebrateFrom(barRef.current, { tone: 'ok', label: 'Goal set' });
    } else if (failed.length > 0) {
      toast.push({ title: 'Nothing was logged', detail: failed[0]?.detail ?? undefined, tone: 'err' });
    }
  };

  const logNow = async (override?: { actions: QuickAction[]; source: string }) => {
    const source = (override?.source ?? text).trim();
    if (!source || busy) return;
    const actions = override?.actions ?? planQuickLog(source);
    setBusy(true);
    try {
      let outcomes: QuickOutcome[];
      if (ctx.hasModel && !override) {
        // A connected model reads the whole sentence in one request, with tool calls and confirmations.
        try {
          const result = await sendCommand(source, ctx, voiceMeta ? { voice: true, ...(voiceMeta.confidence !== undefined ? { confidence: voiceMeta.confidence } : {}) } : {});
          outcomes = [outcomeFromCommand('cmd', actions[0]?.kind ?? 'ask', source, result)];
        } catch (error) {
          outcomes = [{ id: 'cmd', kind: 'ask', state: 'failed', title: "That didn't go through", detail: `${error instanceof Error ? error.message : 'Request failed.'} Nothing was changed.`, undo: null }];
        }
      } else {
        outcomes = [];
        // Sequential on purpose: later actions may depend on earlier ones (a session started by the first set block).
        for (const action of actions) outcomes.push(await runQuickAction(action, ctx));
      }
      finishRun(outcomes);
      if (outcomes.some((o) => o.state === 'ok' || o.state === 'queued' || o.state === 'needs_you')) {
        setText('');
        setVoiceMeta(null);
      }
    } finally {
      setBusy(false);
    }
  };

  const stage = (source = text) => {
    const trimmed = source.trim();
    if (!trimmed) {
      inputRef.current?.focus();
      return;
    }
    setView({ kind: 'review', actions: planQuickLog(trimmed), source: trimmed });
  };

  const pickChip = (chip: string) => {
    setText(chip);
    setVoiceMeta(null);
    stage(chip);
    inputRef.current?.focus();
  };

  const replaceOutcome = (id: string, next: QuickOutcome) =>
    setView((v) => (v.kind === 'receipts' ? { kind: 'receipts', outcomes: v.outcomes.map((o) => (o.id === id ? next : o)) } : v));

  return (
    <section ref={barRef} aria-label="AI Quick-Log" className={cx('panel relative overflow-hidden px-3.5 py-3 sm:px-4', className)}>
      <div className="mb-2 flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <label htmlFor={inputId} className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.13em] text-accent-ink">
          <IconSpark size={15} live /> AI Quick-Log
        </label>
        <span className="hidden text-[12px] text-ink-3 sm:inline">{preset.hint}</span>
        <span className="chip ml-auto" data-tip={ctx.hasModel ? 'Your connected model reads the sentence and calls typed tools.' : 'No model connected: the deterministic grammar reads the sentence. No tokens, no cost.'}>
          {ctx.hasModel ? (
            <>
              <IconCoach size={11} /> <span className="num">{coach.engine.model?.model_id ?? 'model'}</span>
            </>
          ) : (
            <>
              <CloudOff size={11} aria-hidden /> Offline grammar
            </>
          )}
        </span>
      </div>

      <VoicePanel voice={voice} />

      <form
        className="flex flex-wrap items-stretch gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void logNow();
        }}
      >
        <div className="relative min-w-[220px] flex-1">
          <input
            ref={inputRef}
            id={inputId}
            className="input !h-12 !pr-11 text-[15px]"
            value={text}
            placeholder={preset.placeholder}
            autoComplete="off"
            enterKeyHint="send"
            onChange={(e) => {
              setText(e.target.value);
              setVoiceMeta(null);
              if (view.kind === 'review') setView({ kind: 'idle' });
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && e.shiftKey) {
                e.preventDefault();
                stage();
              }
            }}
          />
          <MicButton voice={voice} className="absolute right-1.5 top-1.5 !h-9 !w-9" />
        </div>
        <button type="button" className="btn tactile h-12 flex-1 sm:flex-none" onClick={() => stage()} disabled={busy || !text.trim()} title="Build an editable plan — nothing is written (Shift+Enter)">
          <ClipboardList size={16} /> Stage / Review
        </button>
        <button type="submit" className="btn btn-primary tactile h-12 flex-1 sm:flex-none" disabled={busy || !text.trim()} title="Write it now — you get a receipt with Undo (Enter)">
          {busy ? <Loader2 size={16} className="animate-spin" /> : <ArrowUp size={16} strokeWidth={2.6} />} Log Now
        </button>
      </form>

      {/* live read-back: what the sentence will become */}
      {view.kind === 'idle' && text.trim() && livePlan.length > 0 ? (
        <div className="mt-2 flex flex-wrap items-center gap-1.5" aria-live="polite">
          <span className="text-[11px] font-semibold uppercase tracking-[0.1em] text-ink-3">Reads as</span>
          {livePlan.map((a) => {
            const label = describeAction(a);
            const Icon = KIND_ICON[a.kind];
            return (
              <span key={a.id} className={cx('chip', a.kind === 'unsupported' || a.problem ? 'chip-dashed' : 'chip-accent')} data-tip={a.problem ?? (a.kind === 'unsupported' ? a.reason : `From “${a.source}”`)}>
                {Icon ? <Icon size={11} /> : null}
                {label.title}
                {a.kind !== 'unsupported' && a.kind !== 'ask' ? <span className="num max-w-[190px] truncate font-normal opacity-80">{label.detail}</span> : null}
              </span>
            );
          })}
        </div>
      ) : null}

      {view.kind === 'idle' && !text.trim() ? (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-semibold uppercase tracking-[0.1em] text-ink-3">Try</span>
          {preset.chips.map((chip) => (
            <button key={chip} type="button" className="pill tactile !h-auto min-h-[30px] !py-1 text-left" onClick={() => pickChip(chip)} title="Fills the bar and stages a preview — nothing is written until you log it">
              {chip}
            </button>
          ))}
        </div>
      ) : null}

      {view.kind === 'review' ? (
        <Review
          actions={view.actions}
          source={view.source}
          date={ctx.date}
          busy={busy}
          onDiscard={() => setView({ kind: 'idle' })}
          onLog={(actions) => void logNow({ actions, source: view.source })}
          onDone={() => {
            setText('');
            setView({ kind: 'idle' });
          }}
        />
      ) : null}

      {view.kind === 'receipts' ? (
        <div className="rise mt-3 space-y-2 border-t border-line pt-3" role="status" aria-live="polite">
          {view.outcomes.map((o) => (
            <Receipt
              key={o.id}
              outcome={o}
              busy={busy}
              onReplace={(next) => replaceOutcome(o.id, next)}
              onChoose={async (choice) => {
                if (!o.result || !o.text) return;
                setBusy(true);
                try {
                  const result = await sendCommand(o.text, ctx, { ...(o.result.run_id ? { parentRunId: o.result.run_id } : {}), choice });
                  const next = outcomeFromCommand(o.id, o.kind, o.text, result);
                  replaceOutcome(o.id, next);
                  if (next.state === 'ok') {
                    notifyDataChanged();
                    toast.push({ title: next.title, detail: next.detail ?? undefined, tone: 'ok', undo: next.undo });
                  }
                } catch (error) {
                  toast.fail('Nothing was logged', error);
                } finally {
                  setBusy(false);
                }
              }}
            />
          ))}
          <div className="flex items-center justify-between gap-2 pt-0.5">
            <button type="button" className="btn btn-quiet btn-sm" onClick={() => coach.compose('', preset.drawerMode)}>
              <MessageCircle size={13} /> Continue in Coach
            </button>
            <button type="button" className="btn btn-quiet btn-sm" onClick={() => setView({ kind: 'idle' })}>
              Clear
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}

// ─────────────────────────────────────────────────────────────── review (nothing written yet)

function Review({
  actions,
  source,
  date,
  busy,
  onDiscard,
  onLog,
  onDone,
}: {
  actions: QuickAction[];
  source: string;
  date: string;
  busy: boolean;
  onDiscard: () => void;
  onLog: (actions: QuickAction[]) => void;
  onDone: () => void;
}) {
  const [removed, setRemoved] = useState<Set<string>>(() => new Set());
  const kept = actions.filter((a) => !removed.has(a.id));
  const staged = kept.filter((a) => a.kind === 'meal' || a.kind === 'sets');
  const direct = kept.filter((a) => a.kind !== 'meal' && a.kind !== 'sets');
  const loggable = direct.filter((a) => a.kind !== 'unsupported' && !a.problem);
  const slot = slotForHour(new Date().getHours() + new Date().getMinutes() / 60);

  useEffect(() => {
    if (kept.length === 0) onDiscard();
  }, [kept.length, onDiscard]);

  return (
    <div className="rise mt-3 border-t border-line pt-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <p className="eyebrow">
          Staged from “<span className="normal-case tracking-normal text-ink-2">{source}</span>” · nothing written yet
        </p>
        <button type="button" className="btn btn-quiet btn-sm" onClick={onDiscard}>
          <X size={13} /> Discard
        </button>
      </div>

      {direct.length > 0 ? (
        <ul className="space-y-1.5">
          {direct.map((a) => {
            const label = describeAction(a);
            const blocked = a.kind === 'unsupported' || Boolean(a.problem);
            return (
              <li key={a.id} className={cx('flex items-center gap-3 rounded-xl border px-3 py-2', blocked ? 'border-dashed border-line-strong' : 'border-line bg-surface')}>
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-sunk">{iconFor(a)}</span>
                <div className="min-w-0 flex-1">
                  <p className="text-[13.5px] font-semibold text-ink">{label.title}</p>
                  <p className={cx('truncate text-[12.5px]', blocked ? 'text-attn' : 'num text-ink-2')}>{a.problem ?? label.detail}</p>
                </div>
                <button type="button" className="btn btn-quiet btn-icon btn-sm" aria-label={`Remove ${label.title}`} onClick={() => setRemoved((s) => new Set(s).add(a.id))}>
                  <X size={14} />
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}

      {loggable.length > 0 ? (
        <button type="button" className="btn btn-primary tactile mt-2.5 w-full" disabled={busy} onClick={() => onLog(loggable)}>
          {busy ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} strokeWidth={2.6} />}
          Log {loggable.length === 1 ? 'this' : `these ${loggable.length}`} now
        </button>
      ) : null}

      {staged.map((a) =>
        a.kind === 'meal' ? (
          <div key={a.id} className="mt-3">
            <p className="label">Meal — check the match, grams and cooked / raw basis</p>
            <StagingList initialRows={stageFromText(a.text, slot)} date={date} compact onUndo={(ref) => runUndo(ref).then(() => notifyDataChanged())} onCommitted={() => (direct.length === 0 && staged.length === 1 ? window.setTimeout(onDone, 2600) : undefined)} />
          </div>
        ) : a.kind === 'sets' ? (
          <div key={a.id} className="mt-3">
            <p className="label">Sets — each line expands to N sets in one write</p>
            <SetStaging initialLines={a.lines} />
          </div>
        ) : null,
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── receipts

function Receipt({ outcome, busy, onReplace, onChoose }: { outcome: QuickOutcome; busy: boolean; onReplace: (next: QuickOutcome) => void; onChoose: (choice: string) => void | Promise<void> }) {
  const toast = useToast();
  const [undone, setUndone] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const r = outcome.result;

  if (r && r.status === 'awaiting_confirmation' && r.pending_confirmation) {
    return (
      <ConfirmationCard
        result={r}
        onResolved={(next) => {
          const o = outcomeFromCommand(outcome.id, outcome.kind, outcome.text ?? '', next);
          onReplace(o);
          if (o.state === 'ok') {
            notifyDataChanged();
            toast.push({ title: o.title, detail: o.detail ?? undefined, tone: 'ok', undo: o.undo });
          }
        }}
      />
    );
  }
  if (r && r.status === 'awaiting_clarification' && r.clarification) {
    return <ClarificationCard result={r} disabled={busy} onChoose={(choice) => void onChoose(choice)} />;
  }

  const tone = outcome.state === 'ok' ? 'ok' : outcome.state === 'failed' ? 'err' : 'attn';
  return (
    <div className={cx('flex items-start gap-3 rounded-xl border px-3 py-2.5', tone === 'ok' ? 'border-ok/45 bg-surface' : tone === 'err' ? 'border-err/55 bg-surface' : 'border-dashed border-line-strong')}>
      <span className={cx('mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full', tone === 'ok' ? 'bg-ok text-bg' : tone === 'err' ? 'bg-err text-bg' : 'bg-sunk text-ink-2')}>
        {outcome.state === 'ok' ? <Check size={13} strokeWidth={3} /> : outcome.state === 'queued' ? <CloudOff size={12} /> : <X size={13} strokeWidth={3} />}
      </span>
      <div className="min-w-0 flex-1">
        <p className={cx('text-[13.5px] font-semibold', undone ? 'text-ink-3 line-through' : 'text-ink')}>{outcome.title}</p>
        {outcome.detail ? <p className="mt-0.5 whitespace-pre-line text-[12.5px] leading-snug text-ink-2">{outcome.detail}</p> : null}
        {r?.warnings.length ? <p className="mt-1 text-[11.5px] text-attn">{r.warnings.map((w) => w.message).join(' ')}</p> : null}
        {r?.coach_cards?.map((card, i) => (
          <div key={i} className="mt-2 rounded-lg border border-line bg-sunk px-2.5 py-2">
            <p className="text-[12px] font-semibold text-ink">{card.title}</p>
            {card.lines.map((line, j) => (
              <p key={j} className="num text-[12px] leading-snug text-ink-2">
                {line}
              </p>
            ))}
          </div>
        ))}
      </div>
      {outcome.undo && !undone ? (
        <button
          type="button"
          className="btn btn-sm shrink-0"
          disabled={undoing}
          onClick={() => {
            setUndoing(true);
            runUndo(outcome.undo)
              .then(() => {
                setUndone(true);
                notifyDataChanged();
              })
              .catch((error: unknown) => toast.fail("Couldn't undo that", error))
              .finally(() => setUndoing(false));
          }}
        >
          {undoing ? <Loader2 size={13} className="animate-spin" /> : <Undo2 size={13} />} Undo
        </button>
      ) : undone ? (
        <span className="chip shrink-0">Undone</span>
      ) : null}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── "Let AI pre-fill" for manual forms

/**
 * A small companion for manual and bulk forms: describe the entry in words and the form fills itself.
 * Nothing is written — the caller maps the planned actions onto its own fields and the user still presses Save.
 */
export function AiPrefill({
  example,
  onPlan,
  label = 'Let AI pre-fill',
  className,
}: {
  example: string;
  /** Return true when at least one field was filled. */
  onPlan: (actions: QuickAction[], text: string) => boolean;
  label?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [miss, setMiss] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const apply = (source: string) => {
    const trimmed = source.trim();
    if (!trimmed) return;
    if (onPlan(planQuickLog(trimmed), trimmed)) {
      setOpen(false);
      setText('');
      setMiss(false);
    } else setMiss(true);
  };
  const voice = useVoiceRecorder((t) => {
    setText(t.text);
    apply(t.text);
  });

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  if (!open) {
    return (
      <button type="button" className={cx('btn btn-sm tactile border-accent/50 text-accent-ink', className)} onClick={() => setOpen(true)}>
        <IconSpark size={14} live /> {label}
      </button>
    );
  }
  return (
    <div className={cx('rise w-full rounded-xl border border-accent/45 bg-accent-soft p-2', className)}>
      <VoicePanel voice={voice} />
      <form
        className="flex items-center gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          apply(text);
        }}
      >
        <IconSpark size={16} className="ml-1 shrink-0" />
        <input
          ref={inputRef}
          className="input input-sm min-w-0 flex-1"
          value={text}
          placeholder={`e.g. ${example}`}
          aria-label="Describe the entry to pre-fill the form"
          onChange={(e) => {
            setText(e.target.value);
            setMiss(false);
          }}
        />
        <MicButton voice={voice} className="btn-sm" />
        <button type="submit" className="btn btn-primary btn-sm" disabled={!text.trim()}>
          Fill
        </button>
        <button type="button" className="btn btn-quiet btn-icon btn-sm" aria-label="Close pre-fill" onClick={() => setOpen(false)}>
          <X size={14} />
        </button>
      </form>
      {miss ? (
        <p className="mt-1.5 px-1 text-[12px] text-attn">
          Couldn&apos;t place that in this form. Try: <button type="button" className="underline" onClick={() => { setText(example); apply(example); }}>{example}</button>
        </p>
      ) : (
        <p className="mt-1.5 px-1 text-[11.5px] text-ink-3">Fills the fields below. Nothing is saved until you press the form&apos;s own button.</p>
      )}
    </div>
  );
}
