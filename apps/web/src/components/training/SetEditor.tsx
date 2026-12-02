'use client';

import { Check, Loader2, Minus, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { api, notifyDataChanged, type SetUpdateInput } from '../../lib/client/api';
import { fmtTrim, toNumber } from '../../lib/client/format';
import { PLATE_STEP } from '../../lib/client/training-math';
import type { LoadUnit } from '../../lib/client/units';
import { useToast } from '../ui/Toast';
import { InlineError } from '../ui/kit';
import { draftLabel, RPES, SET_TYPES, setToDraft, type SetDto, type LiveDraft } from './live';

/** Only the fields that changed, so unknown set types (AMRAP, cluster…) are never overwritten by an edit to reps. */
function setPatch(from: LiveDraft, to: LiveDraft): SetUpdateInput {
  const out: SetUpdateInput & { duration_s?: number | null } = {};
  if (to.load_mode !== 'bodyweight_only' && (to.load !== from.load || to.unit !== from.unit)) {
    out.weight = to.load;
    out.load_unit = to.unit;
  }
  if (to.duration_s !== from.duration_s) out.duration_s = to.duration_s;
  if (to.reps !== from.reps) out.reps = to.reps;
  if (to.rpe !== from.rpe) out.rpe = to.rpe;
  if (to.set_type !== from.set_type) out.set_type = to.set_type;
  return out;
}

/** Inline editor for one logged set: load and reps steppers, set type, RPE, Save with Undo, and Delete. */
export function SetEditor({
  sessionId,
  set,
  exerciseName,
  unit,
  onClose,
  onDelete,
}: {
  sessionId: string;
  set: SetDto;
  exerciseName: string;
  /** The lifter's load unit; the set is edited in it whatever unit it was logged in. */
  unit: LoadUnit;
  onClose: () => void;
  onDelete: () => Promise<boolean>;
}) {
  const toast = useToast();
  const [initial] = useState(() => setToDraft(set, { load: 0, reps: 1 }, unit));
  const [d, setD] = useState<LiveDraft>(initial);
  const [busy, setBusy] = useState<'save' | 'delete' | null>(null);
  const [error, setError] = useState<unknown>(null);
  const change = setPatch(initial, d);
  const dirty = Object.keys(change).length > 0;
  const weighted = d.load_mode !== 'bodyweight_only';
  const patchD = (next: Partial<LiveDraft>) => {
    setD((x) => ({ ...x, ...next }));
    setError(null);
  };

  const save = async () => {
    if (!dirty || busy) return;
    setBusy('save');
    setError(null);
    try {
      await api.workouts.updateSet(sessionId, set.id, change);
      const revert = setPatch(d, initial);
      notifyDataChanged();
      toast.push({
        title: 'Set updated',
        detail: `${exerciseName} · ${draftLabel(d)}`,
        tone: 'ok',
        undo: async () => {
          await api.workouts.updateSet(sessionId, set.id, revert);
          notifyDataChanged();
        },
      });
      onClose();
    } catch (cause) {
      setError(cause);
    } finally {
      setBusy(null);
    }
  };

  return (
    <form
      className="animate-enter my-2 rounded-lg border-l-[3px] border-accent bg-surface px-3 py-3"
      aria-label={`Edit ${exerciseName} set`}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="flex flex-wrap items-end gap-3">
        {weighted ? (
          <InlineStepper label={`Load (${d.unit})`} value={d.load} step={PLATE_STEP[d.unit]} min={0} onChange={(load) => patchD({ load })} />
        ) : (
          <div>
            <span className="label">Load</span>
            <p className="flex h-11 items-center text-[15px] font-semibold text-ink-2">Bodyweight</p>
          </div>
        )}
        {d.duration_s != null ? <InlineStepper label="Sec" value={d.duration_s} step={1} min={1} integer onChange={(duration_s) => patchD({ duration_s })} /> : null}
        {d.reps != null ? <InlineStepper label="Reps" value={d.reps} step={1} min={1} integer onChange={(reps) => patchD({ reps })} /> : null}
      </div>
      <div className="mt-3">
        <span className="label">Set type</span>
        <div role="radiogroup" aria-label="Set type" className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-0.5">
          {SET_TYPES.map((t) => (
            <button key={t.value} type="button" role="radio" aria-checked={d.set_type === t.value} data-on={d.set_type === t.value} data-tone="quiet" className="pill shrink-0" onClick={() => patchD({ set_type: t.value })}>
              {t.label}
            </button>
          ))}
        </div>
      </div>
      <div className="mt-3">
        <span className="label">RPE · tap again to clear</span>
        <div role="radiogroup" aria-label="Rate of perceived exertion" className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-0.5">
          {RPES.map((r) => (
            <button key={r} type="button" role="radio" aria-checked={d.rpe === r} data-on={d.rpe === r} data-tone="quiet" className="pill num shrink-0" onClick={() => patchD({ rpe: d.rpe === r ? null : r })}>
              {fmtTrim(r, 1)}
            </button>
          ))}
        </div>
      </div>
      {error ? <InlineError error={error} /> : null}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="submit" className="btn btn-primary btn-sm tactile" disabled={!dirty || busy !== null}>
          {busy === 'save' ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} strokeWidth={3} />} Save
        </button>
        <button type="button" className="btn btn-quiet btn-sm" disabled={busy !== null} onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="btn btn-quiet btn-sm ml-auto !text-err"
          disabled={busy !== null}
          onClick={() => {
            setBusy('delete');
            void onDelete().finally(() => setBusy(null));
          }}
        >
          {busy === 'delete' ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />} Delete set
        </button>
      </div>
    </form>
  );
}

function InlineStepper({ label, value, step, min, integer = false, onChange }: { label: string; value: number; step: number; min: number; integer?: boolean; onChange: (value: number) => void }) {
  const [text, setText] = useState<string | null>(null);
  const bump = (delta: number) => onChange(Math.max(min, Number((value + delta).toFixed(2))));
  return (
    <div>
      <span className="label">{label}</span>
      <div className="flex items-center gap-1">
        <button type="button" className="btn btn-icon tactile !h-11 !min-h-[44px] !w-11 shrink-0" aria-label={`${label}: decrease by ${step}`} onClick={() => bump(-step)}>
          <Minus size={15} />
        </button>
        <input
          className="input input-num !h-11 !w-[76px] !text-center text-[16px]"
          inputMode={integer ? 'numeric' : 'decimal'}
          aria-label={label}
          value={text ?? fmtTrim(value, 2)}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => {
            setText(e.target.value);
            const n = toNumber(e.target.value);
            if (n !== null && n >= min) onChange(integer ? Math.round(n) : n);
          }}
          onBlur={() => setText(null)}
        />
        <button type="button" className="btn btn-icon tactile !h-11 !min-h-[44px] !w-11 shrink-0" aria-label={`${label}: increase by ${step}`} onClick={() => bump(step)}>
          <Plus size={15} />
        </button>
      </div>
    </div>
  );
}
