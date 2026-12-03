'use client';

import { ChevronRight, ListPlus, Shuffle } from 'lucide-react';
import { useMemo, useState } from 'react';
import { api } from '../../lib/client/api';
import { fmt, uuid } from '../../lib/client/format';
import { useApi } from '../../lib/client/hooks';
import { displayToKg, formatVolume, useUnits, weightDeltaUnit, weightDeltaValue } from '../../lib/client/units';
import { parseRoutine } from '../../lib/client/training-math';
import { Num } from '../ui/Num';
import { LoadError, Segmented, Skeleton } from '../ui/kit';
import { useCoach } from './CoachProvider';
import { Frame } from './InstrumentFrame';

// ─────────────────────────────────────────────────────────────── Build a finisher

type Style = 'emom' | 'amrap' | 'intervals';
type Focus = 'auto' | 'full' | 'upper' | 'lower' | 'core';

interface Move {
  name: string;
  reps: number;
  /** Muscle groups, matching the keys of weekly_sets_by_muscle. */
  hits: string[];
  zone: Exclude<Focus, 'auto'>;
}

const MOVES: Move[] = [
  { name: 'Kettlebell swing', reps: 15, hits: ['glutes', 'hamstrings'], zone: 'lower' },
  { name: 'Goblet squat', reps: 12, hits: ['quads', 'glutes'], zone: 'lower' },
  { name: 'Reverse lunge', reps: 10, hits: ['quads', 'glutes'], zone: 'lower' },
  { name: 'Calf raise', reps: 20, hits: ['calves'], zone: 'lower' },
  { name: 'Push-up', reps: 12, hits: ['chest', 'triceps'], zone: 'upper' },
  { name: 'Inverted row', reps: 10, hits: ['back', 'biceps'], zone: 'upper' },
  { name: 'Dumbbell push press', reps: 10, hits: ['shoulders', 'triceps'], zone: 'upper' },
  { name: 'Band pull-apart', reps: 20, hits: ['shoulders', 'back'], zone: 'upper' },
  { name: 'Hollow hold (seconds)', reps: 30, hits: ['core'], zone: 'core' },
  { name: 'Hanging knee raise', reps: 10, hits: ['core'], zone: 'core' },
  { name: 'Plank shoulder tap', reps: 20, hits: ['core', 'shoulders'], zone: 'core' },
  { name: 'Burpee', reps: 8, hits: ['quads', 'chest', 'core'], zone: 'full' },
  { name: 'Thruster', reps: 10, hits: ['quads', 'shoulders'], zone: 'full' },
  { name: 'Farmer carry (metres)', reps: 40, hits: ['back', 'core'], zone: 'full' },
];

const MUSCLE_ALIAS: Readonly<Record<string, string>> = { abs: 'core', shoulder: 'shoulders' };

function focusFromSeed(seed: string): { zone: Focus; muscle?: string } {
  const name = seed.trim().toLowerCase().replace(/[-_]/g, ' ');
  if (/^full body$/.test(name)) return { zone: 'full' };
  if (/^(?:upper body|arms?)$/.test(name)) return { zone: 'upper' };
  if (/^(?:lower body|legs?)$/.test(name)) return { zone: 'lower' };
  const muscle = MUSCLE_ALIAS[name] ?? name;
  const move = MOVES.find((item) => item.zone !== 'full' && item.hits.includes(muscle));
  return move ? { zone: move.zone, muscle } : { zone: 'auto' };
}

function pickMoves(focus: Exclude<Focus, 'auto'>, priority: string[], shuffle: number): Move[] {
  const pool = focus === 'full' ? MOVES : [...MOVES.filter((m) => m.zone === focus), ...MOVES.filter((m) => m.zone === 'full')];
  // Focus muscles first; the shuffle counter rotates ties so "Shuffle" gives a different but repeatable set.
  const scored = pool.map((m, i) => ({ m, score: m.hits.reduce((n, h) => n + (priority.includes(h) ? 2 : 0), 0), order: (i + shuffle * 3) % pool.length }));
  scored.sort((a, b) => b.score - a.score || a.order - b.order);
  return scored.slice(0, 4).map((s) => s.m);
}

