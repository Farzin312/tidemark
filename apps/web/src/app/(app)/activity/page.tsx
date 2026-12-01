'use client';

import type { ActivityItemDto } from '@cadence/contracts';
import { Loader2 } from 'lucide-react';
import { useId, useMemo, useState, type KeyboardEvent } from 'react';
import { api } from '../../../lib/client/api';
import { fmtDate, localDate } from '../../../lib/client/format';
import { useApi, useNow } from '../../../lib/client/hooks';
import { InboxRow, ReceiptRow } from '../../../components/activity/Receipts';
import { useToast } from '../../../components/ui/Toast';
import { cx, EmptyState, LoadError, PageHeader, SectionHead, Segmented, SkeletonRows } from '../../../components/ui/kit';

type Channel = 'all' | 'manual' | 'agent' | 'mcp' | 'system';
type InboxFilter = 'open' | 'all';
type ActivityTab = 'receipts' | 'inbox';

const ACTIVITY_TABS: readonly { id: ActivityTab; label: string }[] = [
  { id: 'receipts', label: 'Receipts' },
  { id: 'inbox', label: 'Inbox' },
];

const CHANNELS: { value: Channel; label: string; tip: string }[] = [
  { value: 'all', label: 'All', tip: 'Every channel' },
  { value: 'manual', label: 'Manual', tip: 'Logged directly in the app' },
  { value: 'agent', label: 'AI Coach', tip: 'Written by Coach' },
  { value: 'mcp', label: 'MCP', tip: 'Written by a connected app' },
  { value: 'system', label: 'System', tip: 'Scheduled or automatic' },
];
const TONE: Record<Exclude<Channel, 'all'>, string> = { manual: 'var(--ink-2)', agent: 'var(--accent)', mcp: 'var(--gold)', system: 'var(--line-strong)' };
const PAGE = 60;
const CLOSED = new Set(['acted', 'dismissed', 'expired']);

export default function ActivityPage() {
  const toast = useToast();
  const tabBaseId = useId();
  const now = useNow(30_000);
  const [tab, setTab] = useState<ActivityTab>('receipts');
  const [channel, setChannel] = useState<Channel>('all');
  const [inboxFilter, setInboxFilter] = useState<InboxFilter>('open');
  const receipts = useApi(`activity:${channel}`, (signal) => api.activity.list({ limit: PAGE, ...(channel !== 'all' ? { channel } : {}) }, signal));
  const inbox = useApi('inbox', (signal) => api.inbox.list(signal));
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

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const count = ACTIVITY_TABS.length;
    let next: number | null = null;
    if (event.key === 'ArrowRight') next = (index + 1) % count;
    else if (event.key === 'ArrowLeft') next = (index - 1 + count) % count;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = count - 1;
    if (next === null) return;
    event.preventDefault();
    const target = ACTIVITY_TABS[next];
    if (!target) return;
    setTab(target.id);
    document.getElementById(`${tabBaseId}-tab-${target.id}`)?.focus();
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
        lede="Audit log of every change, with quick Undo."
      />

      <div className="no-scrollbar -mx-1 overflow-x-auto border-b border-line px-1">
        <div role="tablist" aria-label="Activity views" className="flex min-w-max items-center gap-6">
          {ACTIVITY_TABS.map((t, i) => {
            const active = tab === t.id;
            const badge = t.id === 'inbox' && openCount > 0 ? openCount : null;
            return (
              <button
                key={t.id}
                id={`${tabBaseId}-tab-${t.id}`}
                type="button"
                role="tab"
                aria-selected={active}
                aria-controls={`${tabBaseId}-panel-${t.id}`}
                tabIndex={active ? 0 : -1}
                onClick={() => setTab(t.id)}
                onKeyDown={(e) => onTabKeyDown(e, i)}
                className={cx(
                  'relative -mb-px inline-flex shrink-0 items-center gap-2 border-b-2 pb-3 pt-1 text-[13.5px] font-semibold tracking-[-0.01em] transition-colors',
                  active ? 'border-accent text-ink' : 'border-transparent text-ink-3 hover:text-ink-2',
                )}
              >
                <span>{t.label}</span>
                {badge !== null ? (
                  <span className={cx('num rounded-full px-1.5 py-0.5 text-[11px] leading-none', active ? 'bg-accent-soft text-accent-ink' : 'bg-surface text-ink-3')}>
                    {badge}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>

      {tab === 'receipts' ? (
        <section id={`${tabBaseId}-panel-receipts`} role="tabpanel" aria-labelledby={`${tabBaseId}-tab-receipts`} className="animate-enter min-w-0 pt-6">
          <SectionHead
            title="Receipts"
            aside={
              <div className="hidden md:block">
                <Segmented label="Filter by channel" size="sm" value={channel} onChange={setChannel} options={CHANNELS.map((c) => ({ value: c.value, label: c.label, tip: c.tip }))} />
              </div>
            }
          />
          <div className="no-scrollbar -mx-1 mb-4 overflow-x-auto px-1 md:hidden">
            <Segmented
              label="Filter by channel"
              size="sm"
              className="!flex-nowrap [&_.seg-opt]:!min-h-[36px]"
              value={channel}
              onChange={setChannel}
              options={CHANNELS.map((c) => ({ value: c.value, label: c.label, tip: c.tip }))}
            />
          </div>

          {items.length > 0 && channel === 'all' ? (
            <div className="mb-5">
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
                <span className="num ml-auto">{items.length} loaded</span>
              </p>
            </div>
          ) : null}

          {receipts.initial ? (
            <SkeletonRows rows={8} />
          ) : receipts.data === null ? (
            <LoadError error={receipts.error} what="your receipts" onRetry={receipts.reload} />
          ) : items.length === 0 ? (
            <EmptyState title={channel === 'all' ? 'No receipts yet' : `Nothing via ${CHANNELS.find((c) => c.value === channel)?.label}`}>
              {channel === 'all' ? 'Logged meals, sets, and weigh-ins appear here.' : 'Switch back to All to see every channel.'}
            </EmptyState>
          ) : (
            <div className={receipts.loading ? 'opacity-70 transition-opacity' : 'transition-opacity'}>
              {groups.map(([day, list]) => (
                <div key={day} className="mb-6">
                  <h3 className="sticky top-[56px] z-[1] -mx-1 flex items-baseline justify-between bg-bg/92 px-1 py-1.5 backdrop-blur">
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
                <p className="py-3 text-center text-[12px] text-ink-3">End of record.</p>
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
      ) : null}

      {tab === 'inbox' ? (
        <section id={`${tabBaseId}-panel-inbox`} role="tabpanel" aria-labelledby={`${tabBaseId}-tab-inbox`} className="animate-enter min-w-0 pt-6">
          <SectionHead
            title="Inbox"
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
              Proposals and digests appear here.
            </EmptyState>
          ) : (
            <ul>
              {inboxItems.map((item) => (
                <InboxRow key={item.id} item={item} />
              ))}
            </ul>
          )}
        </section>
      ) : null}
    </div>
  );
}
