'use client';

import type { ActivityItemDto, InboxItemDto } from '@cadence/contracts';
import { Loader2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../../../lib/client/api';
import { addDays, fmtDate, localDate } from '../../../lib/client/format';
import { useApi, useMounted, useNow } from '../../../lib/client/hooks';
import { ActivityEmptyArt, CHANNEL_META, InboxRow, matchesScope, ReceiptRow, ReceiptScopeFilter, type ReceiptScope } from '../../../components/activity/Receipts';
import { DateStepper } from '../../../components/today/DateStepper';
import { IconReceipts } from '../../../components/ui/CadenceIcons';
import { useToast } from '../../../components/ui/Toast';
import { cx, EmptyState, LoadError, PageHeader, SectionHead, Segmented, SkeletonRows, ViewTabs } from '../../../components/ui/kit';

type Channel = 'all' | 'manual' | 'agent' | 'mcp' | 'system';
type InboxFilter = 'open' | 'all';
type ActivityTab = 'receipts' | 'inbox';

type SourceChannel = Exclude<Channel, 'all'>;
const SOURCES: SourceChannel[] = ['manual', 'agent', 'mcp', 'system'];
const CHANNELS: { value: Channel; label: string; tip: string }[] = [
  { value: 'all', label: 'All', tip: 'Every channel' },
  ...SOURCES.map((value) => ({ value, label: CHANNEL_META[value].label, tip: CHANNEL_META[value].tip })),
];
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
  const [scope, setScope] = useState<ReceiptScope>('athlete');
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

  const listKey = `activity:${channel}:${selectedDate ?? 'all'}`;
  const pageSize = selectedDate ? DAY_LIMIT : PAGE;
  const receipts = useApi(listKey, async (signal) => ({
    key: listKey,
    items: await api.activity.list({
      limit: pageSize,
      ...(selectedDate ? { before: endOfLocalDayIso(selectedDate) } : {}),
      ...(channel !== 'all' ? { channel } : {}),
    }, signal),
  }));
  const inbox = useApi('inbox', (signal) => api.inbox.list(signal));
  const [older, setOlder] = useState<{ key: string; items: ActivityItemDto[]; done: boolean } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const loaded = useMemo(() => {
    const first = receipts.data?.key === listKey ? receipts.data.items : [];
    const seen = new Set(first.map((item) => item.id));
    return [...first, ...(older?.key === listKey ? older.items.filter((item) => !seen.has(item.id)) : [])];
  }, [listKey, receipts.data, older]);
  const items = useMemo(() => loaded.filter((item) =>
    (!selectedDate || localDate(new Date(item.occurred_at)) === selectedDate) && matchesScope(item, scope)
  ), [loaded, scope, selectedDate]);

  const groups = useMemo(() => {
    const by = new Map<string, ActivityItemDto[]>();
    for (const item of items) {
      const day = localDate(new Date(item.occurred_at));
      by.set(day, [...(by.get(day) ?? []), item]);
    }
    return [...by.entries()];
  }, [items]);

  const mix = useMemo(() => {
    const counts: Record<SourceChannel, number> = { manual: 0, agent: 0, mcp: 0, system: 0 };
    for (const item of items) counts[item.source_channel] += 1;
    return counts;
  }, [items]);

  const last = loaded.at(-1);
  const exhausted = !last || (selectedDate !== null && localDate(new Date(last.occurred_at)) < selectedDate)
    || (older?.key === listKey ? older.done : loaded.length < pageSize);
  const loadMore = async () => {
    if (!last || exhausted) return;
    setLoadingMore(true);
    try {
      const next = await api.activity.list({ limit: pageSize, before: last.occurred_at, ...(channel !== 'all' ? { channel } : {}) });
      setOlder((prev) => ({ key: listKey, items: [...(prev?.key === listKey ? prev.items : []), ...next], done: next.length < pageSize }));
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
  // Goal proposals carry their before/after comparison on the goals overview: read it once, only when needed.
  const wantsGoals = tab === 'inbox' && inboxItems.some((i) => (i.action as { type?: unknown } | null)?.type === 'review_goal_proposal');
  const goals = useApi(wantsGoals ? 'activity:goal-proposals' : null, (signal) => api.goals.overview(signal));
  const goalDiff = useMemo(() => {
    const map = new Map<string, Record<string, unknown>>();
    for (const p of goals.data?.proposals ?? []) if (p.comparison) map.set(p.id, p.comparison);
    return map;
  }, [goals.data]);
  const diffFor = (item: InboxItemDto) => {
    const goalId = (item.action as { goal_id?: unknown } | null)?.goal_id;
    return typeof goalId === 'string' ? (goalDiff.get(goalId) ?? null) : null;
  };
  const openCount = (inbox.data ?? []).filter((i) => !CLOSED.has(i.status)).length;
  const todayStr = today ?? localDate();

  return (
    <div>
      <PageHeader
        title="Activity"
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
          <ReceiptScopeFilter scope={scope} onChange={setScope} />
          {/* Phones: channel pills with each channel's glyph, one row that scrolls sideways to the screen edge. */}
          <div role="group" aria-label="Filter by channel" className="no-scrollbar -mx-4 mb-4 flex flex-nowrap gap-1.5 overflow-x-auto px-4 md:hidden">
            {CHANNELS.map((option) => {
              const on = channel === option.value;
              const Icon = option.value === 'all' ? IconReceipts : CHANNEL_META[option.value].icon;
              const tone = option.value === 'all' ? 'ink' : CHANNEL_META[option.value].tone;
              return (
                <button key={option.value} type="button" className="pill shrink-0 whitespace-nowrap" data-tone="quiet" data-on={on} aria-pressed={on} title={option.tip} onClick={() => setChannel(option.value)}>
                  <Icon size={14} tone={tone} className="shrink-0" />
                  {option.label}
                </button>
              );
            })}
          </div>

          {items.length > 0 && channel === 'all' ? (
            <div className="mb-6 border-y border-line">
              <div className="flex items-baseline justify-between gap-3 pt-3.5">
                <p className="eyebrow">Channel mix</p>
                <p className="num text-[12px] text-ink-3">{items.length} {selectedDate ? 'on this day' : 'loaded'}</p>
              </div>
              <div
                className="mt-2.5 flex h-2.5 overflow-hidden rounded-[4px] bg-sunken"
                role="img"
                aria-label={`Of the ${items.length} receipts loaded: ${mix.manual} manual, ${mix.agent} AI Coach, ${mix.mcp} MCP, ${mix.system} system`}
              >
                {SOURCES.map((k) => (mix[k] > 0 ? <span key={k} style={{ width: `${(mix[k] / items.length) * 100}%`, background: CHANNEL_META[k].bar }} className="h-full border-r-2 border-bg last:border-r-0" /> : null))}
              </div>
              <ul className="mt-3 grid grid-cols-2 sm:grid-cols-4">
                {SOURCES.map((k, i) => {
                  const meta = CHANNEL_META[k];
                  return (
                    <li key={k} className={cx('border-line', i >= 2 && 'border-t sm:border-t-0')}>
                      <button
                        type="button"
                        className="group -mx-1 flex min-h-11 w-full items-center gap-2.5 rounded-lg px-1 py-3 text-left transition-colors duration-150 hover:bg-surface"
                        onClick={() => setChannel(k)}
                        title={`Show only ${meta.label} receipts`}
                      >
                        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-surface group-hover:bg-elevated">
                          <meta.icon size={17} tone={meta.tone} />
                        </span>
                        <span className="min-w-0">
                          <span className="block truncate text-[12.5px] font-medium text-ink-3">{meta.label}</span>
                          <span className="num num-display block text-[18px] font-semibold leading-tight text-ink">{mix[k]}</span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}

          {receipts.initial || (receipts.data?.key !== listKey && !receipts.error) ? (
            <SkeletonRows rows={8} />
          ) : receipts.data?.key !== listKey ? (
            <LoadError error={receipts.error} what="your receipts" onRetry={receipts.reload} />
          ) : items.length === 0 ? (
            <EmptyState title="No matching receipts" art={<ActivityEmptyArt />}>
              {exhausted ? 'Try another scope, channel, or date.' : 'Load older receipts to continue searching this scope.'}
            </EmptyState>
          ) : (
            <div className="space-y-6">
              {groups.map(([day, list]) => (
                <section key={day} aria-label={day === todayStr ? 'Today' : fmtDate(day)} className="min-w-0">
                  <h3 className="flex items-baseline justify-between gap-3 border-b border-line-strong pb-2">
                    <span className="text-[14px] font-semibold tracking-[-0.01em] text-ink">{day === todayStr ? 'Today' : fmtDate(day, { year: day.slice(0, 4) !== todayStr.slice(0, 4) })}</span>
                    <span className="num text-[12px] text-ink-3">
                      {list.length} receipt{list.length === 1 ? '' : 's'}
                    </span>
                  </h3>
                  <ul className="[&>li:first-child]:border-t-0">
                    {list.map((item) => (
                      <ReceiptRow key={item.id} item={item} now={now} />
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}
          {receipts.data?.key === listKey && !exhausted ? (
            <div className="flex justify-center pt-5">
              <button type="button" className="btn tactile" disabled={loadingMore} onClick={() => void loadMore()}>
                {loadingMore ? <Loader2 size={14} className="animate-spin" /> : null} Load older
              </button>
            </div>
          ) : null}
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
            <EmptyState title={inboxFilter === 'open' ? 'Nothing needs you' : 'Inbox is empty'} art={<ActivityEmptyArt />}>
              Proposals the Coach or a connected app want you to approve, and your digests, appear here.
            </EmptyState>
          ) : (
            <ul className="border-b border-line [&>li:first-child]:border-t-0">
              {inboxItems.map((item) => (
                <InboxRow key={item.id} item={item} card highlighted={item.id === targetId} diff={diffFor(item)} />
              ))}
            </ul>
          )}
        </section>
      ) : null}
    </div>
  );
}