/** "Build a 20m finisher": a short conditioning block biased toward what this week has trained least. */
export function Finisher({ seed }: { seed: string }) {
  const coach = useCoach();
  const units = useUnits();
  const overview = useApi('training-overview', (s) => api.training.overview(s));
  const seedMinutes = Number(/\d+/.exec(seed)?.[0] ?? 20);
  const [minutes, setMinutes] = useState<'10' | '15' | '20'>(seedMinutes <= 10 ? '10' : seedMinutes <= 15 ? '15' : '20');
  const [style, setStyle] = useState<Style>('emom');
  const seedFocus = focusFromSeed(seed);
  const [focus, setFocus] = useState<Focus>(seedFocus.zone);
  const [shuffle, setShuffle] = useState(0);

  const weekly = overview.data?.weekly_sets_by_muscle ?? null;
  const least = useMemo(() => {
    if (!weekly) return [];
    return Object.entries(weekly)
      .sort((a, b) => a[1] - b[1])
      .slice(0, 3)
      .map(([k]) => k.toLowerCase());
  }, [weekly]);
  const autoZone: Exclude<Focus, 'auto'> = least.some((m) => ['quads', 'hamstrings', 'glutes', 'calves'].includes(m))
    ? 'lower'
    : least.some((m) => ['chest', 'back', 'shoulders', 'biceps', 'triceps'].includes(m))
      ? 'upper'
      : least.includes('core')
        ? 'core'
        : 'full';
  const zone = focus === 'auto' ? autoZone : focus;
  const priority = focus === 'auto' ? least : focus === seedFocus.zone && seedFocus.muscle ? [seedFocus.muscle] : [];
  const moves = pickMoves(zone, priority, shuffle);
  const total = Number(minutes);
  const rounds = style === 'emom' ? Math.floor(total / moves.length) : style === 'intervals' ? Math.floor((total * 60) / 60 / moves.length) : null;

  const stage = () => {
    const sets = rounds ?? 4;
    const text = moves.map((m) => `${m.name.replace(/\s*\(.*\)/, '')} ${sets}x${m.reps}`).join('\n');
    coach.append({ id: uuid(), kind: 'user', mode: 'strength', via: 'text', text: 'Preview this finisher as sets' });
    coach.append({ id: uuid(), kind: 'sets', lines: parseRoutine(text) });
  };

  return (
    <Frame title={`${minutes}-minute finisher`}>
      <div className="space-y-2.5">
        <Segmented size="sm" label="Length" value={minutes} onChange={setMinutes} options={[{ value: '10', label: '10 min' }, { value: '15', label: '15 min' }, { value: '20', label: '20 min' }]} />
        <Segmented size="sm" label="Format" value={style} onChange={setStyle} options={[{ value: 'emom', label: 'EMOM', tip: 'Every minute on the minute' }, { value: 'amrap', label: 'AMRAP', tip: 'As many rounds as possible' }, { value: 'intervals', label: '40 / 20', tip: '40 s work, 20 s rest' }]} />
        <Segmented
          size="sm"
          label="Focus"
          value={focus}
          onChange={setFocus}
          options={[
            { value: 'auto', label: 'Auto' },
            { value: 'full', label: 'Full' },
            { value: 'upper', label: 'Upper' },
            { value: 'lower', label: 'Lower' },
            { value: 'core', label: 'Core' },
          ]}
        />
      </div>

      <p className="mt-3 text-[12.5px] text-ink-2">
        {style === 'emom' ? (
          <>
            One move per minute · <span className="num font-semibold text-ink">{rounds}</span> rounds
          </>
        ) : style === 'amrap' ? (
          <>
            Cycle all four for <span className="num font-semibold text-ink">{total}</span> min
          </>
        ) : (
          <>
            40 s on, 20 s off · <span className="num font-semibold text-ink">{rounds}</span> rounds
          </>
        )}
        {focus === 'auto' && least.length > 0 ? (
          <>
            {' '}
            · least trained: <span className="capitalize">{least.join(', ')}</span>
          </>
        ) : null}
      </p>

      <ol className="mt-3 divide-y divide-line rounded-2xl border border-line">
        {moves.map((m, i) => (
          <li key={m.name} className="flex items-center gap-3 px-3 py-2.5">
            <span className="num w-4 shrink-0 text-[12px] text-ink-3">{i + 1}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13.5px] font-semibold text-ink">{m.name === 'Farmer carry (metres)' ? 'Farmer carry' : m.name}</span>
              <span className="block truncate text-[12px] capitalize text-ink-3">{m.hits.join(' · ')}</span>
            </span>
            <span className="num shrink-0 text-[14px] font-medium text-ink">{style === 'intervals' ? '40 s' : m.name === 'Farmer carry (metres)' ? (units.distance_unit === 'mi' ? '44 yd' : '40 m') : `× ${m.reps}`}</span>
          </li>
        ))}
      </ol>

      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className="btn btn-primary btn-sm" onClick={stage}>
          <ListPlus size={14} /> Preview as sets
        </button>
        <button type="button" className="btn btn-sm" onClick={() => setShuffle((n) => n + 1)}>
          <Shuffle size={14} /> Shuffle
        </button>
      </div>
    </Frame>
  );
}

// ─────────────────────────────────────────────────────────────── Hype or roast my week

type Mood = 'hype' | 'roast';

