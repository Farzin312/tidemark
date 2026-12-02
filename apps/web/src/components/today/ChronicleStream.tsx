'use client';

import { ChevronDown, Plus } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState, type ReactNode } from 'react';
import type { ActivityItemDto, CardioActivityDto, MealEntryDto, TodayDashboardDto } from '@cadence/contracts';
import type { HydrationDay } from '../../lib/client/api';
import { ACTIVITY_LABEL } from '../../lib/client/cardio-math';
import { fmtDuration, fmtTime, localDate, pad2, SLOT_LABEL } from '../../lib/client/format';
import { distanceValue, energyValue, fluidPours, formatFluid, formatPace, formatWeight, useUnits, weightDeltaUnit, weightDeltaValue, weightValue, type Units } from '../../lib/client/units';
import { ChannelBadge } from '../activity/Receipts';
import { CardioIcon, IconDrop, IconGoals, IconScale, IconTrain, MealSlotIcon, type IconProps } from '../ui/CadenceIcons';
import { Num, TotalNum } from '../ui/Num';
import { cx, Segmented } from '../ui/kit';

type Lens = 'all' | 'fuel' | 'train' | 'body';
type Kind = Exclude<Lens, 'all'>;
type Tint = Kind | 'water';

interface Ev {
  id: string;
  at: number;
  lens: Kind;
  /** Badge colour on the spine when it differs from the lens (water files under fuel but reads cobalt). */
  tint?: Tint;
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
 * The athlete's day, and nothing else. An activity item reaches a timeline or Today's Activity tab only when
 * its kind is on this list: sign-ins, settings and preference changes, exports, app authorisations and other
 * audit records belong to the Activity ledger, not to the day.
 */
export const ATHLETE_ACTIVITY_KINDS: ReadonlySet<string> = new Set([
  'meal_logged',
  'meal_revised',
  'meal_undone',
  'meal_deleted',
  'weight_logged',
  'measurement_logged',
  'measurement_voided',
  'hydration_logged',
  'workout_started',
  'workout_finished',
  'sets_logged',
  'cardio_logged',
  'goal_proposed',
  'goal_activated',
]);

/** Audit actions that are never athlete records, whatever kind they were filed under. */
const SYSTEM_ACTION = /^(auth|session|security|settings?|preferences?|export|import|oauth|mcp|model|consent|invite|account|user)[._:]/i;

export function isAthleteActivity(item: Pick<ActivityItemDto, 'kind' | 'action'>): boolean {
  return ATHLETE_ACTIVITY_KINDS.has(item.kind) && !SYSTEM_ACTION.test(item.action);
}

/**
 * What the timeline adds from the activity feed. Meals, weigh-ins, cardio and water already arrive as rich
 * rows from their own sources, so only these kinds are drawn from the feed, each with its own icon and lens.
 */
const FEED_ROWS: Record<string, { lens: Kind; icon: (props: IconProps) => ReactNode; kicker: string }> = {
  workout_started: { lens: 'train', icon: (p) => <IconTrain {...p} />, kicker: 'Workout started' },
  workout_finished: { lens: 'train', icon: (p) => <IconTrain {...p} />, kicker: 'Workout' },
  sets_logged: { lens: 'train', icon: (p) => <IconTrain {...p} />, kicker: 'Sets' },
  measurement_logged: { lens: 'body', icon: (p) => <IconScale {...p} />, kicker: 'Measurement' },
  goal_activated: { lens: 'body', icon: (p) => <IconGoals {...p} />, kicker: 'Goal' },
};

/**
 * Chronicle shell — the day as a vertical timeline. Finished logs sit above the NOW line as expandable
 * receipts; what is still open sits below it on dashed rules. Nothing below the line is ever "late".
 * Every row is a hairline on the canvas, keyed on the spine by a rounded domain badge (never a bullet dot). Water, weight and cardio read in the user's
 * units (`useUnits()`); `onPour` writes a quick pour directly, with `onLog` as the typed fallback.
 */
export function ChronicleStream({
  dash,
  hydration,
  cardio,
  now,
  onLog,
  onBulk,
  onPour,
}: {
  dash: TodayDashboardDto;
  hydration: HydrationDay | null;
  cardio: readonly CardioActivityDto[];
  now: number;
  onLog: (prompt: string) => void;
  onBulk: () => void;
  /** One-tap water in millilitres. Without it the pour button drafts the amount in the Quick-Log composer. */
  onPour?: (ml: number) => void;
}) {
  const [lens, setLens] = useState<Lens>('all');
  const [open, setOpen] = useState<string | null>(null);
  const units = useUnits();
  const date = dash.date;
  const todayLocal = localDate(new Date(now));
  const isToday = date === todayLocal;
  const isFuture = date > todayLocal;

  const events = useMemo(() => buildEvents(dash, hydration, cardio, units), [dash, hydration, cardio, units]);
  const plans = useMemo(() => buildPlans(dash, hydration, units, onLog, onBulk, onPour), [dash, hydration, units, onLog, onBulk, onPour]);

  const shownEvents = events.filter((e) => lens === 'all' || e.lens === lens);
  const shownPlans = plans.filter((p) => lens === 'all' || p.lens === lens);
  const d = new Date(now);

  return (
    <section aria-label="Day timeline">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-3">
        <Segmented label="Timeline lens" value={lens} onChange={setLens} options={LENSES} />
        <p className="num text-[11.5px] text-ink-3">
          {shownEvents.length} logged · {shownPlans.length} open
        </p>
      </div>

      <ol className="relative">
        {/* spine */}
        <span className="pointer-events-none absolute bottom-0 left-[58px] top-0 w-px bg-line-strong sm:left-[90px]" aria-hidden />

        {shownEvents.length === 0 ? (
          <Row time="" node="empty">
            <p className="py-5 text-[13.5px] text-ink-3">{isFuture ? 'Nothing logged ahead of time.' : `Nothing logged${isToday ? ' yet' : ''}.`}</p>
          </Row>
        ) : null}

        {shownEvents.map((e) => {
          const isOpen = open === e.id;
          return (
            <Row key={e.id} time={fmtTime(new Date(e.at).toISOString())} node="done" tint={e.tint ?? e.lens} icon={e.icon}>
              <div className="border-b border-line py-3.5">
                {e.detail ? (
                  <button type="button" className="flex min-h-11 w-full items-start gap-3 text-left" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : e.id)}>
                    <EventBody e={e} />
                    <ChevronDown size={16} className={cx('mt-1 shrink-0 text-ink-3 transition-transform duration-200', isOpen && 'rotate-180')} aria-hidden />
                  </button>
                ) : (
                  <div className="flex items-start gap-3">
                    <EventBody e={e} />
                  </div>
                )}
                {isOpen && e.detail ? <div className="animate-enter mt-3">{e.detail}</div> : null}
              </div>
            </Row>
          );
        })}

