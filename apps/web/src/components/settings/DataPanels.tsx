'use client';

import { Download, Loader2, RefreshCw, Trash2, WifiOff } from 'lucide-react';
import { useState } from 'react';
import { api, notifyDataChanged, type ExportKind } from '../../lib/client/api';
import { addDays, fmtRelative, localDate } from '../../lib/client/format';
import { useOnline, useOutbox } from '../../lib/client/hooks';
import { outbox, OUTBOX_DB } from '../../lib/client/outbox';
import { useToast } from '../ui/Toast';
import { cx, Field } from '../ui/kit';

// ─────────────────────────────────────────────────────────────── export

const KINDS: { kind: ExportKind; label: string; note: string }[] = [
  { kind: 'meals', label: 'Meals', note: 'Every item with grams and nutrients; unknowns stay blank' },
  { kind: 'workouts', label: 'Workouts', note: 'One row per set: load, reps, RIR, e1RM' },
  { kind: 'body', label: 'Body', note: 'Weigh-ins and measurements, canonical units' },
  { kind: 'cardio', label: 'Cardio', note: 'Activities with distance, time, heart rate' },
];

/** Plain download links — the browser fetches them with your session cookie; nothing is assembled on this device. */
export function ExportPanel() {
  const today = localDate();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const range = { ...(from ? { from } : {}), ...(to ? { to } : {}) };
  const bad = from !== '' && to !== '' && from > to;

  return (
    <div className="panel px-5 py-5">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="From · optional">
          <input className="input input-sm num !w-[160px]" type="date" max={to || today} value={from} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <Field label="To · optional">
          <input className="input input-sm num !w-[160px]" type="date" min={from || undefined} max={today} value={to} onChange={(e) => setTo(e.target.value)} />
        </Field>
        <div className="flex flex-wrap gap-1.5 pb-0.5">
          {[
            ['Last 30 days', 29],
            ['Last 90 days', 89],
            ['This year', -1],
          ].map(([label, days]) => (
            <button
              key={label}
              type="button"
              className="pill !min-h-[28px] !text-[11.5px]"
              onClick={() => {
                setFrom(days === -1 ? `${today.slice(0, 4)}-01-01` : addDays(today, -Number(days)));
                setTo(today);
              }}
            >
              {label}
            </button>
          ))}
          {from || to ? (
            <button
              type="button"
              className="pill !min-h-[28px] !text-[11.5px]"
              onClick={() => {
                setFrom('');
                setTo('');
              }}
            >
              Everything
            </button>
          ) : null}
        </div>
      </div>
      {bad ? <p className="mt-2 text-[12px] text-err">“From” is after “To”.</p> : null}

      <ul className="mt-4 grid gap-3 sm:grid-cols-2">
        {KINDS.map((k) => (
          <li key={k.kind} className="flex items-center justify-between gap-3 rounded-xl border border-line px-4 py-3">
            <span className="min-w-0">
              <span className="block text-[14px] font-semibold text-ink">{k.label} · CSV</span>
              <span className="block text-[11.5px] leading-snug text-ink-3">{k.note}</span>
            </span>
            <a className={cx('btn btn-sm tactile shrink-0', bad && 'pointer-events-none opacity-50')} href={api.exportUrl.csv(k.kind, range)} download aria-disabled={bad}>
              <Download size={13} /> CSV
            </a>
          </li>
        ))}
      </ul>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-surface px-4 py-3.5">
        <span className="min-w-0">
          <span className="block text-[14px] font-semibold text-ink">Everything · JSON</span>
          <span className="block max-w-[58ch] text-[12px] leading-snug text-ink-2">One file: meals with their nutrient snapshots, workouts, body measurements, cardio, goals, recipes, custom foods, profile and preferences. Model keys and passwords are not part of it.</span>
        </span>
        <a className={cx('btn btn-ink tactile shrink-0', bad && 'pointer-events-none opacity-50')} href={api.exportUrl.json(range)} download aria-disabled={bad}>
          <Download size={14} /> Download JSON
        </a>
      </div>
      <p className="mt-3 text-[11.5px] leading-snug text-ink-3">It&apos;s your data on your server. Unknown values are exported as blanks, never as zeros. Open Food Facts items are kept in their own section of the JSON with their licence notice.</p>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── offline outbox

/** What is waiting on this device to be sent, with manual sync, per-entry removal and a raw download. */
export function OutboxInspector() {
  const toast = useToast();
  const state = useOutbox();
  const online = useOnline();
  const [busy, setBusy] = useState(false);
  const failed = state.entries.filter((e) => e.status === 'failed').length;

  const sync = async () => {
    setBusy(true);
    try {
      const res = await outbox.replay();
      if (res.sent > 0) notifyDataChanged();
      toast.push({
        title: res.sent > 0 ? `${res.sent} queued change${res.sent === 1 ? '' : 's'} sent` : res.remaining > 0 ? 'Nothing could be sent yet' : 'Already in sync',
        detail: [res.failed > 0 ? `${res.failed} rejected by the server` : null, res.remaining > 0 ? `${res.remaining} still waiting` : null].filter(Boolean).join(' · ') || undefined,
        tone: res.failed > 0 ? 'attn' : 'ok',
      });
    } catch (error) {
      toast.fail('Sync did not finish', error);
    } finally {
      setBusy(false);
    }
  };

  const download = () => {
    const url = URL.createObjectURL(outbox.exportBlob());
    const a = document.createElement('a');
    a.href = url;
    a.download = `tidemark-outbox-${localDate()}.json`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 2000);
  };

  return (
    <div className="panel px-5 py-5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className={cx('chip', online ? 'chip-ok' : 'chip-attn')}>
          {online ? null : <WifiOff size={11} aria-hidden />} {online ? 'Online' : 'Offline'}
        </span>
        <p className="text-[13px] text-ink-2">
          <span className="num text-[18px] font-semibold text-ink">{state.entries.length}</span> waiting
          {failed > 0 ? (
            <span className="text-err">
              {' '}
              · <span className="num">{failed}</span> rejected
            </span>
          ) : null}
          <span className="text-ink-3"> · {state.last_synced_at ? `last synced ${fmtRelative(new Date(state.last_synced_at).toISOString())}` : 'not synced in this session'}</span>
        </p>
        <span className="ml-auto flex flex-wrap gap-1.5">
          <button type="button" className="btn btn-sm tactile" disabled={busy || state.syncing || state.entries.length === 0 || !online} onClick={() => void sync()}>
            {busy || state.syncing ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />} Sync now
          </button>
          <button type="button" className="btn btn-quiet btn-sm" disabled={state.entries.length === 0} onClick={download}>
            <Download size={13} /> Download
          </button>
        </span>
      </div>

      {!state.supported ? (
        <p className="mt-3 text-[12.5px] leading-snug text-attn">This browser has no IndexedDB, so nothing can be queued offline here. Writes need a connection.</p>
      ) : state.entries.length === 0 ? (
        <p className="mt-3 text-[12.5px] leading-snug text-ink-3">Nothing is queued. When you log a meal, sets, a measurement or water without a connection, it is kept here and sent — once, in order — when you&apos;re back online.</p>
      ) : (
        <ul className="mt-3 divide-y divide-line border-y border-line">
          {state.entries.map((e) => (
            <li key={e.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5">
              <span className={cx('chip', e.status === 'failed' ? 'chip-err' : 'chip-dashed')}>{e.status === 'failed' ? 'rejected' : 'queued'}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13.5px] font-semibold text-ink">{e.label}</span>
                <span className="num block truncate text-[11px] text-ink-3">
                  {e.method} {e.path} · {fmtRelative(new Date(e.created_at).toISOString())}
                  {e.attempts > 0 ? ` · ${e.attempts} attempt${e.attempts === 1 ? '' : 's'}` : ''}
                </span>
                {e.last_error ? <span className="block text-[11.5px] leading-snug text-err">{e.last_error}</span> : null}
              </span>
              <button
                type="button"
                className="btn btn-quiet btn-icon btn-sm"
                aria-label={`Discard queued change: ${e.label}`}
                title="Discard — this change will never be sent"
                onClick={() => void outbox.remove(e.id).then(() => toast.push({ title: 'Queued change discarded', detail: e.label, tone: 'attn' }))}
              >
                <Trash2 size={13} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="num mt-3 text-[11px] text-ink-3">
        IndexedDB · {OUTBOX_DB} · each change carries an idempotency key, so a retry can never double-log
      </p>
    </div>
  );
}
