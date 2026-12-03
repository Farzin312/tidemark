'use client';

import { ArrowUp, Check, CloudOff, Loader2, MessageCircle, Undo2, X } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { notifyDataChanged, runUndo, type ServerCoachMode, type VisionKind } from '../../lib/client/api';
import { fmtTrim, localDate, slotForHour } from '../../lib/client/format';
import { useDebounced } from '../../lib/client/hooks';
import { humanizeError, humanizeWarning } from '../../lib/client/humanize';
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
import {
  displayToKcal, displayToKg, fluidPours, formatDistance, formatEnergy, formatFluid, formatLength,
  formatWeight, useUnits, weightDeltaUnit, weightDeltaValue, type Units,
} from '../../lib/client/units';
import { stageFromText } from '../../lib/client/staging';
import { SetStaging } from '../training/SetStaging';
import { CardioIcon, IconCoach, IconDrop, IconFuel, IconGoals, IconScale, IconSpark, IconTrain, type CadenceIcon } from '../ui/CadenceIcons';
import { useToast } from '../ui/Toast';
import { cx } from '../ui/kit';
import { CoachMealPreview, ClarificationCard, ConfirmationCard, ProposalCard } from './Cards';
import { useCoach, type CoachMode } from './CoachProvider';
import { AttachButton, AttachmentPreview, usePhotoAttachment, useVisionRun, VisionGateNotice, VisionResultCard } from './VisionAttach';
import { MicButton, useVoiceRecorder, VoicePanel } from './VoiceRecorder';

export type QuickLogContext = 'today' | 'nutrition' | 'training' | 'cardio' | 'progress' | 'goals';

interface Preset {
  placeholder: string;
  /** Three ultra-short examples; tapping one fills the bar and opens its preview. */
  chips: [string, string, string];
  coachMode: ServerCoachMode;
  drawerMode: CoachMode;
  /** What a photo attached on this screen most likely shows; absent = let the model classify it. */
  photoKind?: VisionKind;
}

export function quickLogPresets(units: Units): Record<QuickLogContext, Preset> {
  const water = `${fluidPours(units)[1]!.label.slice(1)} water`;
  const run = `Ran ${formatDistance(5000, units, { decimals: 0 })} in 24:30`;
  const weight = (kg: number) => formatWeight(kg, units, { decimals: units.body_weight_unit === 'kg' && !Number.isInteger(kg) ? 1 : 0 });
  const load = (kg: number, lb: number) => `${units.load_unit === 'kg' ? kg : lb} ${units.load_unit}`;
  const waist = formatLength(81.5, units, { decimals: units.length_unit === 'cm' ? 1 : 0 });
  const rate = `${fmtTrim(weightDeltaValue(-0.4, units)!, 1)} ${weightDeltaUnit(units)}/week`;
  return {
    today: { placeholder: 'Log anything…', chips: [`Weighed ${weight(78.4)}`, 'Log eggs & oats', run], coachMode: 'quick_log', drawerMode: 'quick' },
    nutrition: { placeholder: 'What did you eat?', chips: ['200g cooked chicken, 150g rice', water, "Copy yesterday's lunch"], coachMode: 'nutritionist', drawerMode: 'nutritionist' },
    training: { placeholder: 'Log sets…', chips: [`Bench 4x8 @ ${load(85, 185)}`, `Squat 5x5 @ ${load(100, 225)}`, 'Pull-ups 3x8 BW'], coachMode: 'strength', drawerMode: 'strength', photoKind: 'workout' },
    cardio: { placeholder: 'Log cardio…', chips: [run, `Rowed ${formatDistance(2000, units, { decimals: units.distance_unit === 'mi' ? 2 : 0 })} in 8:10`, 'Walked 40 min'], coachMode: 'quick_log', drawerMode: 'quick' },
    progress: { placeholder: 'Log a check-in…', chips: [`Weight ${units.body_weight_unit === 'lb' ? '172 lb' : weight(77.8)}`, `Waist ${waist}`, 'Resting HR 52'], coachMode: 'analyst', drawerMode: 'tdee', photoKind: 'scale' },
    goals: { placeholder: 'Set a target…', chips: [`Target ${formatEnergy(2350, units).replaceAll(',', '')} & 180g protein`, `Goal weight ${weight(75)} at ${rate}`, 'Train 4 sessions per week'], coachMode: 'nutritionist', drawerMode: 'nutritionist' },
  };
}

