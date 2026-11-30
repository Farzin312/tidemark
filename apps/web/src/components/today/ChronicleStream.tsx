'use client';

import { ChevronDown, Plus } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState, type ReactNode } from 'react';
import type { ActivityItemDto, CardioActivityDto, MealEntryDto, TodayDashboardDto } from '@cadence/contracts';
import type { HydrationDay } from '../../lib/client/api';
import { ACTIVITY_LABEL } from '../../lib/client/cardio-math';
import { fmt, fmtDuration, fmtPace, fmtTime, localDate, pad2, SLOT_LABEL } from '../../lib/client/format';
import { ChannelBadge } from '../activity/Receipts';
import { CardioIcon, IconDrop, IconFuel, IconScale, IconTrain, MealSlotIcon, type IconProps } from '../ui/CadenceIcons';
import { Num, TotalNum } from '../ui/Num';
import { cx, Segmented } from '../ui/kit';

type Lens = 'all' | 'fuel' | 'train' | 'body';
type Kind = Exclude<Lens, 'all'>;

interface Ev {
  id: string;
  at: number;
  lens: Kind;
  icon: (props: IconProps) => ReactNode;
  kicker: string;
  title: string;
  summary: ReactNode;
  detail?: ReactNode;
  channel?: ActivityItemDto['source_channel'];
  client?: string | null;
}

interface Plan {
  id: string;
  /** Nominal minutes after midnight; only used to order the open blocks. */
  minute: number;
  lens: Kind;
  title: string;
  note: ReactNode;
  action: ReactNode;
}

const LENSES: { value: Lens; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'fuel', label: 'Fuel' },
  { value: 'train', label: 'Train' },
  { value: 'body', label: 'Body' },
];

const SLOT_MINUTE: Record<string, number> = { breakfast: 8 * 60, lunch: 13 * 60, snack: 16 * 60, dinner: 19 * 60 + 30 };

/**
 * Chronicle shell — the day as a Swiss vertical timeline. Finished logs sit above the NOW line as expandable
 * receipts; what is still open sits below it as dashed blocks. Nothing below the line is ever "late".
 */
