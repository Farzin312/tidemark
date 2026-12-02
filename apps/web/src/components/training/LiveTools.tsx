'use client';

import { Flag, Layers, Loader2, Plus, Search } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { LoadMode, WorkoutSessionDto } from '@cadence/contracts';
import { api, notifyDataChanged, type WorkoutFinishedDto } from '../../lib/client/api';
import { fmtTrim, titleCase, toNumber, uuid } from '../../lib/client/format';
import { useApi, useDebounced } from '../../lib/client/hooks';
import { BODYWEIGHT_EQUIPMENT, CUSTOM_EQUIPMENT, CUSTOM_MUSCLES } from '../../lib/client/programs';
import { BARS, fromKg, LOAD_MODE_LABEL, matrixSets, parseRoutine, PLATE_STEP, topSetWithBackoffs, warmupRamp, type BarKind, type RoutineLine } from '../../lib/client/training-math';
import { formatVolume, type LoadUnit, type Units } from '../../lib/client/units';
import { AiPrefill } from '../coach/QuickLogBar';
import { useToast } from '../ui/Toast';
import { InlineError, LoadError, Segmented } from '../ui/kit';
import { draftLabel, isLoadMode, MODES, toPicked, TYPE_LABEL, type LiveDraft, type Picked } from './live';
import { SetStaging } from './SetStaging';

// ─────────────────────────────────────────────────────────────── add an exercise

/**
 * Search the catalogue, or create a custom exercise, from one place. Results list inline (no floating popover
 * to clip inside a sheet); the create form is always one tap away and never needs the search to fail first.
 */