/** Feed display-unit goal amounts to the existing metric goal parser. A normal weigh-in accepts pounds. */
export function planCoachQuickLog(raw: string) {
  let text = raw.trim();
  if (/^(?:weight|weighed|goal weight)\b/i.test(text)) {
    text = text.replace(/(\d+)\s*st\s+(\d+(?:\.\d+)?)\s*lb\b/i, (_, st, lb) => `${Number(st) * 14 + Number(lb)} lb`);
  }
  if (/^(?:set\s+)?(?:my\s+)?(?:new\s+)?(?:goal|target)s?\b/i.test(text)) {
    text = text.replace(/(\d+(?:\.\d+)?)\s*lb(?:s)?\b/gi, (_, value) => `${Number(displayToKg(Number(value), 'lb').toFixed(4))} kg`)
      .replace(/(\d+(?:\.\d+)?)\s*kj\b/gi, (_, value) => `${Math.round(displayToKcal(Number(value), 'kJ'))} kcal`);
  }
  return planQuickLog(text);
}

function actionLabel(action: QuickAction, units: Units) {
  const label = describeAction(action);
  if (action.kind === 'water') return { ...label, detail: formatFluid(action.ml, units) };
  if (action.kind === 'weight') return { ...label, detail: formatWeight(displayToKg(action.value, action.unit), units) };
  if (action.kind === 'goal') {
    const detail = label.detail
      .replace(/([\d,]+) kcal/g, (_, n) => formatEnergy(Number(n.replaceAll(',', '')), units))
      .replace(/(-?[\d.]+) kg\/week/g, (_, n) => `${fmtTrim(weightDeltaValue(Number(n), units)!, 2)} ${weightDeltaUnit(units)}/week`)
      .replace(/reach ([\d.]+) kg/g, (_, n) => `reach ${formatWeight(Number(n), units)}`);
    return { ...label, detail };
  }
  return label;
}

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

type View = { kind: 'idle' } | { kind: 'review'; actions: QuickAction[]; source: string } | { kind: 'receipts'; outcomes: QuickOutcome[] } | { kind: 'photo' };

function onlyProposals(result?: QuickOutcome['result']) {
  return Boolean(result?.proposals.length && result.tool_calls.every((c) => c.status === 'proposal_created'));
}

/**
 * Inline quick-log capsule: one sentence and a mic. Enter logs it and leaves a receipt with Undo;
 * `Review` (Shift+Enter) opens an editable preview first. Idle, it is one row of input and one row of examples.
 *
 * A photo can be attached, pasted or dropped instead: the typed text becomes its note, the vision model reads
 * it. The reading shows up as a draft with one action to log it.
 */