        {/* NOW horizon */}
        {isToday ? (
          <li className="relative grid grid-cols-[44px_28px_1fr] items-center gap-0 py-3 sm:grid-cols-[74px_32px_1fr]" aria-label={`Now, ${pad2(d.getHours())}:${pad2(d.getMinutes())}`}>
            <span className="num pr-1.5 text-right text-[11px] font-bold text-cobalt-ink sm:pr-2 sm:text-[12.5px]">
              {pad2(d.getHours())}:{pad2(d.getMinutes())}
            </span>
            <span className="relative z-10 grid place-items-center">
              <span className="h-[3px] w-3.5 rounded-[1px] bg-cobalt" aria-hidden />
            </span>
            <span className="flex items-center gap-2.5">
              <span className="now-line flex-1" />
              <span className="rounded-md bg-cobalt px-2 py-[3px] text-[10px] font-extrabold uppercase leading-none tracking-[0.18em] text-elevated">Now</span>
            </span>
          </li>
        ) : (
          <li className="grid grid-cols-[44px_28px_1fr] items-center py-3 sm:grid-cols-[74px_32px_1fr]">
            <span />
            <span className="relative z-10 mx-auto h-[3px] w-3 rounded-[1px] bg-ink-3" aria-hidden />
            <span className="eyebrow">{isFuture ? 'Ahead' : 'End of day'}</span>
          </li>
        )}

        {shownPlans.map((p) => (
          <Row key={p.id} time={isToday ? '' : `${pad2(Math.floor(p.minute / 60))}:${pad2(p.minute % 60)}`} node="open">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-dashed border-line-strong/70 py-3.5">
              <div className="min-w-0 flex-1">
                <p className="text-[14.5px] font-semibold text-ink-2">{p.title}</p>
                <p className="mt-0.5 text-[12.5px] text-ink-3">{p.note}</p>
              </div>
              {p.action}
            </div>
          </Row>
        ))}
        {shownPlans.length === 0 ? (
          <Row time="" node="open">
            <p className="py-4 text-[13px] text-ink-3">Nothing left open.</p>
          </Row>
        ) : null}
      </ol>
    </section>
  );
}

