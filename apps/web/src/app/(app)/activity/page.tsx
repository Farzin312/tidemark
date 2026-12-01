'use client';

import type { ActivityItemDto, InboxItemDto } from '@cadence/contracts';
import { Loader2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../../../lib/client/api';
import { addDays, fmtDate, localDate } from '../../../lib/client/format';
import { useApi, useMounted, useNow } from '../../../lib/client/hooks';
import { InboxRow, ReceiptRow } from '../../../components/activity/Receipts';
import { DateStepper } from '../../../components/today/DateStepper';
import { useToast } from '../../../components/ui/Toast';
import { EmptyState, LoadError, PageHeader, SectionHead, Segmented, SkeletonRows, ViewTabs } from '../../../components/ui/kit';

type Channel = 'all' | 'manual' | 'agent' | 'mcp' | 'system';
type InboxFilter = 'open' | 'all';
type ActivityTab = 'receipts' | 'inbox';

const CHANNELS: { value: Channel; label: string; tip: string }[] = [
  { value: 'all', label: 'All', tip: 'Every channel' },
  { value: 'manual', label: 'Manual', tip: 'Logged directly in the app' },
  { value: 'agent', label: 'AI Coach', tip: 'Written by Coach' },
  { value: 'mcp', label: 'MCP', tip: 'Written by a connected app' },
  { value: 'system', label: 'System', tip: 'Scheduled or automatic' },
];
const TONE: Record<Exclude<Channel, 'all'>, string> = { manual: 'var(--ink-2)', agent: 'var(--accent)', mcp: 'var(--gold)', system: 'var(--line-strong)' };
const PAGE = 60;
const DAY_LIMIT = 200;
const CLOSED = new Set(['acted', 'dismissed', 'expired']);

/** Does this inbox item answer a deep link `?item=<id>` (its own id, the entity it is about, or the tool call)? */
function matchesTarget(item: InboxItemDto, target: string): boolean {
  if (item.id === target) return true;
  const related = (item as InboxItemDto & { related_entity_id?: unknown }).related_entity_id;
  if (typeof related === 'string' && related === target) return true;
  const action = item.action as { tool_invocation_id?: unknown; entity_id?: unknown } | null;
  return Boolean(action && (action.tool_invocation_id === target || action.entity_id === target));
}

/** Local midnight at the end of `date` (i.e. 00:00 of the next local day) as an ISO instant. */
function endOfLocalDayIso(date: string): string {
  const next = addDays(date, 1);
  const [y, m, d] = next.split('-').map(Number);
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1, 0, 0, 0, 0).toISOString();
}

