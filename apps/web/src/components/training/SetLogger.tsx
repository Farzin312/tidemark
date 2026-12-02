'use client';

import { ArrowRight, Check, ChevronDown, ChevronRight, Flame, Loader2, Plus, Repeat2, Shuffle, Trash2, X } from 'lucide-react';
import { useId, useState } from 'react';
import type { LoadMode } from '@cadence/contracts';
import { fmtTrim, toNumber } from '../../lib/client/format';
import { prescriptionExtras, setsRepsText } from '../../lib/client/programs';
import type { QuickAction } from '../../lib/client/quicklog';
import { LOAD_MODE_LABEL, PLATE_STEP, previewSet, toKg, type DraftSet } from '../../lib/client/training-math';
import { loadIncrements, type LoadUnit } from '../../lib/client/units';
import { AiPrefill } from '../coach/QuickLogBar';
import { PR_LABEL, PrMedal } from '../ui/CadenceIcons';
import { Num } from '../ui/Num';
import { cx, InlineError, QueuedChip } from '../ui/kit';
import {
  completedWork,
  cueText,
  draftLabel,
  kgText,
  loadIn,
  MODES,
  modeShort,
  monthDay,
  newRow,
  resolveRows,
  RPES,
  SET_TYPES,
  setLoadText,
  setQuantityText,
  sideOf,
  TYPE_LABEL,
  TYPE_TAG,
  type Cue,
  type LiveDraft,
  type Picked,
  type PlanItem,
  type RowDraft,
  type RowView,
  type SetDto,
  type SetKind,
  type Side,
} from './live';
import { PROGRESSION_LABEL, planBadges } from './plan';
import { plateButtonLabel } from './PlateLoader';
import { SetEditor } from './SetEditor';
import type { EditingSet } from './SessionLog';

/** `Set | Load | Reps | RPE | ✓`: every interactive cell is at least 44px. */
const GRID = 'grid grid-cols-[32px_minmax(0,1fr)_64px_52px_44px] items-center gap-x-1.5';

const SIDES: { value: Side; label: string }[] = [
  { value: 'both', label: 'Both' },
  { value: 'left', label: 'Left' },
  { value: 'right', label: 'Right' },
];

export interface LogRequest {
  draft: LiveDraft;
  side: Side;
  /** The pending row this set came from, removed once the write lands. */
  rowKey?: string;
}

function rowDraft(view: RowView, mode: LoadMode, unit: LoadUnit): LiveDraft {
  return {
    set_type: view.type,
    load_mode: mode,
    load: view.row.load ?? view.load ?? 0,
    unit: view.row.load != null ? view.row.loadUnit ?? unit : unit,
    duration_s: view.duration_s,
    reps: view.reps,
    rpe: view.row.rpe,
  };
}

function canLogRow(view: RowView, mode: LoadMode): boolean {
  return (view.duration_s ?? view.reps ?? 0) >= 1 && (view.duration_s ?? 0) <= 86400 && (mode === 'bodyweight_only' || (view.load !== null && view.load > 0));
}

/**
 * The active exercise: what it is, what the plan asks, what happened last time, and a set table where each
 * row logs in one tap. Load mode and the default set type sit behind one disclosure; manual entry never waits
 * on the optional AI pre-fill.
 */