function EventBody({ e }: { e: Ev }) {
  return (
    <>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="eyebrow !text-[10px]">{e.kicker}</span>
          {e.channel ? <ChannelBadge channel={e.channel} client={e.client} /> : null}
        </span>
        <span className="mt-0.5 block text-[15px] font-semibold leading-snug tracking-[-0.01em] text-ink">{e.title}</span>
        <span className="mt-0.5 block text-[13px] text-ink-2">{e.summary}</span>
      </span>
    </>
  );
}

/** Domain badge tones on the spine: fuel coral, training gold, body cobalt. Solid soft fills, never a dot. */
const BADGE: Record<Tint, { tile: string; tone: IconProps['tone']; ink: string }> = {
  fuel: { tile: 'border-coral/35 bg-coral-soft', tone: 'coral', ink: 'text-coral-ink' },
  train: { tile: 'border-gold/35 bg-gold-soft', tone: 'gold', ink: 'text-gold-ink' },
  body: { tile: 'border-cobalt/35 bg-cobalt-soft', tone: 'cobalt', ink: 'text-cobalt-ink' },
  water: { tile: 'border-cobalt/35 bg-cobalt-soft', tone: 'cobalt', ink: 'text-cobalt-ink' },
};

function Row({ time, node, tint, icon, children }: { time: string; node: 'done' | 'open' | 'empty'; tint?: Tint; icon?: Ev['icon']; children: ReactNode }) {
  const badge = tint ? BADGE[tint] : null;
  return (
    <li className="relative grid grid-cols-[44px_28px_1fr] sm:grid-cols-[74px_32px_1fr]">
      <span className="num pr-1.5 pt-[18px] text-right text-[11px] text-ink-3 sm:pr-2 sm:pt-[17px] sm:text-[12px]">{time}</span>
      <span className="relative z-10 flex justify-center pt-[14px]">
        {node === 'done' && badge && icon ? (
          <span className={cx('grid h-6 w-6 place-items-center rounded-lg border outline outline-4 outline-bg', badge.tile, badge.ink)} aria-hidden>
            {icon({ size: 15, tone: badge.tone, strokeWidth: 1.8 })}
          </span>
        ) : node === 'done' ? (
          <span className="mt-[7px] h-[3px] w-3 rounded-[1px] bg-ink" aria-hidden />
        ) : node === 'open' ? (
          <span className="mt-[3px] h-3 w-3 rounded-[3px] border border-dashed border-ink-3 bg-bg outline outline-4 outline-bg" aria-hidden />
        ) : null}
      </span>
      <div className="min-w-0 pl-1.5 sm:pl-2">{children}</div>
    </li>
  );
}

function ms(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  return Number.isNaN(t) ? null : t;
}

function mealDetail(meal: MealEntryDto, units: Units): ReactNode {
  return (
    <div className="border-l-2 border-line pl-3.5">
      <table className="w-full text-[12.5px]">
        <thead>
          <tr className="text-left text-[10px] font-bold uppercase tracking-[0.1em] text-ink-3">
            <th className="pb-1.5 font-bold">Item</th>
            <th className="pb-1.5 text-right font-bold">g</th>
            <th className="pb-1.5 text-right font-bold">{units.energy_unit}</th>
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
                <Num value={energyValue(it.nutrients.energy_kcal, units)} />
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
        <span className="num">Rev #{meal.revision_number}</span>
        <Link href={`/nutrition?date=${meal.logged_date}`} className="link-target ml-auto font-semibold text-ink-2 underline decoration-dotted underline-offset-2 hover:text-ink">
          Edit
        </Link>
      </p>
    </div>
  );
}

