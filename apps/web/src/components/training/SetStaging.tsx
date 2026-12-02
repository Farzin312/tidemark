'use client';

import { Check, Dumbbell, Loader2, Play, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { LoadMode } from '@cadence/contracts';
import { api, errorMessage, isQueued, notifyDataChanged, type ExerciseSearchResult, type SetInput } from '../../lib/client/api';
import { fmtTrim, toNumber, uuid } from '../../lib/client/format';
import { useApi } from '../../lib/client/hooks';
import { e1rm, LOAD_MODE_LABEL, toKg, type RoutineLine } from '../../lib/client/training-math';
import { kgToDisplay, useUnits } from '../../lib/client/units';
import { Num } from '../ui/Num';
import { cx, InlineError, QueuedChip } from '../ui/kit';
import { acknowledgeSets } from './setFeedback';

interface Row {
  id: string;
  exercise: string;
  sets: number;
  reps: number;
  load_mode: LoadMode | null;
  load: number;
  unit: 'kg' | 'lb';
  problem: string | null;
  checked: boolean;
  candidates: ExerciseSearchResult[] | null;
  exercise_id: string | null;
  matching: boolean;
}

const MODES: LoadMode[] = ['external', 'bodyweight_only', 'weighted_bodyweight', 'assisted_bodyweight'];

/**
 * Staging list for pasted routines (`Bench 4x8 @ 85kg`, `Pull-ups 3x8 BW+10kg`).
 * Every line expands to N sets and is committed in one call to `POST /api/v1/workouts/[id]/sets`.
 */
export function SetStaging({
  initialLines,
  sessionId,
  onCommitted,
}: {
  initialLines: RoutineLine[];
  /** Pass the active session when the caller already knows it; otherwise it is looked up. */
  sessionId?: string | null;
  onCommitted?: (count: number) => void;
}) {
  const loadUnit = useUnits().load_unit;
  const overview = useApi(sessionId === undefined ? 'training-overview' : null, (signal) => api.training.overview(signal));
  const [startedId, setStartedId] = useState<string | null>(null);
  const activeId = startedId ?? sessionId ?? overview.data?.active_session?.id ?? null;

  const [rows, setRows] = useState<Row[]>(() =>
    initialLines.map((l) => ({
      id: uuid(),
      exercise: l.exercise,
      sets: l.sets || 1,
      reps: l.reps || 1,
      load_mode: l.load_mode,
      load: l.load,
      unit: l.unit,
      problem: l.ok ? null : l.problem,
      checked: true,
      candidates: null,
      exercise_id: null,
      matching: false,
    })),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState<{ count: number; queued: boolean; prs: number } | null>(null);
  const started = useRef(new Set<string>());

  const patch = useCallback((id: string, change: Partial<Row>) => setRows((list) => list.map((r) => (r.id === id ? { ...r, ...change } : r))), []);

  const match = useCallback(
    async (row: Pick<Row, 'id' | 'exercise'>) => {
      patch(row.id, { matching: true });
      try {
        const results = await api.exercises.search(row.exercise);
        patch(row.id, { matching: false, candidates: results, exercise_id: results[0]?.exercise_id ?? null });
      } catch {
        patch(row.id, { matching: false, candidates: [], exercise_id: null });
      }
    },
    [patch],
  );

  useEffect(() => {
    for (const r of rows) {
      if (r.candidates !== null || started.current.has(r.id)) continue;
      started.current.add(r.id);
      void match(r);
    }
  }, [rows, match]);

  const ready = rows.filter((r) => r.checked && r.exercise_id && r.load_mode && r.reps > 0 && r.sets > 0 && (r.load_mode === 'bodyweight_only' || r.load > 0));
  const totalSets = ready.reduce((n, r) => n + r.sets, 0);

  const startSession = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.workouts.start({ ad_hoc_title: 'Pasted routine' });
      setStartedId(res.session.id);
      notifyDataChanged();
    } catch (cause) {
      setError(cause);
    } finally {
      setBusy(false);
    }
  };

  const commit = async () => {
    if (!activeId || totalSets === 0) return;
    const sets: SetInput[] = ready.flatMap((r) =>
      Array.from({ length: r.sets }, () => ({
        client_set_id: uuid(),
        exercise_id: r.exercise_id as string,
        set_type: 'working' as const,
        load_mode: r.load_mode as LoadMode,
        ...(r.load_mode === 'bodyweight_only' ? {} : { load: { value: r.load, unit: r.unit } }),
        reps: r.reps,
      })),
    );
    setBusy(true);
    setError(null);
    try {
      const res = await api.workouts.addSets(activeId, sets);
      const queued = isQueued(res);
      const prs = queued ? 0 : (res.sets ?? []).filter((s) => s.pr_flags.length > 0).length;
      acknowledgeSets(prs);
      setDone({ count: sets.length, queued, prs });
      if (!queued) notifyDataChanged();
      onCommitted?.(sets.length);
    } catch (cause) {
      setError(cause);
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <div className="pop flex items-center gap-2.5 rounded-2xl border border-ok/50 bg-surface px-4 py-3.5">
        <span className="grid h-7 w-7 place-items-center rounded-md bg-ok-soft/70 text-ok">
          <Check size={15} strokeWidth={3} />
        </span>
        <p className="flex-1 text-[14px] font-semibold text-ink">
          <span className="num">{done.count}</span> sets {done.queued ? 'saved on this device' : 'logged'}
          {done.prs > 0 ? (
            <span className="chip chip-gold ml-2">
              {done.prs} PR{done.prs === 1 ? '' : 's'}
            </span>
          ) : null}
        </p>
        {done.queued ? <QueuedChip /> : null}
      </div>
    );
  }

  return (
    <div>
      <ul className="divide-y divide-line border-y border-line">
        {rows.map((r) => {
          const est = r.load_mode === 'external' && r.load > 0 ? e1rm(toKg(r.load, r.unit), r.reps) : null;
          return (
            <li key={r.id} className={cx('py-3', !r.checked && 'bg-surface')}>
              <div className="flex items-start gap-2.5">
                <label className="grid size-11 shrink-0 cursor-pointer place-items-center">
                  <input
                    type="checkbox"
                    checked={r.checked}
                    onChange={(e) => patch(r.id, { checked: e.target.checked })}
                    aria-label={`Include ${r.exercise}`}
                    className="size-[18px] accent-[var(--accent)]"
                  />
                </label>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <input
                      className="min-h-11 min-w-0 flex-1 rounded-md bg-transparent text-base font-semibold text-ink sm:text-[14px]"
                      value={r.exercise}
                      aria-label="Exercise"
                      onChange={(e) => patch(r.id, { exercise: e.target.value })}
                      onBlur={() => void match(r)}
                    />
                    <button type="button" className="btn btn-quiet btn-icon btn-sm" aria-label={`Remove ${r.exercise}`} onClick={() => setRows((l) => l.filter((x) => x.id !== r.id))}>
                      <Trash2 size={13} />
                    </button>
                  </div>
                  <div className="mt-1 text-[12px] text-ink-3">
                    {r.matching ? (
                      'Matching exercise…'
                    ) : r.candidates && r.candidates.length > 0 ? (
                      <select className="input input-sm !w-auto max-w-full text-base sm:text-xs" value={r.exercise_id ?? ''} aria-label="Matched exercise" onChange={(e) => patch(r.id, { exercise_id: e.target.value || null })}>
                        {r.candidates.map((c) => (
                          <option key={c.exercise_id} value={c.exercise_id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    ) : r.candidates ? (
                      <span className="text-attn">No exercise matches “{r.exercise}”. Rename it to match your library.</span>
                    ) : null}
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <input className="input input-sm input-num !w-[52px]" inputMode="numeric" aria-label="Sets" defaultValue={r.sets} onChange={(e) => patch(r.id, { sets: Math.max(0, Math.min(20, Math.round(toNumber(e.target.value) ?? 0))) })} />
                    <span className="num text-ink-3">×</span>
                    <input className="input input-sm input-num !w-[52px]" inputMode="numeric" aria-label="Reps" defaultValue={r.reps} onChange={(e) => patch(r.id, { reps: Math.max(0, Math.round(toNumber(e.target.value) ?? 0)) })} />
                    <select
                      className={cx('input input-sm !w-auto', r.load_mode === null && '!border-attn')}
                      value={r.load_mode ?? ''}
                      aria-label="Load type"
                      onChange={(e) => patch(r.id, { load_mode: (e.target.value || null) as LoadMode | null, problem: null })}
                    >
                      <option value="">Load type…</option>
                      {MODES.map((m) => (
                        <option key={m} value={m}>
                          {LOAD_MODE_LABEL[m]}
                        </option>
                      ))}
                    </select>
                    {r.load_mode !== 'bodyweight_only' ? (
                      <>
                        <input className="input input-sm input-num !w-[72px]" inputMode="decimal" aria-label="Load" defaultValue={r.load || ''} placeholder="load" onChange={(e) => patch(r.id, { load: toNumber(e.target.value) ?? 0 })} />
                        <select className="input input-sm !w-auto" value={r.unit} aria-label="Load unit" onChange={(e) => patch(r.id, { unit: e.target.value as 'kg' | 'lb' })}>
                          <option value="kg">kg</option>
                          <option value="lb">lb</option>
                        </select>
                      </>
                    ) : null}
                    {est !== null ? (
                      <span className="text-[12px] text-ink-3">
                        e1RM <Num value={kgToDisplay(est, loadUnit)} decimals={1} unit={loadUnit} estimated why="Epley estimate from load × reps" />
                      </span>
                    ) : null}
                  </div>
                  {r.problem ? <p className="mt-1.5 text-[12px] text-attn">{r.problem}</p> : null}
                </div>
              </div>
            </li>
          );
        })}
      </ul>

      {error ? (
        <div className="mt-3">
          <InlineError error={error} />
        </div>
      ) : null}

      {activeId ? (
        <button type="button" className="btn btn-primary btn-lg mt-3 w-full" disabled={busy || totalSets === 0} onClick={() => void commit()}>
          {busy ? <Loader2 size={16} className="animate-spin" /> : <Dumbbell size={16} />}
          Commit All · <span className="num">{totalSets}</span> set{totalSets === 1 ? '' : 's'}
        </button>
      ) : overview.loading && sessionId === undefined ? (
        <p className="mt-3 text-[12.5px] text-ink-3">Looking for an active session…</p>
      ) : (
        <div className="mt-3 border-l-2 border-line-strong pl-3">
          <p className="text-[13px] text-ink-2">
            {overview.error ? `Couldn't check for an active session (${errorMessage(overview.error)}).` : 'No active workout session.'}
          </p>
          <button type="button" className="btn btn-sm mt-2" disabled={busy} onClick={() => void startSession()}>
            <Play size={13} /> Start a session for these sets
          </button>
        </div>
      )}
      <p className="mt-2 text-[11.5px] text-ink-3">
        {fmtTrim(rows.length)} line{rows.length === 1 ? '' : 's'} staged. Review load types before committing.
      </p>
    </div>
  );
}