export function SetLogger({
  sessionId,
  exercise,
  planItem,
  dayDeload,
  sets,
  cue,
  cueLoading,
  unit,
  bodyweightKg,
  rows,
  onRows,
  busy,
  error,
  queued,
  flash,
  editing,
  onEditing,
  onLog,
  onRemoveSet,
  onMode,
  onUnilateral,
  onSwap,
  onSearchSwap,
  onRamp,
  barLift,
  onPlates,
  onPrefill,
  next,
  onNext,
}: {
  sessionId: string;
  exercise: Picked;
  /** The planned movement this exercise is logging against, when it is on the plan. */
  planItem: PlanItem | null;
  dayDeload: boolean;
  /** Sets already logged for this exercise in the session. */
  sets: readonly SetDto[];
  cue: Cue | null;
  cueLoading: boolean;
  unit: LoadUnit;
  bodyweightKg: number | null;
  rows: readonly RowDraft[];
  onRows: (rows: RowDraft[]) => void;
  busy: boolean;
  error: unknown;
  queued: number;
  flash: ReadonlySet<string>;
  editing: EditingSet | null;
  onEditing: (next: EditingSet | null) => void;
  onLog: (requests: LogRequest[]) => Promise<boolean>;
  onRemoveSet: (set: SetDto) => Promise<boolean>;
  onMode: (mode: LoadMode) => void;
  onUnilateral: (next: boolean) => void;
  /** Swap to one of the plan's alternatives by name. */
  onSwap: (name: string) => void;
  onSearchSwap: () => void;
  /** Warm-up ramp drafts toward a top load, or `null` when a ramp makes no sense for this lift or load. */
  onRamp: (topLoad: number) => DraftSet[] | null;
  /** Barbell, smith machine, trap bar or EZ bar: the plate calculator is offered beside the table. */
  barLift: boolean;
  onPlates: (rowKey: string | null, loadKg: number | null) => void;
  onPrefill: (actions: QuickAction[], text: string) => boolean;
  next: { name: string } | null;
  onNext: () => void;
}) {
  const optionsId = useId();
  const swapId = useId();
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [swapOpen, setSwapOpen] = useState(false);
  const [defaultType, setDefaultType] = useState<SetKind>('working');
  const [rowOpen, setRowOpen] = useState<string | null>(null);

  const plan = planItem?.plan ?? null;
  const mode = exercise.mode;
  const weighted = mode !== 'bodyweight_only';
  const views = resolveRows(rows, { logged: sets, cue, plan, unit, defaultType });
  const first = views[0] ?? null;
  const badges = plan ? planBadges(plan, dayDeload) : exercise.unilateral ? [{ key: 'unilateral' as const, label: 'Unilateral', tip: 'Sets and reps are per side' }] : [];
  const alternatives = (plan?.alternatives ?? []).filter((a) => a.trim().length > 0);
  const increment = plan?.progression_rule?.increment;
  const step = increment ? loadIn(toKg(increment.value, increment.unit), unit) : loadIncrements(unit).small;
  const nudge = PLATE_STEP[unit];
  const target = plan?.target_load ? loadIn(toKg(plan.target_load.value, plan.target_load.unit), unit) : null;
  const extras = plan ? prescriptionExtras(plan) : '';
  const done = planItem ? planItem.done : completedWork(sets);
  const complete = planItem !== null && planItem.done >= planItem.plan.sets;
  const firstLoadKg = first && mode === 'external' && first.load !== null ? toKg(first.load, unit) : null;
  const timed = plan ? plan.duration_s != null : (sets.at(-1)?.duration_s != null && sets.at(-1)?.reps == null);
  const ramp = !timed && first && mode === 'external' && first.load !== null ? onRamp(first.load) : null;
  const preview = first && first.reps != null ? previewSet({ ...rowDraft(first, mode, unit), reps: first.reps }, bodyweightKg) : null;

  const patchRow = (key: string, change: Partial<RowDraft>) => onRows(rows.map((r) => (r.key === key ? { ...r, ...change, ...(change.load != null ? { loadUnit: unit } : {}) } : r)));
  const removeRow = (key: string) => {
    onRows(rows.filter((r) => r.key !== key));
    setRowOpen((k) => (k === key ? null : k));
  };

  /** Fill every pending row from last session (plus an optional load bump); adds a row when none is pending. */
  const applyCue = (bump: number) => {
    if (!cue) return;
    const base = rows.length > 0 ? [...rows] : [newRow()];
    const working = completedWork(sets);
    onRows(
      base.map((r, i) => {
        const prev = cue.sets[working + i] ?? cue.top;
        const kg = prev.weight_kg ?? cue.top.weight_kg;
        return {
          ...r,
          reps: prev.reps ?? cue.top.reps ?? r.reps,
          ...(mode === 'external' && kg !== null ? { load: Number((loadIn(kg, unit) + bump).toFixed(2)), loadUnit: unit } : {}),
        };
      }),
    );
  };

  const logRow = (view: RowView) => {
    if (!canLogRow(view, mode) || busy) return;
    setRowOpen(null);
    void onLog([{ draft: rowDraft(view, mode, unit), side: view.row.side, rowKey: view.row.key }]);
  };

  return (
    <section aria-label={`Log ${exercise.name}`} className="min-w-0 [overflow-wrap:anywhere]">
      {/* ── what is being logged */}
      <header>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <p className="eyebrow">{planItem ? 'On the plan' : 'Off plan'}</p>
          {badges.map((b) => (
            <span key={b.key} className={cx('chip', b.key === 'deload' && 'chip-attn')} title={b.tip}>
              {b.label}
            </span>
          ))}
          {queued > 0 ? (
            <span className="inline-flex items-center gap-1.5">
              <QueuedChip /> <span className="num text-[11.5px] text-ink-3">{queued}</span>
            </span>
          ) : null}
        </div>
        <h3 className="display mt-1 text-[24px] text-ink">{exercise.name}</h3>
        {exercise.variant_name && exercise.variant_name.toLowerCase() !== exercise.name.toLowerCase() ? <p className="text-[13.5px] text-ink-2">{exercise.variant_name}</p> : null}

        <dl className="mt-2 grid gap-y-0.5 text-[13px] leading-snug">
          {plan ? (
            <div className="flex gap-1.5">
              <dt className="shrink-0 text-ink-3">Target:</dt>
              <dd className="num min-w-0 text-ink-2">
                {setsRepsText(plan)}
                {extras ? ` · ${extras}` : ''}
                {target !== null ? ` · ${fmtTrim(target, 2)} ${unit}` : ''}
                {plan.progression_rule ? ` · ${PROGRESSION_LABEL[plan.progression_rule.type]}` : ''}
              </dd>
            </div>
          ) : null}
          <div className="flex gap-1.5">
            <dt className="shrink-0 text-ink-3">{cue ? `Last (${monthDay(cue.date)}):` : 'Last:'}</dt>
            <dd className={cx('num min-w-0', cue ? 'font-semibold text-ink' : 'text-ink-3')}>{cue ? cueText(cue, unit) : cueLoading ? 'Looking…' : '— no earlier session'}</dd>
          </div>
          {plan?.notes ? (
            <div className="flex gap-1.5">
              <dt className="shrink-0 text-ink-3">Note:</dt>
              <dd className="min-w-0 text-ink-2">{plan.notes}</dd>
            </div>
          ) : null}
        </dl>

        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          {cue ? (
            <button type="button" className="btn btn-sm tactile" onClick={() => applyCue(0)} title="Fill the open sets from last time">
              <Repeat2 size={14} aria-hidden /> Match
            </button>
          ) : null}
          {cue && mode === 'external' && cue.top.weight_kg !== null ? (
            <button type="button" className="btn btn-sm tactile num" onClick={() => applyCue(step)} title={`Last time plus ${fmtTrim(step, 2)} ${unit}`}>
              +{fmtTrim(step, 2)} {unit}
            </button>
          ) : null}
          <button type="button" className="btn btn-quiet btn-sm" aria-expanded={swapOpen} aria-controls={swapId} onClick={() => setSwapOpen(!swapOpen)}>
            <Shuffle size={14} aria-hidden /> Swap
          </button>
          <button
            type="button"
            className="btn btn-quiet btn-sm"
            aria-expanded={optionsOpen}
            aria-controls={optionsId}
            title="Load mode and set type"
            onClick={() => setOptionsOpen(!optionsOpen)}
          >
            {modeShort(mode)} · {TYPE_LABEL[defaultType]}
            <ChevronDown size={14} className={cx('transition-transform', optionsOpen && 'rotate-180')} aria-hidden />
          </button>
          <AiPrefill example={unit === 'lb' ? '185 x 8 rpe 8' : '85kg x 8 rpe 8'} label="AI pre-fill" onPlan={onPrefill} />
        </div>

        {swapOpen ? (
          <div id={swapId} className="rise mt-2.5 border-l-2 border-line pl-3">
            <p className="label">{alternatives.length > 0 ? 'Alternatives on the plan' : 'No alternatives on the plan'}</p>
            <div className="flex flex-wrap gap-1.5">
              {alternatives.map((name) => (
                <button
                  key={name}
                  type="button"
                  className="pill max-w-full"
                  data-tone="quiet"
                  onClick={() => {
                    setSwapOpen(false);
                    onSwap(name);
                  }}
                >
                  <span className="truncate">{name}</span>
                </button>
              ))}
              <button
                type="button"
                className="pill"
                data-tone="quiet"
                onClick={() => {
                  setSwapOpen(false);
                  onSearchSwap();
                }}
              >
                Search another…
              </button>
            </div>
            {planItem ? <p className="mt-1.5 text-[12px] text-ink-3">Sets logged on the swap count toward this planned movement here.</p> : null}
          </div>
        ) : null}

        {optionsOpen ? (
          <div id={optionsId} className="rise mt-2.5 border-l-2 border-line pl-3">
            <span className="label">Load mode</span>
            <div role="radiogroup" aria-label="Load mode" className="flex flex-wrap gap-1.5">
              {MODES.map((m) => (
                <button key={m.value} type="button" role="radio" aria-checked={mode === m.value} data-on={mode === m.value} data-tone="quiet" className="pill" title={LOAD_MODE_LABEL[m.value]} onClick={() => onMode(m.value)}>
                  {m.short}
                </button>
              ))}
            </div>
            <span className="label mt-3">Set type for new sets</span>
            <div role="radiogroup" aria-label="Set type for new sets" className="flex flex-wrap gap-1.5">
              {SET_TYPES.map((t) => (
                <button key={t.value} type="button" role="radio" aria-checked={defaultType === t.value} data-on={defaultType === t.value} data-tone="quiet" className="pill" onClick={() => setDefaultType(t.value)}>
                  {t.label}
                </button>
              ))}
            </div>
            <div className="mt-3">
              <button type="button" role="switch" aria-checked={exercise.unilateral} data-on={exercise.unilateral} data-tone="quiet" className="pill" title="Reps count per side, and each set can be tagged left or right" onClick={() => onUnilateral(!exercise.unilateral)}>
                Per side {exercise.unilateral ? 'on' : 'off'}
              </button>
            </div>
          </div>
        ) : null}
      </header>

      {/* ── the set table */}
      <div className="mt-4">
        <div className={cx(GRID, 'border-b border-line pb-1.5')} aria-hidden>
          <span className="eyebrow !text-[10px]">Set</span>
          <span className="eyebrow !text-[10px]">{weighted ? `Load (${unit})` : 'Load'}</span>
          <span className="eyebrow !text-[10px]">{timed ? 'Sec' : 'Reps'}</span>
          <span className="eyebrow !text-[10px]">RPE</span>
          <span className="eyebrow text-center !text-[10px]">✓</span>
        </div>
        <ol>
          {sets.map((s, i) => {
            const open = editing?.id === s.id && editing.where === 'table';
            const side = sideOf(s.notes);
            const tag = TYPE_TAG[s.set_type];
            return (
              <li key={s.id} className={cx('border-b border-line', flash.has(s.id) && 'animate-enter bg-gold/10')}>
                <div className={GRID}>
                  <span className="num flex h-7 w-7 items-center justify-center rounded-md border border-ok/40 bg-ok-soft/70 text-[12px] font-semibold text-ok" title={TYPE_LABEL[s.set_type] ?? s.set_type}>
                    {tag ?? i + 1}
                  </span>
                  <button
                    type="button"
                    className="col-span-3 grid min-h-[44px] grid-cols-subgrid items-center text-left"
                    aria-expanded={open}
                    title={open ? 'Close the editor' : 'Edit this set'}
                    onClick={() => onEditing(open ? null : { id: s.id, where: 'table' })}
                  >
                    <span className="num flex min-w-0 items-center gap-1.5 truncate text-[15px] font-semibold text-ink">
                      {setLoadText(s, unit)}
                      {side ? <span className="chip !h-5 !px-1.5 font-sans">{side === 'left' ? 'L' : 'R'}</span> : null}
                      {s.pr_flags.map((f) => (
                        <span key={f} title={`Personal record: ${PR_LABEL[f]}`} className="shrink-0">
                          <PrMedal flag={f} size={16} />
                        </span>
                      ))}
                    </span>
                    <span className="num text-[15px] font-semibold text-ink">{setQuantityText(s)}</span>
                    <span className="num text-[13.5px] text-ink-2">{s.rir !== null ? fmtTrim(10 - s.rir, 1) : '—'}</span>
                    <span className="sr-only">
                      {' '}
                      · set {i + 1}, logged. {open ? 'Close editor' : 'Edit'}
                    </span>
                  </button>
                  <button type="button" className="btn btn-quiet btn-icon btn-sm" aria-label={`Remove set ${i + 1} of ${exercise.name}`} onClick={() => void onRemoveSet(s)}>
                    <Trash2 size={14} />
                  </button>
                </div>
                {open ? <SetEditor key={s.id} sessionId={sessionId} set={s} exerciseName={exercise.name} unit={unit} onClose={() => onEditing(null)} onDelete={() => onRemoveSet(s)} /> : null}
              </li>
            );
          })}
          {views.map((view, i) => (
            <PendingRow
              key={`${view.row.key}:${unit}`}
              view={view}
              mode={mode}
              unit={unit}
              nudge={nudge}
              primary={i === 0}
              busy={busy}
              unilateral={exercise.unilateral}
              exerciseName={exercise.name}
              open={rowOpen === view.row.key}
              onToggle={() => setRowOpen(rowOpen === view.row.key ? null : view.row.key)}
              onChange={(change) => patchRow(view.row.key, change)}
              onRemove={() => removeRow(view.row.key)}
              onLog={() => logRow(view)}
            />
          ))}
        </ol>

        {complete && rows.length === 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line py-2.5">
            <p className="flex items-center gap-1.5 text-[13.5px] font-medium text-ok">
              <Check size={15} strokeWidth={3} aria-hidden /> All {planItem?.plan.sets} planned sets logged
            </p>
            {next ? (
              <button type="button" className="btn btn-sm tactile max-w-full" onClick={onNext}>
                <span className="truncate">Next: {next.name}</span> <ArrowRight size={14} className="shrink-0" aria-hidden />
              </button>
            ) : null}
          </div>
        ) : null}

        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          <button type="button" className="btn btn-sm tactile" onClick={() => onRows([...rows, newRow()])}>
            <Plus size={14} aria-hidden /> Add set
          </button>
          {barLift && mode === 'external' ? (
            <button type="button" className="btn btn-quiet btn-sm num" title="Open the plate calculator for this load" onClick={() => onPlates(first?.row.key ?? null, firstLoadKg)}>
              {plateButtonLabel(firstLoadKg, unit)} <ChevronRight size={14} aria-hidden />
            </button>
          ) : null}
          {ramp ? (
            <button
              type="button"
              className="btn btn-quiet btn-sm"
              disabled={busy}
              title={`Log three warm-up sets: ${ramp.map((d) => `${fmtTrim(d.load, 2)} × ${d.reps}`).join(', ')} ${unit}`}
              onClick={() => void onLog(ramp.map((draft) => ({ draft, side: 'both' as const })))}
            >
              <Flame size={14} aria-hidden /> Warm-up ramp
            </button>
          ) : null}
        </div>

        <p className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px] text-ink-3">
          <span className="num">
            {done}
            {planItem ? `/${planItem.plan.sets}` : ''} working set{(planItem ? planItem.plan.sets : done) === 1 ? '' : 's'}
          </span>
          {preview && mode !== 'external' && preview.effectiveKg !== null ? <span className="num">Effective {kgText(preview.effectiveKg, unit)}</span> : null}
          {preview ? (
            <span>
              Next set e1RM{' '}
              <Num
                value={preview.e1rmKg === null ? null : loadIn(preview.e1rmKg, unit)}
                decimals={1}
                unit={unit}
                estimated
                why="Epley estimate from load × reps. Not computed above 12 reps."
                unknownTip={preview.note ?? 'Not estimated for this set'}
              />
            </span>
          ) : null}
        </p>
        {exercise.unilateral ? <p className="mt-1 text-[12px] leading-snug text-ink-3">Each set counts per side. Tag a set Left or Right from its RPE cell, or leave it as both sides.</p> : null}
        {error ? <InlineError error={error} /> : null}
      </div>
    </section>
  );
}