function buildEvents(dash: TodayDashboardDto, hydration: HydrationDay | null, cardio: readonly CardioActivityDto[], units: Units): Ev[] {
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
      detail: mealDetail(meal, units),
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
      tint: 'water',
      icon: (p) => <IconDrop {...p} />,
      kicker: h.kind === 'electrolyte' ? 'Electrolytes' : 'Water',
      title: formatFluid(h.amount_ml, units),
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
        title: formatWeight(weigh.value_kg, units),
        summary: (
          <>
            Trend{' '}
            {units.body_weight_unit === 'st' && dash.body.trend_kg !== null ? (
              <span className="num num-est" data-tip="Smoothed trend (estimate)" tabIndex={0}>
                <span className="tilde" aria-hidden>
                  ~
                </span>
                {formatWeight(dash.body.trend_kg, units)}
              </span>
            ) : (
              <Num value={weightValue(dash.body.trend_kg, units)} decimals={1} unit={units.body_weight_unit} estimated why="Smoothed trend (estimate)" unknownTip="No trend yet" />
            )}
            {dash.body.rate_per_week_kg !== null ? (
              <>
                {' · '}
                <Num value={weightDeltaValue(dash.body.rate_per_week_kg, units)} decimals={2} unit={`${weightDeltaUnit(units)}/wk`} estimated why="Trend rate (estimate)" />
              </>
            ) : null}
          </>
        ),
      });
    }
  }
  for (const a of cardio) {
    if (a.local_date !== dash.date) continue;
    const at = ms(a.started_at);
    if (at === null) continue;
    const pace = formatPace(a.avg_pace_s_per_km, units);
    out.push({
      id: `cardio-${a.id}`,
      at,
      lens: 'train',
      icon: (p) => <CardioIcon type={a.activity_type} {...p} />,
      kicker: 'Cardio',
      title: `${ACTIVITY_LABEL[a.activity_type] ?? 'Cardio'} · ${fmtDuration(a.duration_s)}`,
      summary: (
        <>
          <Num value={distanceValue(a.distance_m, units)} decimals={2} unit={units.distance_unit} unknownTip="No distance recorded" /> ·{' '}
          {pace ? <span className="num">{pace}</span> : <Num value={null} unknownTip="Pace needs a distance" />} · HR <Num value={a.avg_heart_rate} unit="bpm" unknownTip="No heart rate" />
        </>
      ),
      channel: a.source_channel === 'agent' || a.source_channel === 'mcp' || a.source_channel === 'manual' ? a.source_channel : undefined,
    });
  }
  // From the activity feed: an explicit allowlist. Anything not named in FEED_ROWS (sign-ins, settings and
  // preference changes, exports, app authorisations, meals / weigh-ins / cardio already drawn above) is left out.
  for (const item of dash.recent_activity) {
    const row = FEED_ROWS[item.kind];
    if (!row || !isAthleteActivity(item) || item.outcome !== 'success') continue;
    const at = ms(item.occurred_at);
    if (at === null || localDate(new Date(at)) !== dash.date) continue;
    out.push({
      id: `act-${item.id}`,
      at,
      lens: row.lens,
      icon: row.icon,
      kicker: row.kicker,
      title: item.title,
      summary: item.detail ?? '',
      channel: item.source_channel,
      client: item.mcp_client_name,
    });
  }
  return out.sort((a, b) => a.at - b.at);
}

function buildPlans(dash: TodayDashboardDto, hydration: HydrationDay | null, units: Units, onLog: (prompt: string) => void, onBulk: () => void, onPour?: (ml: number) => void): Plan[] {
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
        note: 'Not logged',
        action: (
          <span className="flex gap-1.5">
            <button type="button" className="btn btn-sm" onClick={() => onLog(`${slot}: `)}>
              <Plus size={13} /> Log
            </button>
            <button type="button" className="btn btn-quiet btn-sm" onClick={onBulk}>
              Bulk add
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
      note: `Started ${fmtTime(active.started_at)}`,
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
      title: next.day_name,
      note: (
        <>
          {next.focus ? `${next.focus} · ` : ''}
          {next.planned_exercise_count} exercises{next.estimated_duration_min ? ` · ~${next.estimated_duration_min} min` : ''} · session {next.cycle_position}/{next.cycle_length}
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
    // The larger of the two everyday pours: +500 ml, or +16 oz for fluid-ounce users.
    const pour = fluidPours(units, 2).at(-1);
    plans.push({
      id: 'plan-water',
      minute: 15 * 60,
      lens: 'fuel',
      title: `${formatFluid(hydration.target_ml - hydration.total_ml, units)} water to go`,
      note: `${formatFluid(hydration.total_ml, units, { unit: false })} of ${formatFluid(hydration.target_ml, units)}`,
      action: pour ? (
        <button type="button" className="btn btn-sm" onClick={() => (onPour ? onPour(pour.ml) : onLog(`${pour.label.slice(1)} water`))}>
          <IconDrop size={15} tone="cobalt" /> <span className="num">{pour.label}</span>
        </button>
      ) : null,
    });
  }
  const weighedToday = dash.body.latest_weigh_in?.local_date === dash.date;
  if (!weighedToday) {
    plans.push({
      id: 'plan-weigh',
      minute: 7 * 60,
      lens: 'body',
      title: 'Weigh-in',
      note: 'Optional',
      action: (
        <button type="button" className="btn btn-sm" onClick={() => onLog('weight ')}>
          <IconScale size={15} /> Log weight
        </button>
      ),
    });
  }
  return plans.sort((a, b) => a.minute - b.minute);
}