export function ChronicleStream({
  dash,
  hydration,
  cardio,
  now,
  onLog,
  onBulk,
}: {
  dash: TodayDashboardDto;
  hydration: HydrationDay | null;
  cardio: readonly CardioActivityDto[];
  now: number;
  onLog: (prompt: string) => void;
  onBulk: () => void;
}) {
  const [lens, setLens] = useState<Lens>('all');
  const [open, setOpen] = useState<string | null>(null);
  const date = dash.date;
  const todayLocal = localDate(new Date(now));
  const isToday = date === todayLocal;
  const isFuture = date > todayLocal;

  const events = useMemo(() => buildEvents(dash, hydration, cardio), [dash, hydration, cardio]);
  const plans = useMemo(() => buildPlans(dash, hydration, onLog, onBulk), [dash, hydration, onLog, onBulk]);

  const shownEvents = events.filter((e) => lens === 'all' || e.lens === lens);
  const shownPlans = plans.filter((p) => lens === 'all' || p.lens === lens);
  const d = new Date(now);

  return (
    <section aria-label="Day timeline">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink pb-3">
        <Segmented label="Timeline lens" value={lens} onChange={setLens} options={LENSES} />
        <p className="num text-[11.5px] text-ink-3">
          {shownEvents.length} logged · {shownPlans.length} open
        </p>
      </div>

      <ol className="relative">
        {/* spine */}
        <span className="pointer-events-none absolute bottom-0 left-[69px] top-0 w-px bg-line-strong sm:left-[85px]" aria-hidden />

        {shownEvents.length === 0 ? (
          <Row time="" node="empty">
            <p className="py-5 text-[13.5px] text-ink-3">{isFuture ? 'Nothing can be logged ahead of time here — plan it below.' : `Nothing logged ${isToday ? 'yet today' : 'on this day'}${lens !== 'all' ? ' under this lens' : ''}.`}</p>
          </Row>
        ) : null}

        {shownEvents.map((e) => {
          const isOpen = open === e.id;
          return (
            <Row key={e.id} time={fmtTime(new Date(e.at).toISOString())} node="done">
              <div className="rise border-b border-line py-3.5">
                <button
                  type="button"
                  className="flex w-full items-start gap-3 text-left"
                  aria-expanded={e.detail ? isOpen : undefined}
                  onClick={() => (e.detail ? setOpen(isOpen ? null : e.id) : undefined)}
                >
                  <span className="mt-[1px] shrink-0 text-ink-2">{e.icon({ size: 19 })}</span>
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="eyebrow !text-[10px]">{e.kicker}</span>
                      {e.channel ? <ChannelBadge channel={e.channel} client={e.client} /> : null}
                    </span>
                    <span className="mt-0.5 block text-[15.5px] font-semibold leading-snug tracking-[-0.01em] text-ink">{e.title}</span>
                    <span className="mt-0.5 block text-[13px] text-ink-2">{e.summary}</span>
                  </span>
                  {e.detail ? <ChevronDown size={16} className={cx('mt-1 shrink-0 text-ink-3 transition-transform', isOpen && 'rotate-180')} aria-hidden /> : null}
                </button>
                {isOpen && e.detail ? <div className="pop ml-[27px] mt-3">{e.detail}</div> : null}
              </div>
            </Row>
          );
        })}

        {/* NOW horizon */}
        {isToday ? (
          <li className="relative grid grid-cols-[58px_22px_1fr] items-center gap-0 py-3 sm:grid-cols-[74px_22px_1fr]" aria-label={`Now, ${pad2(d.getHours())}:${pad2(d.getMinutes())}`}>
            <span className="num pr-2 text-right text-[12.5px] font-bold text-cobalt">
              {pad2(d.getHours())}:{pad2(d.getMinutes())}
            </span>
            <span className="relative z-10 grid place-items-center">
              <span className="now-dot" />
            </span>
            <span className="flex items-center gap-3">
              <span className="now-line flex-1" />
              <span className="text-[10.5px] font-extrabold uppercase tracking-[0.22em] text-cobalt">Now</span>
            </span>
          </li>
        ) : (
          <li className="grid grid-cols-[58px_22px_1fr] items-center py-3 sm:grid-cols-[74px_22px_1fr]">
            <span />
            <span className="relative z-10 mx-auto h-2 w-2 rounded-full bg-ink-3" />
            <span className="eyebrow">{isFuture ? 'Ahead' : 'End of day'}</span>
          </li>
        )}

        {shownPlans.map((p) => (
          <Row key={p.id} time={isToday ? '' : `${pad2(Math.floor(p.minute / 60))}:${pad2(p.minute % 60)}`} node="open">
            <div className="my-2 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-2xl border border-dashed border-line-strong px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="text-[14.5px] font-semibold text-ink">{p.title}</p>
                <p className="mt-0.5 text-[12.5px] text-ink-3">{p.note}</p>
              </div>
              {p.action}
            </div>
          </Row>
        ))}
        {shownPlans.length === 0 ? (
          <Row time="" node="open">
            <p className="py-4 text-[13px] text-ink-3">Nothing left open{lens !== 'all' ? ' under this lens' : ''}.</p>
          </Row>
        ) : null}
      </ol>
    </section>
  );
}

function Row({ time, node, children }: { time: string; node: 'done' | 'open' | 'empty'; children: ReactNode }) {
  return (
    <li className="relative grid grid-cols-[58px_22px_1fr] sm:grid-cols-[74px_22px_1fr]">
      <span className="num pr-2 pt-[17px] text-right text-[12px] text-ink-3">{time}</span>
      <span className="relative z-10 flex justify-center pt-[21px]">
        {node === 'done' ? (
          <span className="h-[9px] w-[9px] rounded-full bg-ink ring-4 ring-bg" />
        ) : node === 'open' ? (
          <span className="h-[9px] w-[9px] rounded-full border border-dashed border-ink-3 bg-bg ring-4 ring-bg" />
        ) : null}
      </span>
      <div className="min-w-0 pl-2">{children}</div>
    </li>
  );
}

function ms(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  return Number.isNaN(t) ? null : t;
}

