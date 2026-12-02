'use client';

import { ClipboardPaste, Loader2, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { api, isQueued, notifyDataChanged, runUndo, type UndoAction } from '../../lib/client/api';
import { playSound } from '../../lib/client/sound';
import { useUnits, displayToKg, kgToDisplay, displayToCm, cmToDisplay, type Units, type BodyWeightUnit, type LengthUnit } from '../../lib/client/units';
import { addDays, fmtDate, fmtTrim, localDate, toNumber } from '../../lib/client/format';
import type { QuickAction } from '../../lib/client/quicklog';
import { AiPrefill } from '../coach/QuickLogBar';
import { useToast } from '../ui/Toast';
import { cx, InlineError } from '../ui/kit';

type ColKey = 'weight' | 'waist' | 'fat' | 'rhr';
type InputUnits = Pick<Units, 'body_weight_unit' | 'length_unit'>;

interface Col {
  key: ColKey;
  metric: string;
  label: string;
  unit: (u: InputUnits) => string;
  range: (u: InputUnits) => [number, number];
}

const COLS: Col[] = [
  { key: 'weight', metric: 'body_weight', label: 'Weight', unit: (u) => u.body_weight_unit, range: (u) => [kgToDisplay(20, u.body_weight_unit), kgToDisplay(400, u.body_weight_unit)] },
  { key: 'waist', metric: 'waist', label: 'Waist', unit: (u) => u.length_unit, range: (u) => [cmToDisplay(30, u.length_unit), cmToDisplay(250, u.length_unit)] },
  { key: 'fat', metric: 'body_fat_pct', label: 'Body fat', unit: () => 'pct', range: () => [2, 70] },
  { key: 'rhr', metric: 'resting_heart_rate', label: 'Resting HR', unit: () => 'bpm', range: () => [25, 220] },
];
const UNIT_LABEL: Record<string, string> = { pct: '%' };

interface RowDraft {
  date: string;
  cells: Record<ColKey, string>;
}

const blank = (date: string): RowDraft => ({ date, cells: { weight: '', waist: '', fat: '', rhr: '' } });

function cellState(col: Col, text: string, units: InputUnits): { value: number | null; bad: boolean } {
  if (text.trim() === '') return { value: null, bad: false };
  const n = toNumber(text);
  const [lo, hi] = col.range(units);
  if (n === null || n < lo || n > hi) return { value: null, bad: true };
  return { value: n, bad: false };
}

/**
 * Single reading or multi-day backfill: stacked 2×2 cards on <sm (zero horizontal scroll),
 * compact spreadsheet table on sm+.
 */
export function Backfill({ onSaved }: { onSaved?: () => void }) {
  const preferences = useUnits();
  const toast = useToast();
  const today = localDate();
  const [units, setUnits] = useState<InputUnits>(preferences);
  const [rows, setRows] = useState<RowDraft[]>(() => [blank(localDate())]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');

  const setCell = (index: number, key: ColKey, value: string) => setRows((list) => list.map((r, i) => (i === index ? { ...r, cells: { ...r.cells, [key]: value } } : r)));
  const setDate = (index: number, date: string) => setRows((list) => list.map((r, i) => (i === index ? { ...r, date } : r)));

  const addEarlier = (count: number) =>
    setRows((list) => {
      const have = new Set(list.map((r) => r.date));
      const next = [...list];
      let cursor = list.reduce((min, r) => (r.date && r.date < min ? r.date : min), today);
      let added = 0;
      while (added < count) {
        cursor = addDays(cursor, -1);
        if (!have.has(cursor)) {
          next.push(blank(cursor));
          added += 1;
        }
      }
      return next;
    });

  const entries = rows.flatMap((row) =>
    COLS.flatMap((col) => {
      const s = cellState(col, row.cells[col.key], units);
      return s.value !== null && row.date ? [{ row, col, value: s.value }] : [];
    }),
  );
  const badCount = rows.reduce((n, row) => n + COLS.filter((col) => cellState(col, row.cells[col.key], units).bad).length, 0);
  const futureCount = rows.filter((r) => r.date > today && COLS.some((c) => r.cells[c.key].trim() !== '')).length;
  const dupDates = rows.length !== new Set(rows.map((r) => r.date)).size;

  const save = async () => {
    setBusy(true);
    setError(null);
    const undos: UndoAction[] = [];
    let ok = 0;
    let queued = 0;
    let jumps = 0;
    try {
      for (const e of entries) {
        const res = await api.body.log({ metric: e.col.metric, value: e.value, unit: e.col.unit(units), ...(e.row.date !== today ? { local_date: e.row.date } : {}) });
        if (isQueued(res)) queued += 1;
        else {
          ok += 1;
          undos.push(res.undo ?? null);
          if (res.plausibility === 'unusual_jump') jumps += 1;
        }
      }
      playSound('log');
      notifyDataChanged();
      const days = new Set(entries.map((e) => e.row.date)).size;
      toast.push({
        title: `${ok + queued} measurement${ok + queued === 1 ? '' : 's'} ${queued > 0 && ok === 0 ? 'queued' : 'logged'}`,
        detail: [`${days} day${days === 1 ? '' : 's'}`, queued > 0 ? `${queued} queued` : null, jumps > 0 ? `${jumps} unusual jump` : null].filter(Boolean).join(' · '),
        tone: jumps > 0 ? 'attn' : 'ok',
        undo: undos.some(Boolean)
          ? async () => {
              for (const u of [...undos].reverse()) await runUndo(u);
              notifyDataChanged();
            }
          : null,
      });
      setRows([blank(today)]);
      onSaved?.();
    } catch (cause) {
      setError(cause);
      if (ok > 0) notifyDataChanged();
    } finally {
      setBusy(false);
    }
  };

  const prefill = (actions: QuickAction[]): boolean => {
    const next = { ...(rows[0] ?? blank(today)).cells };
    let hit = false;
    for (const a of actions) {
      if (a.kind === 'weight') {
        next.weight = fmtTrim(kgToDisplay(displayToKg(a.value, a.unit), units.body_weight_unit), 2);
        hit = true;
      } else if (a.kind === 'measure') {
        const col = COLS.find((c) => c.metric === a.metric);
        if (!col) continue;
        const want = col.unit(units);
        const value = (a.unit === 'cm' || a.unit === 'in') && (want === 'cm' || want === 'in')
          ? cmToDisplay(displayToCm(a.value, a.unit), want)
          : a.value;
        next[col.key] = fmtTrim(value, 1);
        hit = true;
      }
    }
    if (!hit) return false;
    setRows((list) => (list.length === 0 ? [{ date: today, cells: next }] : list.map((r, i) => (i === 0 ? { ...r, cells: next } : r))));
    return true;
  };

  const changeUnits = (next: InputUnits) => {
    setRows((list) => list.map((row) => {
      const cells = { ...row.cells };
      const weight = toNumber(cells.weight);
      const waist = toNumber(cells.waist);
      if (weight !== null && units.body_weight_unit !== next.body_weight_unit) cells.weight = fmtTrim(kgToDisplay(displayToKg(weight, units.body_weight_unit), next.body_weight_unit), 3);
      if (waist !== null && units.length_unit !== next.length_unit) cells.waist = fmtTrim(cmToDisplay(displayToCm(waist, units.length_unit), next.length_unit), 2);
      return { ...row, cells };
    }));
    setUnits(next);
  };

  const applyPaste = () => {
    const parsed: RowDraft[] = [];
    for (const line of pasteText.split(/\n+/)) {
      const parts = line.trim().split(/[\s,;\t]+/).filter(Boolean);
      const date = parts[0];
      if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
      const row = blank(date);
      COLS.forEach((col, i) => {
        const raw = parts[i + 1];
        if (raw && raw !== '-' && raw !== '—') row.cells[col.key] = raw;
      });
      parsed.push(row);
    }
    if (parsed.length === 0) return;
    setRows((list) => {
      const empty = list.every((r) => COLS.every((c) => r.cells[c.key].trim() === ''));
      const byDate = new Map((empty ? [] : list).map((r) => [r.date, r]));
      for (const p of parsed) byDate.set(p.date, p);
      return [...byDate.values()].sort((a, b) => (a.date < b.date ? 1 : -1));
    });
    setPasteText('');
    setPasteOpen(false);
  };

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <AiPrefill example={`Weight ${fmtTrim(kgToDisplay(77.8, units.body_weight_unit === 'st' ? 'lb' : units.body_weight_unit), 1)}${units.body_weight_unit === 'st' ? 'lb' : units.body_weight_unit}, waist ${fmtTrim(cmToDisplay(81.5, units.length_unit), 1)}${units.length_unit}`} onPlan={prefill} />
        <button type="button" className="btn btn-sm tactile" onClick={() => addEarlier(1)}>
          <Plus size={13} /> Earlier day
        </button>
        <button type="button" className="btn btn-sm tactile" onClick={() => addEarlier(7)}>
          <Plus size={13} /> +7 days
        </button>
        <button type="button" className="btn btn-sm tactile" aria-expanded={pasteOpen} onClick={() => setPasteOpen((v) => !v)}>
          <ClipboardPaste size={13} /> Paste
        </button>
        <select className="input input-sm !w-auto" aria-label="Weight unit" value={units.body_weight_unit} onChange={(e) => changeUnits({ ...units, body_weight_unit: e.target.value as BodyWeightUnit })}>
          {['kg', 'lb', 'st'].map((unit) => <option key={unit}>{unit}</option>)}
        </select>
        <select className="input input-sm !w-auto" aria-label="Length unit" value={units.length_unit} onChange={(e) => changeUnits({ ...units, length_unit: e.target.value as LengthUnit })}>
          {['cm', 'in'].map((unit) => <option key={unit}>{unit}</option>)}
        </select>
      </div>

      {pasteOpen ? (
        <div className="animate-enter mt-4 border-l-2 border-accent pl-3.5">
          <label className="block">
            <span className="label">Date, weight ({units.body_weight_unit}), waist ({units.length_unit}), body fat (%), resting HR (bpm). Use “-” to skip.</span>
            <textarea className="input num min-h-[96px] py-2 text-base sm:text-[13px]" placeholder={`${addDays(today, -2)} ${fmtTrim(kgToDisplay(78.4, units.body_weight_unit), 2)} ${fmtTrim(cmToDisplay(82, units.length_unit), 1)} - 57\n${addDays(today, -1)} ${fmtTrim(kgToDisplay(78.1, units.body_weight_unit), 2)} - - 58`} value={pasteText} onChange={(e) => setPasteText(e.target.value)} />
          </label>
          <div className="mt-2.5 flex justify-end gap-2">
            <button type="button" className="btn btn-quiet btn-sm" onClick={() => setPasteOpen(false)}>
              Cancel
            </button>
            <button type="button" className="btn btn-ink btn-sm" disabled={pasteText.trim() === ''} onClick={applyPaste}>
              Fill grid
            </button>
          </div>
        </div>
      ) : null}

      {/* Mobile stacked 2×2 hairline rows (zero nested cards, zero horizontal scroll at 390px) */}
      <div className="mt-4 divide-y divide-line border-t border-line sm:hidden">
        {rows.map((row, i) => (
          <div key={i} className="py-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <input className="input input-sm num flex-1" type="date" max={today} aria-label={`Row ${i + 1} date`} value={row.date} onChange={(e) => setDate(i, e.target.value)} />
                {row.date === today ? <span className="shrink-0 text-[12px] font-semibold text-accent-ink">today</span> : null}
              </div>
              <button type="button" className="btn btn-quiet btn-icon btn-sm shrink-0 text-ink-3 hover:text-err" aria-label={`Remove row ${i + 1}`} disabled={rows.length <= 1} onClick={() => setRows((list) => list.filter((_, j) => j !== i))}>
                <Trash2 size={14} />
              </button>
            </div>
            <div className="mt-3 grid grid-cols-2 gap-3">
              {COLS.map((col) => {
                const s = cellState(col, row.cells[col.key], units);
                const unitLabel = UNIT_LABEL[col.unit(units)] ?? col.unit(units);
                return (
                  <label key={col.key} className="block">
                    <span className="mb-1 block text-[12px] font-semibold text-ink-2">
                      {col.label} <span className="font-normal text-ink-3">({unitLabel})</span>
                    </span>
                    <input
                      className={cx('input input-sm num', s.bad && '!border-err')}
                      inputMode="decimal"
                      placeholder="—"
                      aria-invalid={s.bad}
                      title={s.bad ? `Expected ${fmtTrim(col.range(units)[0], 2)}–${fmtTrim(col.range(units)[1], 2)} ${unitLabel}` : undefined}
                      value={row.cells[col.key]}
                      onChange={(e) => setCell(i, col.key, e.target.value)}
                    />
                  </label>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {/* Desktop open hairline spreadsheet table (frameless inside Sheet) */}
      <div className="mt-4 hidden border-t border-line pt-3 sm:block">
        <table className="w-full border-separate border-spacing-y-2">
          <thead>
            <tr className="text-left text-[11px] font-bold uppercase tracking-[0.09em] text-ink-3">
              <th scope="col" className="pb-1 pl-0.5 font-bold">
                Day
              </th>
              {COLS.map((c) => (
                <th key={c.key} scope="col" className="pb-1 pl-0.5 font-bold">
                  {c.label} <span className="font-medium normal-case tracking-normal text-ink-3">{UNIT_LABEL[c.unit(units)] ?? c.unit(units)}</span>
                </th>
              ))}
              <th scope="col" className="w-9" />
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={i}>
                <td className="pr-2">
                  <div className="flex items-center gap-1.5">
                    <input className="input input-sm num !w-[132px]" type="date" max={today} aria-label={`Row ${i + 1} date`} value={row.date} onChange={(e) => setDate(i, e.target.value)} />
                    {row.date === today ? <span className="shrink-0 text-[11.5px] font-semibold text-accent-ink">today</span> : null}
                  </div>
                </td>
                {COLS.map((col) => {
                  const s = cellState(col, row.cells[col.key], units);
                  return (
                    <td key={col.key} className="pr-2">
                      <input
                        className={cx('input input-sm num', s.bad && '!border-err')}
                        inputMode="decimal"
                        placeholder="—"
                        aria-label={`${col.label} on ${row.date ? fmtDate(row.date) : `row ${i + 1}`}`}
                        aria-invalid={s.bad}
                        title={s.bad ? `Expected ${fmtTrim(col.range(units)[0], 2)}–${fmtTrim(col.range(units)[1], 2)} ${UNIT_LABEL[col.unit(units)] ?? col.unit(units)}` : undefined}
                        value={row.cells[col.key]}
                        onChange={(e) => setCell(i, col.key, e.target.value)}
                      />
                    </td>
                  );
                })}
                <td>
                  <button type="button" className="btn btn-quiet btn-icon btn-sm text-ink-3 hover:text-err" aria-label={`Remove row ${i + 1}`} disabled={rows.length <= 1} onClick={() => setRows((list) => list.filter((_, j) => j !== i))}>
                    <Trash2 size={14} />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {error ? <InlineError error={error} /> : null}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
        <p className="text-[12px] leading-snug text-ink-3">
          {badCount > 0 ? (
            <span className="text-err">
              {badCount} cell{badCount === 1 ? '' : 's'} out of range.{' '}
            </span>
          ) : null}
          {futureCount > 0 ? <span className="text-err">Future date detected. </span> : null}
          {dupDates ? <span className="text-attn">Duplicate date — both will be logged. </span> : null}
          Blank cells are skipped.
        </p>
        <button type="button" className="btn btn-primary tactile" disabled={busy || entries.length === 0 || badCount > 0 || futureCount > 0} onClick={() => void save()}>
          {busy ? <Loader2 size={15} className="animate-spin" /> : null}
          {entries.length === 0 ? 'Nothing to log' : `Log ${entries.length} measurement${entries.length === 1 ? '' : 's'}`}
        </button>
      </div>
    </div>
  );
}
