'use client';

import type { ActivityItemDto } from '@cadence/contracts';
import { Loader2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { api } from '../../../lib/client/api';
import { fmtDate, localDate } from '../../../lib/client/format';
import { useApi, useNow } from '../../../lib/client/hooks';
import { InboxRow, ReceiptRow } from '../../../components/activity/Receipts';
import { useToast } from '../../../components/ui/Toast';
import { EmptyState, LoadError, PageHeader, SectionHead, Segmented, SkeletonRows } from '../../../components/ui/kit';

type Channel = 'all' | 'manual' | 'agent' | 'mcp' | 'system';
type InboxFilter = 'open' | 'all';

const CHANNELS: { value: Channel; label: string; tip: string }[] = [
  { value: 'all', label: 'All', tip: 'Every write, whoever made it' },
  { value: 'manual', label: 'Manual', tip: 'Typed or tapped by you in the app' },
  { value: 'agent', label: 'AI Coach', tip: 'Written by the Coach on your instruction' },
  { value: 'mcp', label: 'MCP', tip: 'Written by a connected app through MCP' },
  { value: 'system', label: 'System', tip: 'Scheduled or automatic changes' },
];
const TONE: Record<Exclude<Channel, 'all'>, string> = { manual: 'var(--ink-2)', agent: 'var(--accent)', mcp: 'var(--gold)', system: 'var(--line-strong)' };
const PAGE = 60;
const CLOSED = new Set(['acted', 'dismissed', 'expired']);

export default function ActivityPage() {
  const toast = useToast();
  const now = useNow(30_000);
  const [channel, setChannel] = useState<Channel>('all');
  const [inboxFilter, setInboxFilter] = useState<InboxFilter>('open');
  const receipts = useApi(`activity:${channel}`, (signal) => api.activity.list({ limit: PAGE, ...(channel !== 'all' ? { channel } : {}) }, signal));
  const inbox = useApi('inbox', (signal) => api.inbox.list(signal));
  // Older pages are appended per channel; a refetch of the first page (after any write) keeps them.
  const [older, setOlder] = useState<{ channel: Channel; items: ActivityItemDto[]; done: boolean } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  const items = useMemo(() => {
    const first = receipts.data ?? [];
    const seen = new Set(first.map((i) => i.id));
    return [...first, ...(older?.channel === channel ? older.items.filter((i) => !seen.has(i.id)) : [])];
  }, [receipts.data, older, channel]);

  const groups = useMemo(() => {
    const by = new Map<string, ActivityItemDto[]>();
    for (const item of items) {
      const day = localDate(new Date(item.occurred_at));
      by.set(day, [...(by.get(day) ?? []), item]);
    }
    return [...by.entries()];
  }, [items]);

  const mix = useMemo(() => {
    const counts: Record<Exclude<Channel, 'all'>, number> = { manual: 0, agent: 0, mcp: 0, system: 0 };
    for (const item of items) counts[item.source_channel] += 1;
    return counts;
  }, [items]);

  const exhausted = older?.channel === channel ? older.done : (receipts.data?.length ?? 0) < PAGE;
  const loadMore = async () => {
    const last = items[items.length - 1];
    if (!last) return;
    setLoadingMore(true);
    try {
      const next = await api.activity.list({ limit: PAGE, before: last.occurred_at, ...(channel !== 'all' ? { channel } : {}) });
      setOlder((prev) => ({ channel, items: [...(prev?.channel === channel ? prev.items : []), ...next], done: next.length < PAGE }));
    } catch (error) {
      toast.fail("Couldn't load older receipts", error);
    } finally {
      setLoadingMore(false);
    }
  };

  const today = localDate();
  const inboxItems = (inbox.data ?? []).filter((i) => inboxFilter === 'all' || !CLOSED.has(i.status));
  const openCount = (inbox.data ?? []).filter((i) => !CLOSED.has(i.status)).length;

  return (
    <div>
      <PageHeader
        eyebrow="Activity"
        title={
          <>
            Every change, <span className="display-italic">on the record</span>.
          </>
        }
        lede="Who wrote what, through which door, and when — with one-tap undo while the window is open. Nothing the Coach or a connected app does is hidden from this list."
      />

      <div className="grid gap-10 lg:grid-cols-12">
        <section aria-label="Receipts" className="lg:col-span-7 xl:col-span-8">
          <SectionHead
            index="01"
            title="Receipts"
            sub="Tap a receipt for the full audit detail."
            aside={<Segmented label="Filter by channel" size="sm" value={channel} onChange={setChannel} options={CHANNELS.map((c) => ({ value: c.value, label: c.label, tip: c.tip }))} />}
          />

          {items.length > 0 && channel === 'all' ? (
            <div className="mb-4">
              <div className="flex h-2 w-full overflow-hidden rounded-full" role="img" aria-label={`Of the ${items.length} receipts loaded: ${mix.manual} manual, ${mix.agent} AI Coach, ${mix.mcp} MCP, ${mix.system} system`}>
                {(Object.keys(mix) as Exclude<Channel, 'all'>[]).map((k) => (mix[k] > 0 ? <span key={k} style={{ width: `${(mix[k] / items.length) * 100}%`, background: TONE[k] }} className="h-full border-r-2 border-bg last:border-r-0" /> : null))}
              </div>
              <p className="mt-1.5 flex flex-wrap gap-x-4 gap-y-0.5 text-[11.5px] text-ink-3">
                {CHANNELS.filter((c) => c.value !== 'all').map((c) => (
                  <span key={c.value} className="flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full" style={{ background: TONE[c.value as Exclude<Channel, 'all'>] }} />
                    {c.label} <span className="num text-ink-2">{mix[c.value as Exclude<Channel, 'all'>]}</span>
                  </span>
                ))}
                <span className="ml-auto">of the {items.length} loaded</span>
              </p>
            </div>
          ) : null}

          {receipts.initial ? (
            <SkeletonRows rows={8} />
          ) : receipts.data === null ? (
            <LoadError error={receipts.error} what="your receipts" onRetry={receipts.reload} />
          ) : items.length === 0 ? (
            <EmptyState title={channel === 'all' ? 'No receipts yet' : `Nothing written via ${CHANNELS.find((c) => c.value === channel)?.label}`}>
              {channel === 'all' ? 'Log anything — a meal, a set, a weigh-in — and its receipt lands here.' : 'Switch back to All to see every channel.'}
            </EmptyState>
          ) : (
            <div className={receipts.loading ? 'opacity-70 transition-opacity' : 'transition-opacity'}>
              {groups.map(([day, list]) => (
                <div key={day} className="mb-6">
                  <h3 className="sticky top-[60px] z-[1] -mx-1 flex items-baseline justify-between bg-bg/90 px-1 py-1.5 backdrop-blur">
                    <span className="text-[13px] font-semibold text-ink">{day === today ? 'Today' : fmtDate(day, { year: day.slice(0, 4) !== today.slice(0, 4) })}</span>
                    <span className="num text-[11px] text-ink-3">{list.length}</span>
                  </h3>
                  <ul>
                    {list.map((item) => (
                      <ReceiptRow key={item.id} item={item} now={now} />
                    ))}
                  </ul>
                </div>
              ))}
              {exhausted ? (
                <p className="py-3 text-center text-[12px] text-ink-3">That&apos;s the whole record{channel !== 'all' ? ' for this channel' : ''}.</p>
              ) : (
                <div className="flex justify-center py-2">
                  <button type="button" className="btn tactile" disabled={loadingMore} onClick={() => void loadMore()}>
                    {loadingMore ? <Loader2 size={14} className="animate-spin" /> : null} Load older
                  </button>
                </div>
              )}
            </div>
          )}
        </section>

        <section aria-label="Inbox" className="lg:col-span-5 xl:col-span-4">
          <SectionHead
            index="02"
            title="Inbox"
            sub="Each item says why it is here."
            aside={
              <Segmented
                label="Inbox filter"
                size="sm"
                value={inboxFilter}
                onChange={setInboxFilter}
                options={[
                  { value: 'open', label: `Open${openCount > 0 ? ` · ${openCount}` : ''}` },
                  { value: 'all', label: 'All' },
                ]}
              />
            }
          />
          {inbox.initial ? (
            <SkeletonRows rows={4} />
          ) : inbox.data === null ? (
            <LoadError error={inbox.error} what="your inbox" onRetry={inbox.reload} compact />
          ) : inboxItems.length === 0 ? (
            <EmptyState title={inboxFilter === 'open' ? 'Nothing needs you' : 'Inbox is empty'}>
              {inboxFilter === 'open' ? 'Proposals, questions and digests appear here when there is one — never as a nag.' : 'Nothing has been sent to this inbox yet.'}
            </EmptyState>
          ) : (
            <ul>
              {inboxItems.map((item) => (
                <InboxRow key={item.id} item={item} />
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