export function QuickLogBar({ context, date, className }: { context: QuickLogContext; date?: string; className?: string }) {
  const units = useUnits();
  const preset = quickLogPresets(units)[context];
  const coach = useCoach();
  const toast = useToast();
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<View>({ kind: 'idle' });
  const [voiceMeta, setVoiceMeta] = useState<{ confidence?: number } | null>(null);
  /** While the field has focus on a phone, the example row steps aside so the keyboard leaves room. */
  const [focused, setFocused] = useState(false);
  const attachment = usePhotoAttachment();
  const vision = useVisionRun();
  const photo = attachment.photo;

  const ctx = useMemo<QuickContext>(() => ({ date: date ?? localDate(), coachMode: preset.coachMode, hasModel: coach.engine.hasModel }), [date, preset.coachMode, coach.engine.hasModel]);
  const live = useDebounced(text, 140);
  const livePlan = useMemo(() => planCoachQuickLog(live), [live]);

  const voice = useVoiceRecorder((t) => {
    setText((prev) => (prev.trim() ? `${prev.trim()}, ${t.text}` : t.text));
    setVoiceMeta(t.confidence !== undefined ? { confidence: t.confidence } : {});
    setView({ kind: 'idle' });
    inputRef.current?.focus();
  });

  const finishRun = (outcomes: QuickOutcome[]) => {
    const readable = outcomes.map((outcome) => outcome.state === 'failed' && outcome.detail
      ? { ...outcome, detail: humanizeError(new Error(outcome.detail)) }
      : outcome);
    setView({ kind: 'receipts', outcomes: readable });
    const wrote = outcomes.filter((o) => (o.state === 'ok' || o.state === 'queued') && !onlyProposals(o.result));
    const failed = readable.filter((o) => o.state === 'failed');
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
    } else if (failed.length > 0) {
      toast.push({ title: 'Nothing logged', detail: failed[0]?.detail ?? undefined, tone: 'err' });
    }
  };

  const logNow = async (override?: { actions: QuickAction[]; source: string }) => {
    const source = (override?.source ?? text).trim();
    if (!source || busy) return;
    const actions = override?.actions ?? planCoachQuickLog(source);
    setBusy(true);
    try {
      let outcomes: QuickOutcome[];
      if (ctx.hasModel && !override) {
        // A connected model reads the whole sentence in one request, with tool calls and confirmations.
        try {
          const result = await sendCommand(source, ctx, voiceMeta ? { voice: true, ...(voiceMeta.confidence !== undefined ? { confidence: voiceMeta.confidence } : {}) } : {});
          outcomes = [outcomeFromCommand('cmd', actions[0]?.kind ?? 'ask', source, result)];
        } catch (error) {
          outcomes = [{ id: 'cmd', kind: 'ask', state: 'failed', title: "Didn't go through", detail: humanizeError(error), undo: null }];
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

  const readPhoto = async () => {
    if (!photo || vision.status === 'working') return;
    setView({ kind: 'photo' });
    const res = await vision.run(photo.file, preset.photoKind ?? 'auto', text.trim() || undefined);
    if (res) {
      setText('');
      setVoiceMeta(null);
    }
  };

  const dropPhoto = () => {
    attachment.clear();
    vision.reset();
    setView((v) => (v.kind === 'photo' ? { kind: 'idle' } : v));
  };

  const stage = (source = text) => {
    const trimmed = source.trim();
    if (!trimmed) {
      inputRef.current?.focus();
      return;
    }
    setView({ kind: 'review', actions: planCoachQuickLog(trimmed), source: trimmed });
  };

  const pickChip = (chip: string) => {
    setText(chip);
    setVoiceMeta(null);
    stage(chip);
    inputRef.current?.focus();
  };

  const replaceOutcome = (id: string, next: QuickOutcome) =>
    setView((v) => (v.kind === 'receipts' ? { kind: 'receipts', outcomes: v.outcomes.map((o) => (o.id === id ? next : o)) } : v));

  const typing = text.trim() !== '';
  const reading = vision.status === 'working';

  return (
    <section aria-label="Quick log" className={cx('relative', className)} {...attachment.dropProps}>
      {attachment.dragging ? (
        <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center rounded-2xl border border-dashed border-accent bg-bg/90 text-[13px] font-semibold text-accent-ink" aria-hidden>
          Drop the photo to attach it
        </div>
      ) : null}
      <VoicePanel voice={voice} />
      {photo ? <AttachmentPreview photo={photo} onRemove={dropPhoto} busy={reading} hint={reading ? 'Reading the photo…' : 'Meal, label, scale or workout. Add a note if it helps, then send.'} className="mb-2" /> : null}
      {attachment.refusal ? (
        <p role="alert" className="mb-2 text-[12px] text-attn">
          {attachment.refusal}
        </p>
      ) : null}

      <form
        className="aurora-focus flex h-[52px] items-center gap-0.5 rounded-2xl pl-3.5 pr-1 focus-within:!border-accent focus-within:!shadow-[0_2px_0_var(--accent-lip),0_0_0_3px_var(--accent-soft)] sm:h-12"
        onSubmit={(e) => {
          e.preventDefault();
          if (photo) void readPhoto();
          else void logNow();
        }}
      >
        <label htmlFor={inputId} className="shrink-0">
          <IconSpark size={17} tone="accent" />
          <span className="sr-only">Quick log</span>
        </label>
        <input
          ref={inputRef}
          id={inputId}
          className="h-full min-w-0 flex-1 bg-transparent px-2 text-[15px] text-ink outline-none placeholder:text-ink-3"
          value={text}
          placeholder={photo ? 'Add a note (optional)' : preset.placeholder}
          autoComplete="off"
          enterKeyHint="send"
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onChange={(e) => {
            setText(e.target.value);
            setVoiceMeta(null);
            if (view.kind === 'review') setView({ kind: 'idle' });
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && e.shiftKey && !photo) {
              e.preventDefault();
              stage();
            }
          }}
        />
        <AttachButton
          onFile={(file) => {
            if (!attachment.attach(file)) return;
            vision.reset();
            setView({ kind: 'idle' });
            inputRef.current?.focus();
          }}
          disabled={busy || reading}
          label="Attach a photo"
          className="btn btn-icon btn-quiet !h-11 !w-11 !min-h-0 shrink-0 !rounded-full !border-transparent sm:!h-9 sm:!w-9"
        />
        <MicButton voice={voice} className="!h-11 !w-11 !min-h-0 shrink-0 !rounded-full !border-transparent sm:!h-9 sm:!w-9" />
        <button
          type="submit"
          disabled={busy || reading || (!typing && !photo)}
          aria-label={photo ? 'Read photo' : 'Log now'}
          title={photo ? 'Read photo (Enter)' : 'Log now (Enter)'}
          className="ml-0.5 grid h-11 w-11 shrink-0 place-items-center rounded-full bg-accent text-on-accent shadow-[0_2px_0_var(--accent-lip)] transition-[background-color,color,transform,box-shadow] duration-150 active:translate-y-px active:shadow-none disabled:bg-line/80 disabled:text-ink-3 disabled:shadow-none sm:h-9 sm:w-9"
        >
          {busy || reading ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <ArrowUp size={16} strokeWidth={2.6} aria-hidden />}
        </button>
      </form>

      {/* one quiet row: examples while empty; the read-back + Review once there is text */}
      {view.kind === 'idle' ? (
        <div
          className={cx('no-scrollbar -mx-4 mt-2 flex min-h-8 items-center gap-1.5 overflow-x-auto px-4 sm:-mx-1 sm:px-1', !typing && !photo && (focused || busy) && 'max-sm:hidden')}
          aria-live={typing ? 'polite' : undefined}
        >
          {photo ? (
            <p className="px-1 text-[12px] text-ink-3">Nothing is logged from a photo until you confirm the reading.</p>
          ) : typing ? (
            <>
              <button type="button" className="pill shrink-0 !min-h-8" onClick={() => stage()} disabled={busy} title="Preview before logging (Shift+Enter)">
                Review
              </button>
              {livePlan.map((a) => {
                const label = actionLabel(a, units);
                const Icon = KIND_ICON[a.kind];
                const blocked = a.kind === 'unsupported' || Boolean(a.problem);
                return (
                  <span key={a.id} className={cx('chip !h-7 shrink-0', blocked ? 'chip-dashed' : 'chip-accent')} title={a.problem ?? (a.kind === 'unsupported' ? a.reason : undefined)}>
                    {Icon ? <Icon size={12} /> : null}
                    {label.title}
                    {!blocked && a.kind !== 'ask' ? <span className="num max-w-[160px] truncate font-normal">{label.detail}</span> : null}
                  </span>
                );
              })}
            </>
          ) : (
            units.ready && preset.chips.map((chip) => (
              <button key={chip} type="button" className="pill tactile shrink-0 !min-h-8 !border-line !bg-elevated !font-medium !text-ink-2 hover:!border-accent/50 hover:!text-accent-ink" onClick={() => pickChip(chip)}>
                {chip}
              </button>
            ))
          )}
        </div>
      ) : null}

      {view.kind === 'review' ? (
        <Review
          actions={view.actions}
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

      {view.kind === 'photo' && (vision.result || vision.failure) ? (
        <div className="animate-enter mt-3 border-l-2 border-line-strong pl-3.5" aria-live="polite">
          {vision.failure ? (
            <VisionGateNotice failure={vision.failure} busy={vision.granting || reading} onGrant={() => void vision.grantAndRetry()} onRetry={() => void vision.retry()} className="!border-l-0 !pl-0" />
          ) : vision.result ? (
            <VisionResultCard result={vision.result} date={ctx.date} />
          ) : null}
          <div className="mt-2.5 flex items-center justify-between gap-2">
            <button type="button" className="btn btn-quiet btn-sm" onClick={() => coach.compose('', preset.drawerMode)}>
              <MessageCircle size={13} /> Continue in Coach
            </button>
            <button type="button" className="btn btn-quiet btn-sm" onClick={dropPhoto}>
              Clear
            </button>
          </div>
        </div>
      ) : null}

      {view.kind === 'receipts' ? (
        <div className="animate-enter mt-2.5 space-y-2" role="status" aria-live="polite">
          {view.outcomes.map((o) => (
            <Receipt
              key={o.id}
              outcome={o}
              date={ctx.date}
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
                  toast.fail('Nothing logged', error);
                } finally {
                  setBusy(false);
                }
              }}
            />
          ))}
          <div className="-mx-2 flex items-center justify-between gap-2">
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
  date,
  busy,
  onDiscard,
  onLog,
  onDone,
}: {
  actions: QuickAction[];
  date: string;
  busy: boolean;
  onDiscard: () => void;
  onLog: (actions: QuickAction[]) => void;
  onDone: () => void;
}) {
  const units = useUnits();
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
    <div className="animate-enter mt-2.5 border-t border-line pt-2.5">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <p className="eyebrow">Preview · nothing saved yet</p>
        <button type="button" className="btn btn-quiet btn-sm" onClick={onDiscard}>
          <X size={13} /> Discard
        </button>
      </div>

      {direct.length > 0 ? (
        <ul className="divide-y divide-line/70 border-y border-line/70">
          {direct.map((a) => {
            const label = actionLabel(a, units);
            const blocked = a.kind === 'unsupported' || Boolean(a.problem);
            return (
              <li key={a.id} className={cx('flex items-center gap-3 py-2', blocked && '')}>
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-surface">{iconFor(a)}</span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13.5px] font-semibold text-ink">{label.title}</p>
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
          Log {loggable.length === 1 ? 'now' : `${loggable.length} now`}
        </button>
      ) : null}

      {staged.map((a) =>
        a.kind === 'meal' ? (
          <div key={a.id} className="mt-3">
            <p className="label">Meal items</p>
            <CoachMealPreview initialRows={stageFromText(a.text, slot)} date={date} onUndo={(ref) => runUndo(ref).then(() => notifyDataChanged())} onCommitted={() => (direct.length === 0 && staged.length === 1 ? window.setTimeout(onDone, 2600) : undefined)} />
          </div>
        ) : a.kind === 'sets' ? (
          <div key={a.id} className="mt-3">
            <p className="label">Sets</p>
            <SetStaging initialLines={a.lines} />
          </div>
        ) : null,
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── receipts

function Receipt({ outcome, date, busy, onReplace, onChoose }: { date: string; outcome: QuickOutcome; busy: boolean; onReplace: (next: QuickOutcome) => void; onChoose: (choice: string) => void | Promise<void> }) {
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
    return <ClarificationCard result={r} date={date} disabled={busy} onMealCommitted={({ items, unresolved, undo }) => onReplace({
      id: outcome.id, kind: 'meal', state: items > 0 ? 'ok' : 'skipped', title: `${items} meal items logged`,
      detail: unresolved.length ? `Still unresolved: ${unresolved.join(', ')}` : null, undo,
    })} onChoose={(choice) => void onChoose(choice)} />;
  }

  const reviewing = onlyProposals(r);
  const tone = reviewing ? 'attn' : outcome.state === 'ok' ? 'ok' : outcome.state === 'failed' ? 'err' : 'attn';
  return (
    <div className={cx('flex items-start gap-2.5 rounded-xl border bg-surface/40 py-2 pl-3 pr-1.5', tone === 'err' ? 'border-err/35' : 'border-line/80')}>
      <span className={cx('mt-[3px] grid h-4 w-4 shrink-0 place-items-center rounded-[5px]', tone === 'ok' ? 'bg-ok text-bg' : tone === 'err' ? 'bg-err text-bg' : 'bg-sunken text-ink-2')}>
        {reviewing ? <IconSpark size={12} /> : outcome.state === 'ok' ? <Check size={10} strokeWidth={3} /> : outcome.state === 'queued' ? <CloudOff size={9} /> : <X size={10} strokeWidth={3} />}
      </span>
      <div className="min-w-0 flex-1">
        <p className={cx('text-[13.5px] font-medium', undone ? 'text-ink-3 line-through' : 'text-ink')}>{reviewing ? 'Review proposed changes' : outcome.title}</p>
        {outcome.detail ? <p className="mt-0.5 whitespace-pre-line text-[12.5px] leading-snug text-ink-2">{outcome.detail}</p> : null}
        {r?.proposals.map((proposal) => <ProposalCard key={proposal.id} proposal={proposal} runId={r.run_id} />)}
        {r?.warnings.length ? <p className="mt-1 text-[12px] text-attn">{r.warnings.map(humanizeWarning).join(' ')}</p> : null}
        {r?.coach_cards?.map((card, i) => (
          <div key={i} className="mt-2 border-l-2 border-line-strong pl-2.5">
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
          className="btn btn-quiet btn-sm !min-h-8 shrink-0 !px-2.5"
          disabled={undoing}
          onClick={() => {
            setUndoing(true);
            runUndo(outcome.undo)
              .then(() => {
                setUndone(true);
                notifyDataChanged();
              })
              .catch((error: unknown) => toast.fail("Couldn't undo", error))
              .finally(() => setUndoing(false));
          }}
        >
          {undoing ? <Loader2 size={13} className="animate-spin" /> : <Undo2 size={13} />} Undo
        </button>
      ) : undone ? (
        <span className="shrink-0 self-center pr-1.5 text-[12px] font-medium text-ink-3">Reverted</span>
      ) : null}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── "Let AI pre-fill" for manual forms

/**
 * A small companion for manual and bulk forms: describe the entry in words and the form fills itself.
 * The caller maps the planned actions onto its form, where the user presses Save.
 */
export function AiPrefill({
  example,
  onPlan,
  label = 'AI pre-fill',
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
    if (onPlan(planCoachQuickLog(trimmed), trimmed)) {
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
        <IconSpark size={14} /> {label}
      </button>
    );
  }
  return (
    <div className={cx('animate-enter w-full rounded-xl border border-accent/40 bg-accent-soft p-2', className)}>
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
          Couldn&apos;t place that. Try:{' '}
          <button
            type="button"
            className="underline underline-offset-2"
            onClick={() => {
              setText(example);
              apply(example);
            }}
          >
            {example}
          </button>
        </p>
      ) : null}
    </div>
  );
}
