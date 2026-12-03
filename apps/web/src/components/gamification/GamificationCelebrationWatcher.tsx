'use client';

import { MASCOT_UNLOCKS } from '@cadence/domain';
import { useEffect } from 'react';
import { api, DATA_EVENT, type GamificationSummaryDto } from '../../lib/client/api';
import { celebrate, type CelebrateOptions } from '../ui/Celebrate';

const RINGS = { fuel: 'Fuel', protein: 'Protein', move: 'Move', hydrate: 'Hydration' } as const;
const TIERS = ['locked', 'bronze', 'silver', 'gold', 'obsidian'] as const;

function milestones(summary: GamificationSummaryDto) {
  const earned = new Map<string, CelebrateOptions>();
  for (const quest of summary.daily_quests) {
    if (quest.completed) earned.set(quest.id, { tone: 'quest', label: quest.title, detail: 'Daily quest complete' });
  }
  if (summary.daily_combo_completed) earned.set('combo', { tone: 'combo', detail: `+50 XP × ${summary.streak_multiplier} streak multiplier` });
  for (const id of Object.keys(RINGS) as (keyof typeof RINGS)[]) {
    if (summary.rings[id].closed) earned.set('ring:' + id, { tone: 'ring', detail: RINGS[id] });
  }
  for (const item of MASCOT_UNLOCKS) {
    if (summary.unlocks.unlocked_ids.includes(item.id)) earned.set(item.id, { tone: 'costume', detail: item.label });
  }
  earned.set('level:' + summary.level.level, { tone: 'level_up', detail: `Level ${summary.level.level} · ${summary.level.rank_title}` });
  for (const medal of summary.medals) {
    if (medal.tier !== 'locked') earned.set(`medal:${medal.id}:${medal.tier}`, {
      tone: 'medal', medalId: medal.id, medalTier: medal.tier,
      detail: `${medal.id.replaceAll('_', ' ')} · ${medal.tier}`,
    });
  }
  return earned;
}

interface WatcherProps {
  userId: string;
  onSummary: (summary: GamificationSummaryDto | null) => void;
}

export function subscribeGamification({ userId, onSummary }: WatcherProps) {
  let timer: number | undefined;
  let controller: AbortController | undefined;
  let day = '';
  let seen = new Set<string>();

  async function refresh() {
    controller?.abort();
    const current = new AbortController();
    controller = current;
    try {
      const summary = await api.gamification.get(current.signal);
      if (current.signal.aborted) return;
      const key = `cadence.gamification.seen.v1.${summary.as_of_date}`;
      const baseline = day !== summary.as_of_date;
      if (baseline) seen = new Set();
      day = summary.as_of_date;
      try {
        const saved = JSON.parse(localStorage.getItem(key) ?? 'null');
        if (saved?.userId === userId && Array.isArray(saved.seen)) {
          for (const id of saved.seen) if (typeof id === 'string') seen.add(id);
        }
      } catch { /* Use the in-memory snapshot when storage is unavailable. */ }
      for (const [id, options] of milestones(summary)) {
        if (!baseline && !seen.has(id)) celebrate(options);
        seen.add(id);
      }
      // Remember lower ranks too: undoing an activity must never celebrate a demotion.
      for (let level = 1; level < summary.level.level; level++) seen.add('level:' + level);
      for (const medal of summary.medals) {
        for (const tier of TIERS.slice(1, TIERS.indexOf(medal.tier))) seen.add(`medal:${medal.id}:${tier}`);
      }
      try { localStorage.setItem(key, JSON.stringify({ userId, seen: [...seen] })); } catch { /* Private browsing. */ }
      onSummary(summary);
    } catch {
      if (!current.signal.aborted && !day) onSummary(null);
    }
  }
  const schedule = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void refresh(), 300);
  };
  void refresh();
  window.addEventListener(DATA_EVENT, schedule);
  window.addEventListener('online', schedule);
  return () => {
    controller?.abort();
    window.clearTimeout(timer);
    window.removeEventListener(DATA_EVENT, schedule);
    window.removeEventListener('online', schedule);
  };
}

export function GamificationCelebrationWatcher({ userId, onSummary }: WatcherProps) {
  useEffect(() => subscribeGamification({ userId, onSummary }), [userId, onSummary]);
  return null;
}