export function ExercisePicker({ startCreating = false, onPick }: { startCreating?: boolean; onPick: (p: Picked) => void }) {
  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState<string | null>(startCreating ? '' : null);
  const q = useDebounced(query.trim(), 180);
  const results = useApi(creating === null && q.length >= 2 ? `ex:${q}` : null, (signal) => api.exercises.search(q, signal));

  if (creating !== null) return <CreateExercise key={creating} initialName={creating} onCancel={() => setCreating(null)} onCreated={onPick} />;

  return (
    <div>
      <div className="relative">
        <Search size={16} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-3" aria-hidden />
        <input className="input !h-12 !pl-10 text-[16px]" placeholder="Bench, squat, pull-up…" aria-label="Search exercises" autoFocus value={query} onChange={(e) => setQuery(e.target.value)} />
      </div>
      <div className="mt-2" aria-live="polite">
        {q.length < 2 ? <p className="px-1 py-2 text-[13px] text-ink-3">Type two letters to search the catalogue.</p> : null}
        {q.length >= 2 && (results.initial || results.loading) && !results.data ? <p className="px-1 py-2 text-[13px] text-ink-3">Searching…</p> : null}
        {results.error && !results.data ? <LoadError error={results.error} what="exercises" onRetry={results.reload} compact /> : null}
        {q.length >= 2 && results.data && results.data.length === 0 && !results.loading ? <p className="px-1 py-2 text-[13px] text-ink-3">No exercise matches “{q}”.</p> : null}
        {q.length >= 2 && results.data && results.data.length > 0 ? (
          <ul className="divide-y divide-line border-y border-line">
            {results.data.map((r) => (
              <li key={r.exercise_id}>
                <button type="button" className="flex min-h-[48px] w-full items-center justify-between gap-3 px-1 py-2 text-left hover:bg-surface" onClick={() => onPick(toPicked(r))}>
                  <span className="min-w-0">
                    <span className="block truncate text-[14.5px] font-semibold text-ink">{r.name}</span>
                    <span className="block truncate text-[12px] text-ink-3">
                      {[...(r.primary_muscles ?? []), ...(r.equipment ?? [])].map((x) => x.replace(/_/g, ' ')).join(' · ') || LOAD_MODE_LABEL[r.default_load_mode]}
                    </span>
                  </span>
                  <span className="chip shrink-0">{LOAD_MODE_LABEL[r.default_load_mode]}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      <button type="button" className="btn btn-quiet btn-sm mt-2 !px-1.5" onClick={() => setCreating(query.trim())}>
        <Plus size={14} aria-hidden /> {query.trim().length >= 2 ? `Create “${query.trim()}” as a custom exercise` : 'Create custom exercise'}
      </button>
    </div>
  );
}

/** Name, primary muscle, equipment and load mode: created, then picked for logging. */
export function CreateExercise({ initialName, onCreated, onCancel }: { initialName: string; onCreated: (p: Picked) => void; onCancel: () => void }) {
  const toast = useToast();
  const [name, setName] = useState(initialName ? titleCase(initialName) : '');
  const [muscle, setMuscle] = useState('chest');
  const [equipment, setEquipment] = useState('');
  const [mode, setMode] = useState<LoadMode>('external');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const valid = name.trim().length >= 2 && name.trim().length <= 120;

  const create = async () => {
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.exercises.create({ name: name.trim(), primary_muscle: muscle, load_mode: mode, ...(equipment ? { equipment } : {}) });
      const ex = res.exercise;
      const eq = ex.equipment ?? (equipment || null);
      toast.push({ title: `${ex.name} created`, detail: 'Custom exercise · ready to log', tone: 'ok' });
      notifyDataChanged();
      onCreated({ id: ex.id, name: ex.name, mode: isLoadMode(ex.load_mode) ? ex.load_mode : mode, equipment: eq ? [eq] : [], unilateral: false });
    } catch (cause) {
      setError(cause);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="animate-enter"
      aria-label="Create a custom exercise"
      onSubmit={(e) => {
        e.preventDefault();
        void create();
      }}
    >
      <p className="eyebrow">Custom exercise</p>
      <label className="mt-2 block">
        <span className="label">Name</span>
        <input className="input min-h-[44px] text-[16px]" value={name} maxLength={120} placeholder="e.g. Landmine press" autoFocus onChange={(e) => setName(e.target.value)} />
      </label>
      <div className="mt-2.5 grid grid-cols-1 gap-2.5 min-[420px]:grid-cols-2">
        <label className="block">
          <span className="label">Primary muscle</span>
          <select className="input min-h-[44px]" value={muscle} onChange={(e) => setMuscle(e.target.value)}>
            {CUSTOM_MUSCLES.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="label">Equipment</span>
          <select
            className="input min-h-[44px]"
            value={equipment}
            onChange={(e) => {
              const next = e.target.value;
              setEquipment(next);
              if (BODYWEIGHT_EQUIPMENT.includes(next) && mode === 'external') setMode('bodyweight_only');
              else if (next && !BODYWEIGHT_EQUIPMENT.includes(next) && mode === 'bodyweight_only') setMode('external');
            }}
          >
            {CUSTOM_EQUIPMENT.map(([v, l]) => (
              <option key={v || 'none'} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="mt-2.5">
        <span className="label">Load mode</span>
        <div role="radiogroup" aria-label="Load mode" className="flex flex-wrap gap-1.5">
          {MODES.map((m) => (
            <button key={m.value} type="button" role="radio" aria-checked={mode === m.value} data-on={mode === m.value} data-tone="quiet" className="pill" onClick={() => setMode(m.value)} title={LOAD_MODE_LABEL[m.value]}>
              {m.label}
            </button>
          ))}
        </div>
      </div>
      {error ? <InlineError error={error} /> : null}
      <div className="mt-4 flex flex-wrap gap-2">
        <button type="submit" className="btn btn-primary tactile" disabled={!valid || busy}>
          {busy ? <Loader2 size={15} className="animate-spin" /> : <Plus size={15} />} Create &amp; log
        </button>
        <button type="button" className="btn btn-quiet" disabled={busy} onClick={onCancel}>
          Back to search
        </button>
      </div>
    </form>
  );
}

// ─────────────────────────────────────────────────────────────── bulk / paste

type BulkTab = 'matrix' | 'ramp' | 'top' | 'paste';

/** Several sets in one write: identical sets, a warm-up ramp, a top set with back-offs, or a pasted routine. */
export function BulkSets({
  picked,
  seed,
  unit,
  bar,
  sessionId,
  busy,
  onLog,
  onClose,
}: {
  picked: Picked | null;
  /** The load (in `unit`) and reps the active set table is on, to start from. */
  seed: { load: number | null; reps: number | null; duration_s: number | null };
  unit: LoadUnit;
  bar: BarKind;
  sessionId: string;
  busy: boolean;
  onLog: (drafts: LiveDraft[]) => Promise<boolean>;
  onClose: () => void;
}) {
  const mode: LoadMode = picked?.mode ?? 'external';
  const [tab, setTab] = useState<BulkTab>(picked ? 'matrix' : 'paste');
  const [count, setCount] = useState(4);
  const timed = seed.duration_s != null;
  const [quantity, setQuantity] = useState(seed.duration_s ?? seed.reps ?? 8);
  const [draftUnit] = useState(unit);
  const [load, setLoad] = useState(seed.load ?? 0);
  const [topReps, setTopReps] = useState(5);
  const [backoffs, setBackoffs] = useState(2);
  const [backReps, setBackReps] = useState(8);
  const [paste, setPaste] = useState('');
  const [lines, setLines] = useState<{ key: string; lines: RoutineLine[] } | null>(null);
  const step = PLATE_STEP[draftUnit];
  const floor = Number(fromKg(BARS[bar].kg, draftUnit).toFixed(1));
  const parsed = useMemo(() => parseRoutine(paste), [paste]);

  const drafts = useMemo<LiveDraft[]>(() => {
    if (tab === 'matrix') {
      const sets = matrixSets(count, quantity, load, { load_mode: mode, unit: draftUnit, rpe: null });
      return timed ? sets.map((set) => ({ ...set, reps: null, duration_s: quantity })) : sets;
    }
    if (tab === 'ramp') return warmupRamp(load, draftUnit, step, floor);
    if (tab === 'top') return topSetWithBackoffs(load, topReps, backoffs, backReps, draftUnit, step);
    return [];
  }, [tab, count, quantity, timed, load, topReps, backoffs, backReps, mode, draftUnit, step, floor]);

  return (
    <div>
      <div className="-mx-1 overflow-x-auto px-1 pb-1">
        <Segmented
          label="Bulk tool"
          value={tab}
          onChange={setTab}
          size="sm"
          options={[
            { value: 'matrix', label: 'Matrix' },
            { value: 'ramp', label: 'Warm-up ramp' },
            { value: 'top', label: 'Top + back-offs' },
            { value: 'paste', label: 'Paste' },
          ]}
        />
      </div>

      {tab === 'paste' ? (
        <div className="mt-3">
          <textarea
            className="input min-h-[112px] font-mono text-base sm:text-[14px]"
            placeholder={unit === 'lb' ? 'Bench 4x8 @ 185 lb\nPull-ups 3x8 BW+25 lb\nDips 3x12 BW' : 'Bench 4x8 @ 85kg\nPull-ups 3x8 BW+10kg\nDips 3x12 BW'}
            aria-label="Paste a text routine"
            value={paste}
            onChange={(e) => setPaste(e.target.value)}
          />
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button type="button" className="btn btn-primary btn-sm" disabled={parsed.length === 0} onClick={() => setLines({ key: uuid(), lines: parsed })}>
              {parsed.length === 0 ? 'Stage lines' : `Stage ${parsed.length} line${parsed.length === 1 ? '' : 's'}`}
            </button>
            <AiPrefill
              example={unit === 'lb' ? 'Bench 4x8 @ 185 lb, Pull-ups 3x8 BW' : 'Bench 4x8 @ 85kg, Pull-ups 3x8 BW'}
              onPlan={(actions) => {
                const text = actions.flatMap((a) => (a.kind === 'sets' ? [a.text] : [])).join('\n');
                if (!text) return false;
                setPaste(text);
                setLines({ key: uuid(), lines: parseRoutine(text) });
                return true;
              }}
            />
          </div>
          {lines ? (
            <div className="mt-3">
              <SetStaging key={lines.key} initialLines={lines.lines} sessionId={sessionId} onCommitted={() => notifyDataChanged()} />
            </div>
          ) : null}
        </div>
      ) : (
        <div className="mt-3">
          {picked ? (
            <p className="text-[13px] text-ink-2">
              For <span className="font-semibold text-ink">{picked.name}</span>
            </p>
          ) : (
            <p className="text-[13px] text-ink-3">Pick an exercise in the session first, or paste a routine.</p>
          )}
          <div className="mt-2.5 flex flex-wrap items-end gap-3">
            {tab === 'matrix' ? <MiniField label="Sets" value={count} onChange={setCount} min={1} max={20} integer /> : null}
            {tab === 'matrix' ? <MiniField label={timed ? 'Sec' : 'Reps'} value={quantity} onChange={setQuantity} min={1} max={timed ? 86400 : 100} integer /> : null}
            {mode !== 'bodyweight_only' || tab !== 'matrix' ? <MiniField label={tab === 'matrix' ? `Load (${draftUnit})` : `Top load (${draftUnit})`} value={load} onChange={setLoad} min={0} max={2000} /> : null}
            {tab === 'top' ? <MiniField label="Top reps" value={topReps} onChange={setTopReps} min={1} max={30} integer /> : null}
            {tab === 'top' ? <MiniField label="Back-offs" value={backoffs} onChange={setBackoffs} min={0} max={10} integer /> : null}
            {tab === 'top' ? <MiniField label="Back-off reps" value={backReps} onChange={setBackReps} min={1} max={30} integer /> : null}
          </div>
          <p className="mt-2 text-[12px] text-ink-3">
            {tab === 'matrix' ? 'Identical working sets in one write.' : tab === 'ramp' ? `50% × 5, then 70% × 3, then 85% × 1 (never under the ${BARS[bar].label} bar).` : 'A top set, then back-offs at 10% less.'}
          </p>
          <ol className="mt-3 flex flex-wrap gap-1.5">
            {drafts.map((d, i) => (
              <li key={i} className="chip num !h-auto !py-1">
                <span className="font-sans text-[10px] font-bold uppercase tracking-[0.08em] text-ink-3">{TYPE_LABEL[d.set_type]}</span> {draftLabel(d)}
              </li>
            ))}
          </ol>
          <button
            type="button"
            className="btn btn-primary tactile mt-4 w-full"
            disabled={!picked || drafts.length === 0 || busy || (mode !== 'bodyweight_only' && load <= 0)}
            onClick={() => void onLog(drafts).then((ok) => (ok ? onClose() : undefined))}
          >
            {busy ? <Loader2 size={15} className="animate-spin" /> : <Layers size={15} />} Log {drafts.length} set{drafts.length === 1 ? '' : 's'}
          </button>
        </div>
      )}
    </div>
  );
}

export function MiniField({ label, value, onChange, min, max, integer = false }: { label: string; value: number; onChange: (v: number) => void; min: number; max: number; integer?: boolean }) {
  const [text, setText] = useState<string | null>(null);
  return (
    <label className="block">
      <span className="label">{label}</span>
      <input
        className="input input-sm input-num !w-[92px] text-[16px]"
        inputMode={integer ? 'numeric' : 'decimal'}
        value={text ?? fmtTrim(value, 2)}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => {
          setText(e.target.value);
          const n = toNumber(e.target.value);
          if (n !== null && n >= min && n <= max) onChange(integer ? Math.round(n) : n);
        }}
        onBlur={() => setText(null)}
      />
    </label>
  );
}

// ─────────────────────────────────────────────────────────────── finish

export function FinishPanel({ session, units, onDone }: { session: WorkoutSessionDto; units: Units; onDone: (result: WorkoutFinishedDto, action: 'finish' | 'abandon') => void }) {
  const [rpe, setRpe] = useState<number | null>(null);
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState<'finish' | 'abandon' | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => setError(null), [rpe, notes]);

  const run = async (action: 'finish' | 'abandon') => {
    setBusy(action);
    setError(null);
    try {
      const result = await api.workouts.finish(session.id, { action, ...(rpe !== null ? { session_rpe: rpe } : {}), ...(notes.trim() ? { notes: notes.trim() } : {}) });
      onDone(result, action);
    } catch (cause) {
      setError(cause);
    } finally {
      setBusy(null);
    }
  };

  const prs = session.summary.pr_count;
  return (
    <div>
      <p className="rounded-xl border border-line bg-surface px-4 py-3 text-[14px] leading-relaxed text-ink-2">
        <span className="num font-semibold text-ink">{session.summary.set_count}</span> set{session.summary.set_count === 1 ? '' : 's'} · <span className="num font-semibold text-ink">{formatVolume(session.summary.volume_kg, units)}</span> ·{' '}
        <span className="num font-semibold text-ink">{prs}</span> PR{prs === 1 ? '' : 's'}. Finishing advances your cycle.
      </p>
      <div className="mt-4">
        <span className="label">Session RPE · optional</span>
        <div role="radiogroup" aria-label="Session RPE" className="flex flex-wrap gap-1.5">
          {[5, 6, 7, 8, 9, 10].map((r) => (
            <button key={r} type="button" role="radio" aria-checked={rpe === r} data-on={rpe === r} data-tone="quiet" className="pill num" onClick={() => setRpe(rpe === r ? null : r)}>
              {r}
            </button>
          ))}
        </div>
      </div>
      <label className="mt-4 block">
        <span className="label">Notes · optional</span>
        <input className="input min-h-[44px] text-[16px]" value={notes} maxLength={300} onChange={(e) => setNotes(e.target.value)} placeholder="Felt strong, left shoulder tight on dips…" />
      </label>
      {error ? <InlineError error={error} /> : null}
      <div className="mt-5 flex flex-wrap gap-2">
        <button type="button" className="btn btn-primary tactile flex-1" disabled={busy !== null || session.summary.set_count === 0} onClick={() => void run('finish')}>
          {busy === 'finish' ? <Loader2 size={15} className="animate-spin" /> : <Flag size={15} />} Finish workout
        </button>
        <button type="button" className="btn btn-quiet" disabled={busy !== null} onClick={() => void run('abandon')} title="End without advancing the rotation. Logged sets are kept.">
          {busy === 'abandon' ? <Loader2 size={15} className="animate-spin" /> : null} Abandon
        </button>
      </div>
      {session.summary.set_count === 0 ? <p className="mt-2 text-[12px] text-ink-3">Log at least one set to finish, or abandon the session.</p> : null}
    </div>
  );
}