function PendingRow({
  view,
  mode,
  unit,
  nudge,
  primary,
  busy,
  unilateral,
  exerciseName,
  open,
  onToggle,
  onChange,
  onRemove,
  onLog,
}: {
  view: RowView;
  mode: LoadMode;
  unit: LoadUnit;
  nudge: number;
  /** The next set to log: its ✓ is the one filled button in the table. */
  primary: boolean;
  busy: boolean;
  unilateral: boolean;
  exerciseName: string;
  open: boolean;
  onToggle: () => void;
  onChange: (change: Partial<RowDraft>) => void;
  onRemove: () => void;
  onLog: () => void;
}) {
  const stripId = useId();
  const [loadText, setLoadText] = useState<string | null>(null);
  const [repsText, setRepsText] = useState<string | null>(null);
  const { row } = view;
  const weighted = mode !== 'bodyweight_only';
  const ok = canLogRow(view, mode);
  const tag = TYPE_TAG[view.type];
  const label = draftLabel(rowDraft(view, mode, unit));
  const timed = view.duration_s != null;
  const loadLabel = mode === 'weighted_bodyweight' ? 'added load' : mode === 'assisted_bodyweight' ? 'assistance' : 'load';

  return (
    <li className="border-b border-line">
      <form
        className={cx(GRID, 'py-1')}
        onSubmit={(e) => {
          e.preventDefault();
          onLog();
        }}
      >
        <span className="num flex h-7 w-7 items-center justify-center rounded-md border border-line text-[12px] font-semibold text-ink-2" title={TYPE_LABEL[view.type]}>
          {tag ?? view.number}
        </span>
        {weighted ? (
          <input
            className={cx('input input-num !h-11 !px-2 text-[16px]', row.load === null ? 'text-ink-2' : 'font-semibold text-ink')}
            inputMode="decimal"
            enterKeyHint="done"
            placeholder="—"
            aria-label={`Set ${view.number} ${loadLabel} in ${unit}`}
            title={view.suggested ? 'Suggested from your last set. Type to change it.' : undefined}
            value={loadText ?? (view.load === null ? '' : fmtTrim(view.load, 2))}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => {
              setLoadText(e.target.value);
              const n = toNumber(e.target.value);
              onChange({ load: n !== null && n >= 0 ? n : null });
            }}
            onBlur={() => setLoadText(null)}
          />
        ) : (
          <span className="flex h-11 items-center text-[15px] font-semibold text-ink-2">BW</span>
        )}
        <input
          className={cx('input input-num !h-11 !px-2 text-[16px]', (timed ? row.duration_s : row.reps) == null ? 'text-ink-2' : 'font-semibold text-ink')}
          inputMode="numeric"
          enterKeyHint="done"
          aria-label={`Set ${view.number} ${timed ? 'seconds' : 'reps'}`}
          value={repsText ?? String(view.duration_s ?? view.reps)}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => {
            setRepsText(e.target.value);
            const n = toNumber(e.target.value);
            onChange({ [timed ? 'duration_s' : 'reps']: n !== null && n >= 1 ? Math.round(n) : null });
          }}
          onBlur={() => setRepsText(null)}
        />
        <button
          type="button"
          className={cx('num flex h-11 items-center justify-center rounded-xl border text-[14px] transition-colors', open ? 'border-ink-3 text-ink' : 'border-line text-ink-2 hover:border-ink-3')}
          aria-expanded={open}
          aria-controls={stripId}
          aria-label={`Set ${view.number}: RPE ${row.rpe === null ? 'not set' : fmtTrim(row.rpe, 1)}. Open RPE, set type${unilateral ? ', side' : ''} and remove`}
          title="RPE, set type and more"
          onClick={onToggle}
        >
          {row.rpe === null ? '—' : fmtTrim(row.rpe, 1)}
        </button>
        <button type="submit" className={cx('btn btn-icon tactile !h-11 !min-h-[44px] !w-11', primary ? 'btn-ink' : undefined)} disabled={!ok || busy} aria-label={`Log set ${view.number} of ${exerciseName}: ${label}`} title={ok ? `Log ${label}` : `Enter a load and ${timed ? 'seconds' : 'reps'} first`}>
          {busy && primary ? <Loader2 size={17} className="animate-spin" /> : <Check size={17} strokeWidth={3} />}
        </button>
      </form>
      {open ? (
        <div id={stripId} className="rise mb-2.5 ml-1 mt-1 border-l-2 border-line pl-3">
          <span className="label">RPE · tap again to clear</span>
          <div role="radiogroup" aria-label="Rate of perceived exertion" className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-0.5">
            {RPES.map((r) => (
              <button key={r} type="button" role="radio" aria-checked={row.rpe === r} data-on={row.rpe === r} data-tone="quiet" className="pill num shrink-0" onClick={() => onChange({ rpe: row.rpe === r ? null : r })}>
                {fmtTrim(r, 1)}
              </button>
            ))}
          </div>
          <span className="label mt-2.5">Set type</span>
          <div role="radiogroup" aria-label="Set type" className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-0.5">
            {SET_TYPES.map((t) => (
              <button key={t.value} type="button" role="radio" aria-checked={view.type === t.value} data-on={view.type === t.value} data-tone="quiet" className="pill shrink-0" onClick={() => onChange({ type: t.value })}>
                {t.label}
              </button>
            ))}
          </div>
          {unilateral ? (
            <>
              <span className="label mt-2.5">Side</span>
              <div role="radiogroup" aria-label="Side" className="flex flex-wrap gap-1.5">
                {SIDES.map((s) => (
                  <button key={s.value} type="button" role="radio" aria-checked={row.side === s.value} data-on={row.side === s.value} data-tone="quiet" className="pill" onClick={() => onChange({ side: s.value })}>
                    {s.label}
                  </button>
                ))}
              </div>
            </>
          ) : null}
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            {weighted ? (
              <>
                <button type="button" className="btn btn-quiet btn-sm num" onClick={() => onChange({ load: Math.max(0, Number(((view.load ?? 0) - nudge).toFixed(2))) })} aria-label={`${fmtTrim(nudge, 1)} ${unit} less`}>
                  −{fmtTrim(nudge, 1)} {unit}
                </button>
                <button type="button" className="btn btn-quiet btn-sm num" onClick={() => onChange({ load: Number(((view.load ?? 0) + nudge).toFixed(2)) })} aria-label={`${fmtTrim(nudge, 1)} ${unit} more`}>
                  +{fmtTrim(nudge, 1)} {unit}
                </button>
              </>
            ) : null}
            <button type="button" className="btn btn-quiet btn-sm ml-auto" onClick={onRemove}>
              <X size={14} aria-hidden /> Remove row
            </button>
          </div>
        </div>
      ) : null}
    </li>
  );
}
