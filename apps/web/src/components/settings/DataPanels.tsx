'use client';

import { Download, Loader2, RefreshCw, Trash2, WifiOff } from 'lucide-react';
import { useState } from 'react';
import { api, notifyDataChanged, type ExportKind } from '../../lib/client/api';
import { addDays, fmtRelative, localDate } from '../../lib/client/format';
import { useOnline, useOutbox } from '../../lib/client/hooks';
import { outbox, OUTBOX_DB } from '../../lib/client/outbox';
import { IconCardio, IconFuel, IconScale, IconTrain, type CadenceIcon, type IconTone } from '../ui/CadenceIcons';
import { useToast } from '../ui/Toast';
import { cx, Field } from '../ui/kit';

// ─────────────────────────────────────────────────────────────── export

const KINDS: { kind: ExportKind; label: string; note: string; icon: CadenceIcon; tone: IconTone }[] = [
  { kind: 'meals', label: 'Meals', note: 'Items, grams & nutrients', icon: IconFuel, tone: 'accent' },
  { kind: 'workouts', label: 'Workouts', note: 'Sets, loads, RIR & e1RM', icon: IconTrain, tone: 'coral' },
  { kind: 'body', label: 'Body', note: 'Weigh-ins & measurements', icon: IconScale, tone: 'cobalt' },
  { kind: 'cardio', label: 'Cardio', note: 'Distance, duration & HR', icon: IconCardio, tone: 'gold' },
];

export function ExportPanel() {
  const today = localDate();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const range = { ...(from ? { from } : {}), ...(to ? { to } : {}) };
  const bad = from !== '' && to !== '' && from > to;

  return (
    <div className="min-w-0">
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
        <div className="grid min-w-0 grid-cols-1 gap-3 min-[420px]:grid-cols-2 sm:flex sm:items-end">
          <Field label="From · optional" className="min-w-0">
            <input className="input input-sm num w-full sm:!w-[160px]" type="date" max={to || today} value={from} onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <Field label="To · optional" className="min-w-0">
            <input className="input input-sm num w-full sm:!w-[160px]" type="date" min={from || undefined} max={today} value={to} onChange={(e) => setTo(e.target.value)} />
          </Field>
        </div>
        <div className="flex flex-wrap gap-1.5 sm:pb-0.5">
          {[
            ['30d', 29],
            ['90d', 89],
            ['This year', -1],
          ].map(([label, days]) => (
            <button
              key={label}
              type="button"
              className="pill text-[12px]"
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
              className="pill text-[12px]"
              onClick={() => {
                setFrom('');
                setTo('');
              }}
            >
              All
            </button>
          ) : null}
        </div>
      </div>
      {bad ? <p className="mt-2 text-[12px] text-err">“From” is after “To”.</p> : null}

      <ul className="mt-5 grid gap-2 sm:grid-cols-2">
        {KINDS.map((k) => (
          <li key={k.kind} className="flex items-center gap-3 rounded-xl border border-line bg-surface px-3.5 py-3">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-line bg-elevated">
              <k.icon size={18} tone={k.tone} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-[13.5px] font-medium text-ink">{k.label}</span>
              <span className="block text-[12px] text-ink-3">{k.note}</span>
            </span>
            <a
              className={cx('btn btn-sm tactile shrink-0', bad && 'pointer-events-none !border-line !bg-surface !text-ink-3')}
              href={api.exportUrl.csv(k.kind, range)}
              download
              aria-disabled={bad}
              tabIndex={bad ? -1 : undefined}
            >
              <Download size={13} /> CSV
            </a>
          </li>
        ))}
      </ul>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
        <span className="min-w-0">
          <span className="block text-[13.5px] font-medium text-ink">Full backup</span>
          <span className="block max-w-[54ch] text-[12px] leading-snug text-ink-3">Everything as JSON: meals, workouts, body, cardio, goals, recipes. Keys and passwords excluded.</span>
        </span>
        <a
          className={cx('btn btn-ink tactile shrink-0', bad && 'pointer-events-none !border-line !bg-surface !text-ink-3')}
          href={api.exportUrl.json(range)}
          download
          aria-disabled={bad}
          tabIndex={bad ? -1 : undefined}
        >
          <Download size={14} /> Download JSON
        </a>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── offline outbox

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
        title: res.sent > 0 ? `${res.sent} queued change${res.sent === 1 ? '' : 's'} sent` : res.remaining > 0 ? 'Nothing sent yet' : 'In sync',
        detail: [res.failed > 0 ? `${res.failed} rejected` : null, res.remaining > 0 ? `${res.remaining} waiting` : null].filter(Boolean).join(' · ') || undefined,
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
    <div className="min-w-0">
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
          {state.last_synced_at ? <span className="text-ink-3"> · synced {fmtRelative(new Date(state.last_synced_at).toISOString())}</span> : null}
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
        <p className="mt-3 text-[12.5px] text-attn">IndexedDB unavailable — offline queuing disabled.</p>
      ) : state.entries.length === 0 ? (
        <p className="mt-3 text-[12.5px] text-ink-3">Queue empty — offline changes appear here.</p>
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
                title="Discard"
                onClick={() => void outbox.remove(e.id).then(() => toast.push({ title: 'Queued change discarded', detail: e.label, tone: 'attn' }))}
              >
                <Trash2 size={13} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="num mt-3 text-[11px] text-ink-3">IndexedDB · {OUTBOX_DB}</p>
    </div>
  );
}