export default function ActivityPage() {
  const toast = useToast();
  const mounted = useMounted();
  const today = mounted ? localDate() : null;
  const now = useNow(30_000);
  const [tab, setTab] = useState<ActivityTab>('receipts');
  const [channel, setChannel] = useState<Channel>('all');
  const [inboxFilter, setInboxFilter] = useState<InboxFilter>('open');
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [target, setTarget] = useState<string | null>(null);

  // Deep link / reload sync: read `?date=YYYY-MM-DD`, `?tab=inbox` and `?item=<id>` on mount so the route
  // remains statically renderable. An `item` (an approval link from Coach or a connected app) opens the Inbox.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const d = params.get('date');
    if (d && /^\d{4}-\d{2}-\d{2}$/.test(d)) setSelectedDate(d);
    const item = params.get('item');
    if (item && /^[\w-]{1,80}$/.test(item)) {
      setTarget(item);
      setTab('inbox');
    } else if (params.get('tab') === 'inbox') setTab('inbox');
  }, []);

  const updateDate = useCallback((next: string | null) => {
    setSelectedDate(next);
    const url = new URL(window.location.href);
    if (next) url.searchParams.set('date', next);
    else url.searchParams.delete('date');
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
  }, []);

  const receipts = useApi(
    selectedDate ? `activity:${channel}:date:${selectedDate}` : `activity:${channel}`,
    (signal) =>
      api.activity.list(
        {
          limit: selectedDate ? DAY_LIMIT : PAGE,
          ...(selectedDate ? { before: endOfLocalDayIso(selectedDate) } : {}),
          ...(channel !== 'all' ? { channel } : {}),
        },
        signal,
      ),
  );
  const inbox = useApi('inbox', (signal) => api.inbox.list(signal));
  const [older, setOlder] = useState<{ channel: Channel; items: ActivityItemDto[]; done: boolean } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  const items = useMemo(() => {
    const first = receipts.data ?? [];
    if (selectedDate) {
      return first.filter((item) => localDate(new Date(item.occurred_at)) === selectedDate);
    }
    const seen = new Set(first.map((i) => i.id));
    return [...first, ...(older?.channel === channel ? older.items.filter((i) => !seen.has(i.id)) : [])];
  }, [receipts.data, older, channel, selectedDate]);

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

  const exhausted = selectedDate !== null ? true : older?.channel === channel ? older.done : (receipts.data?.length ?? 0) < PAGE;
  const loadMore = async () => {
    const last = items[items.length - 1];
    if (!last || selectedDate !== null) return;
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

  const targetItem = target ? ((inbox.data ?? []).find((i) => matchesTarget(i, target)) ?? null) : null;
  // A deep-linked item that is already resolved still shows: widen the filter once to All.
  const targetClosed = targetItem !== null && CLOSED.has(targetItem.status);
  useEffect(() => {
    if (targetClosed) setInboxFilter('all');
  }, [targetClosed]);
  const targetId = targetItem?.id ?? null;
  useEffect(() => {
    if (!targetId || tab !== 'inbox') return;
    const raf = window.requestAnimationFrame(() => {
      document.querySelector(`[data-inbox-id="${CSS.escape(targetId)}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [targetId, tab, inboxFilter]);

  const inboxItems = (inbox.data ?? []).filter((i) => inboxFilter === 'all' || !CLOSED.has(i.status));
  const openCount = (inbox.data ?? []).filter((i) => !CLOSED.has(i.status)).length;
  const todayStr = today ?? localDate();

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
        actions={
          today ? (
            <div className="flex flex-wrap items-center gap-2">
              <DateStepper date={selectedDate ?? today} today={today} onChange={(d) => updateDate(d)} />
              {selectedDate !== null ? (
                <button type="button" className="btn btn-sm" onClick={() => updateDate(null)}>
                  All dates
                </button>
              ) : (
                <button type="button" className="btn btn-quiet btn-sm" onClick={() => updateDate(today)}>
                  Today only
                </button>
              )}
            </div>
          ) : null
        }
      />

      <ViewTabs
        label="Activity views"
        value={tab}
        onChange={setTab}
        options={[
          { value: 'receipts', label: 'Receipts' },
          { value: 'inbox', label: 'Inbox', badge: openCount > 0 ? openCount : undefined, badgeTone: openCount > 0 ? 'attn' : undefined },
        ]}
      />

      {tab === 'receipts' ? (
        <section role="tabpanel" aria-label="Receipts" className="animate-enter min-w-0 pt-6">
          <SectionHead
            title={selectedDate ? `Receipts · ${selectedDate === todayStr ? 'Today' : fmtDate(selectedDate, { year: selectedDate.slice(0, 4) !== todayStr.slice(0, 4) })}` : 'Receipts'}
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
                <span className="num ml-auto">{items.length} {selectedDate ? 'on day' : 'loaded'}</span>
              </p>
            </div>
          ) : null}

          {receipts.initial ? (
            <SkeletonRows rows={8} />
          ) : receipts.data === null ? (
            <LoadError error={receipts.error} what="your receipts" onRetry={receipts.reload} />
          ) : items.length === 0 ? (
            <EmptyState
              title={
                selectedDate
                  ? `No receipts on ${selectedDate === todayStr ? 'today' : fmtDate(selectedDate, { year: selectedDate.slice(0, 4) !== todayStr.slice(0, 4) })}`
                  : channel === 'all'
                    ? 'No receipts yet'
                    : `Nothing via ${CHANNELS.find((c) => c.value === channel)?.label}`
              }
              action={
                selectedDate ? (
                  <button type="button" className="btn btn-sm" onClick={() => updateDate(null)}>
                    Show all dates
                  </button>
                ) : undefined
              }
            >
              {selectedDate
                ? 'Step to another day or switch back to All dates to browse your full record.'
                : channel === 'all'
                  ? 'Logged meals, sets, and weigh-ins appear here.'
                  : 'Switch back to All to see every channel.'}
            </EmptyState>
          ) : (
            <div className={receipts.loading ? 'opacity-70 transition-opacity' : 'transition-opacity'}>
              {groups.map(([day, list]) => (
                <div key={day} className="mb-6">
                  <h3 className="sticky top-[56px] z-[1] -mx-1 flex items-baseline justify-between bg-bg/92 px-1 py-1.5 backdrop-blur">
                    <span className="text-[13px] font-semibold text-ink">{day === todayStr ? 'Today' : fmtDate(day, { year: day.slice(0, 4) !== todayStr.slice(0, 4) })}</span>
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
                <p className="py-3 text-center text-[12px] text-ink-3">{selectedDate ? 'End of day.' : 'End of record.'}</p>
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
        <section role="tabpanel" aria-label="Inbox" className="animate-enter min-w-0 pt-6">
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
                <InboxRow key={item.id} item={item} highlighted={item.id === targetId} />
              ))}
            </ul>
          )}
        </section>
      ) : null}
    </div>
  );
}