/** Playful weekly read-out built only from the user's own numbers. The roast teases the data, never the person. */
export function WeekRecap({ seed }: { seed: string }) {
  const units = useUnits();
  const [mood, setMood] = useState<Mood>(seed === 'roast' ? 'roast' : 'hype');
  const week = useApi('progress:7', (s) => api.progress.overview(7, s));
  const w = week.data;

  const lines = useMemo(() => {
    if (!w) return [];
    const out: string[] = [];
    const t = w.training;
    const n = w.nutrition;
    const logged = n.days_complete + n.days_partial;
    const reportedRate = w.weight.rate_per_week?.value;
    const rateKg = reportedRate == null ? null : displayToKg(reportedRate, w.weight.unit === 'lb' ? 'lb' : 'kg');
    const weighIns = w.weight.observations.length;
    const pianos = t.total_volume_kg / 480;
    if (mood === 'hype') {
      if (t.sessions_completed > 0) out.push(`${fmt(t.sessions_completed)} session${t.sessions_completed === 1 ? '' : 's'} and ${fmt(t.total_sets)} sets. You showed up, repeatedly, on purpose.`);
      if (t.total_volume_kg > 0) out.push(`${formatVolume(t.total_volume_kg, units)} moved: about ${fmt(pianos, 1)} grand piano${pianos >= 1.5 ? 's' : ''}, lifted in instalments.`);
      if (t.prs.length > 0) out.push(`${fmt(t.prs.length)} personal record${t.prs.length === 1 ? '' : 's'}. The old you just got out-lifted.`);
      if (logged > 0) out.push(`${fmt(logged)} of ${fmt(n.days_in_range)} days in the diary. That's the data that makes every estimate here sharper.`);
      if (n.target_adherence_pct !== null) out.push(`${fmt(n.target_adherence_pct)}% on target. Consistency, not perfection, and you have it.`);
      if (weighIns >= 3) out.push(`${fmt(weighIns)} weigh-ins: enough for a real trend instead of a guess.`);
      if (out.length === 0) out.push('A quiet week on record. Rest is part of the plan, and the rotation is right where you left it.');
    } else {
      if (t.sessions_completed === 0) out.push('Zero sessions logged. The barbell has filed a missing-person report.');
      else if (t.sessions_planned !== null && t.sessions_completed < t.sessions_planned) out.push(`${fmt(t.sessions_completed)} of ${fmt(t.sessions_planned)} planned sessions. The plan was ambitious; the calendar was undefeated.`);
      if (t.sessions_completed > 0 && t.prs.length === 0) out.push('No PRs this week. Gravity remains reigning champion, for now.');
      const blank = n.days_in_range - logged;
      if (blank > 0) out.push(`${fmt(blank)} day${blank === 1 ? '' : 's'} with no diary. Not zero calories, just a mystery novel with the pages missing.`);
      if (n.target_adherence_pct !== null && n.target_adherence_pct < 70) out.push(`${fmt(n.target_adherence_pct)}% on target. The targets are being treated as loose suggestions.`);
      if (weighIns < 3) out.push(`${fmt(weighIns)} weigh-in${weighIns === 1 ? '' : 's'}. The trend line is doing its best with almost nothing to go on.`);
      if (rateKg !== null && Math.abs(rateKg) < 0.05) out.push(`Trend weight moved ${fmt(weightDeltaValue(rateKg, units)!, 2)} ${weightDeltaUnit(units)}/wk. Impressively, suspiciously stable.`);
      if (out.length === 0) out.push("Sessions done, diary kept, scale consulted. There's nothing here to roast. Annoying, frankly.");
    }
    return out;
  }, [w, mood, units]);

  return (
    <Frame title={mood === 'hype' ? 'Hype reel' : 'Gentle roast'}>
      <Segmented
        size="sm"
        label="Mood"
        value={mood}
        onChange={setMood}
        tone="accent"
        options={[
          { value: 'hype', label: 'Hype' },
          { value: 'roast', label: 'Roast' },
        ]}
      />
      {week.initial ? (
        <Skeleton className="mt-3 h-24 w-full" />
      ) : week.error && !w ? (
        <div className="mt-3">
          <LoadError error={week.error} what="your week" onRetry={week.reload} compact />
        </div>
      ) : w ? (
        <>
          <ul className="mt-3 space-y-2">
            {lines.map((line, i) => (
              <li key={`${mood}-${i}`} className="animate-enter flex gap-2.5 text-[13.5px] leading-snug text-ink" style={{ animationDelay: `${i * 60}ms` }}>
                <ChevronRight size={14} strokeWidth={2.2} className="mt-[3px] shrink-0 text-accent-ink" aria-hidden />
                <span className="min-w-0">{line}</span>
              </li>
            ))}
          </ul>
          <dl className="mt-3.5 grid grid-cols-2 gap-x-2 gap-y-3 border-t border-line pt-3 text-center sm:grid-cols-4">
            <Stat label="Sessions" value={<Num value={w.training.sessions_completed} />} />
            <Stat label="Sets" value={<Num value={w.training.total_sets} />} />
            <Stat label="PRs" value={<Num value={w.training.prs.length} />} />
            <Stat label="Days logged" value={<Num value={w.nutrition.days_complete + w.nutrition.days_partial} />} />
          </dl>
        </>
      ) : null}
    </Frame>
  );
}

function Stat({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <dd className="text-[19px] font-medium text-ink">{value}</dd>
      <dt className="eyebrow mt-0.5 !text-[12px]">{label}</dt>
    </div>
  );
}