function mealDetail(meal: MealEntryDto): ReactNode {
  return (
    <div className="rounded-xl bg-surface px-3.5 py-3">
      <table className="w-full text-[12.5px]">
        <thead>
          <tr className="text-left text-[10px] font-bold uppercase tracking-[0.1em] text-ink-3">
            <th className="pb-1.5 font-bold">Item</th>
            <th className="pb-1.5 text-right font-bold">g</th>
            <th className="pb-1.5 text-right font-bold">kcal</th>
            <th className="hidden pb-1.5 text-right font-bold sm:table-cell">P</th>
            <th className="hidden pb-1.5 text-right font-bold sm:table-cell">C</th>
            <th className="hidden pb-1.5 text-right font-bold sm:table-cell">F</th>
          </tr>
        </thead>
        <tbody>
          {meal.items.map((it) => (
            <tr key={it.id} className="border-t border-line">
              <td className="py-1.5 pr-2 text-ink">
                {it.food_name}
                {it.preparation_state !== 'unspecified' ? <span className="ml-1.5 text-[10.5px] uppercase tracking-wide text-ink-3">{it.preparation_state.replace('_', ' ')}</span> : null}
              </td>
              <td className="py-1.5 text-right">
                <Num value={it.grams} />
              </td>
              <td className="py-1.5 text-right">
                <Num value={it.nutrients.energy_kcal} />
              </td>
              <td className="hidden py-1.5 text-right sm:table-cell">
                <Num value={it.nutrients.protein_g} decimals={1} />
              </td>
              <td className="hidden py-1.5 text-right sm:table-cell">
                <Num value={it.nutrients.carbohydrate_g} decimals={1} />
              </td>
              <td className="hidden py-1.5 text-right sm:table-cell">
                <Num value={it.nutrients.fat_g} decimals={1} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line pt-2 text-[11.5px] text-ink-3">
        <span className="num">Revision #{meal.revision_number}</span>
        <span>Snapshot taken at log time — later database edits don&apos;t rewrite it</span>
        <Link href={`/nutrition?date=${meal.logged_date}`} className="ml-auto font-semibold text-ink-2 underline decoration-dotted underline-offset-2">
          Edit in Nutrition
        </Link>
      </p>
    </div>
  );
}

function buildEvents(dash: TodayDashboardDto, hydration: HydrationDay | null, cardio: readonly CardioActivityDto[]): Ev[] {
  const out: Ev[] = [];
  for (const meal of dash.nutrition.meals) {
    if (meal.status !== 'active') continue;
    const at = ms(meal.logged_at);
    if (at === null) continue;
    out.push({
      id: `meal-${meal.id}`,
      at,
      lens: 'fuel',
      icon: (p) => <MealSlotIcon slot={meal.meal_slot} {...p} />,
      kicker: SLOT_LABEL[meal.meal_slot] ?? 'Meal',
      title: meal.title ?? meal.items.map((i) => i.food_name).slice(0, 3).join(', ') + (meal.items.length > 3 ? '…' : ''),
      summary: (
        <>
          <TotalNum totals={meal.totals} code="energy_kcal" unit="kcal" /> · P <TotalNum totals={meal.totals} code="protein_g" decimals={0} unit="g" /> · C{' '}
          <TotalNum totals={meal.totals} code="carbohydrate_g" decimals={0} unit="g" /> · F <TotalNum totals={meal.totals} code="fat_g" decimals={0} unit="g" />
        </>
      ),
      detail: mealDetail(meal),
      channel: meal.source_channel,
    });
  }
  for (const h of hydration?.entries ?? []) {
    const at = ms(h.logged_at);
    if (at === null) continue;
    out.push({
      id: `water-${h.id}`,
      at,
      lens: 'fuel',
      icon: (p) => <IconDrop {...p} />,
      kicker: h.kind === 'electrolyte' ? 'Electrolytes' : 'Water',
      title: `${fmt(h.amount_ml)} ml`,
      summary: h.kind === 'electrolyte' ? 'Electrolyte drink' : 'Hydration',
    });
  }
  const weigh = dash.body.latest_weigh_in;
  if (weigh && weigh.local_date === dash.date) {
    const at = ms(weigh.measured_at);
    if (at !== null) {
      out.push({
        id: `weigh-${weigh.measurement_id}`,
        at,
        lens: 'body',
        icon: (p) => <IconScale {...p} />,
        kicker: 'Weigh-in',
        title: `${fmt(weigh.value_kg, 1)} kg`,
        summary: (
          <>
            Trend <Num value={dash.body.trend_kg} decimals={1} unit="kg" estimated why="Kalman-filtered trend, not a measurement" unknownTip="No trend yet" />
          </>
        ),
      });
    }
  }
  for (const a of cardio) {
    if (a.local_date !== dash.date) continue;
    const at = ms(a.started_at);
    if (at === null) continue;
    const pace = fmtPace(a.avg_pace_s_per_km);
    out.push({
      id: `cardio-${a.id}`,
      at,
      lens: 'train',
      icon: (p) => <CardioIcon type={a.activity_type} {...p} />,
      kicker: 'Cardio',
      title: `${ACTIVITY_LABEL[a.activity_type] ?? 'Cardio'} · ${fmtDuration(a.duration_s)}`,
      summary: (
        <>
          <Num value={a.distance_m === null ? null : a.distance_m / 1000} decimals={2} unit="km" unknownTip="No distance recorded — a stationary session has none" /> ·{' '}
          {pace ? <span className="num">{pace} /km</span> : <Num value={null} unknownTip="Pace needs a distance" />} · HR <Num value={a.avg_heart_rate} unit="bpm" unknownTip="No heart rate recorded" />
        </>
      ),
      channel: a.source_channel === 'agent' || a.source_channel === 'mcp' || a.source_channel === 'manual' ? a.source_channel : undefined,
    });
  }
  const covered = new Set(['meal_logged', 'meal_revised', 'weight_logged', 'cardio_logged']);
  for (const item of dash.recent_activity) {
    if (covered.has(item.kind) || item.outcome !== 'success') continue;
    const at = ms(item.occurred_at);
    if (at === null || localDate(new Date(at)) !== dash.date) continue;
    const train = item.kind.startsWith('workout') || item.kind === 'sets_logged';
    const body = item.kind.startsWith('measurement');
    out.push({
      id: `act-${item.id}`,
      at,
      lens: train ? 'train' : body ? 'body' : 'fuel',
      icon: (p) => (train ? <IconTrain {...p} /> : body ? <IconScale {...p} /> : <IconFuel {...p} />),
      kicker: item.kind.replace(/_/g, ' '),
      title: item.title,
      summary: item.detail ?? item.action,
      channel: item.source_channel,
      client: item.mcp_client_name,
    });
  }
  return out.sort((a, b) => a.at - b.at);
}

function buildPlans(dash: TodayDashboardDto, hydration: HydrationDay | null, onLog: (prompt: string) => void, onBulk: () => void): Plan[] {
  const plans: Plan[] = [];
  const have = new Set(dash.nutrition.meals.filter((m) => m.status === 'active').map((m) => m.meal_slot));
  const skipped = dash.nutrition.logging_completeness === 'skipped' || dash.nutrition.logging_completeness === 'complete';
  if (!skipped) {
    for (const slot of ['breakfast', 'lunch', 'dinner'] as const) {
      if (have.has(slot)) continue;
      plans.push({
        id: `plan-${slot}`,
        minute: SLOT_MINUTE[slot] ?? 720,
        lens: 'fuel',
        title: SLOT_LABEL[slot] ?? slot,
        note: 'Open — log it whenever, or leave it. An unlogged meal is unknown, not zero.',
        action: (
          <span className="flex gap-1.5">
            <button type="button" className="btn btn-sm" onClick={() => onLog(`${slot}: `)}>
              <Plus size={13} /> Log
            </button>
            <button type="button" className="btn btn-quiet btn-sm" onClick={onBulk}>
              Bulk Add
            </button>
          </span>
        ),
      });
    }
  }
  const next = dash.training.next_planned;
  const active = dash.training.active_session;
  if (active) {
    plans.push({
      id: 'plan-active',
      minute: 17 * 60,
      lens: 'train',
      title: active.title ?? 'Workout in progress',
      note: `Started ${fmtTime(active.started_at)} — still open`,
      action: (
        <Link href="/training?session=active" className="btn btn-ink btn-sm">
          Resume
        </Link>
      ),
    });
  } else if (next) {
    plans.push({
      id: 'plan-train',
      minute: 18 * 60,
      lens: 'train',
      title: `${next.day_name} — session ${next.cycle_position} of ${next.cycle_length}`,
      note: (
        <>
          {next.focus ? `${next.focus} · ` : ''}
          {next.planned_exercise_count} exercises{next.estimated_duration_min ? ` · about ${next.estimated_duration_min} min` : ''}. Next in the rotation whenever you train.
        </>
      ),
      action: (
        <Link href="/training?start=1" className="btn btn-ink btn-sm">
          Start
        </Link>
      ),
    });
  }
  if (hydration && hydration.target_ml !== null && hydration.total_ml < hydration.target_ml) {
    plans.push({
      id: 'plan-water',
      minute: 15 * 60,
      lens: 'fuel',
      title: `${fmt(hydration.target_ml - hydration.total_ml)} ml of water to go`,
      note: `${fmt(hydration.total_ml)} of ${fmt(hydration.target_ml)} ml so far`,
      action: (
        <button type="button" className="btn btn-sm" onClick={() => onLog('500 ml water')}>
          <IconDrop size={15} /> +500 ml
        </button>
      ),
    });
  }
  const weighedToday = dash.body.latest_weigh_in?.local_date === dash.date;
  if (!weighedToday) {
    plans.push({
      id: 'plan-weigh',
      minute: 7 * 60,
      lens: 'body',
      title: 'Weigh-in',
      note: 'Optional. The trend carries forward with a wider band on days without one.',
      action: (
        <button type="button" className="btn btn-sm" onClick={() => onLog('weight ')}>
          <IconScale size={15} /> Log weight
        </button>
      ),
    });
  }
  return plans.sort((a, b) => a.minute - b.minute);
}
