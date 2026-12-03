import { GamificationSummaryDto } from '@cadence/contracts';
import { computeGamificationSummary, MASCOT_COSTUMES } from '@cadence/domain';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, notifyDataChanged } from '../../lib/client/api';
import { subscribeGamification } from '../gamification/GamificationCelebrationWatcher';
import { celebrate, subscribeCelebrations } from '../ui/Celebrate';
import { TideCompanionCard } from '../gamification/TideCompanionCard';
import { tideArtPath, tideAvatarPath, tideCostumeThumbPath, tidePose } from '../mascot/TideMascot';
import ProgressPage from '../../app/(app)/progress/page';

const state = vi.hoisted(() => ({ search: 'tab=awards', awards: 'ready' as 'ready' | 'loading' | 'error' }));
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(state.search),
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock('../coach/CoachProvider', () => ({ useCoach: () => ({}) }));
vi.mock('../../lib/client/hooks', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../lib/client/hooks')>(),
  useApi: (key: string | null) => {
    if (key === 'gamification' && state.awards === 'ready') {
      return { initial: false, data: computeGamificationSummary({ today: '2026-12-01' }) };
    }
    const loading = key === 'gamification' && state.awards === 'loading';
    return { initial: loading, loading, data: null, error: loading ? null : new Error('Unavailable'), reload: vi.fn() };
  },
}));

describe('Progress awards deep link', () => {
  beforeEach(() => {
    vi.stubGlobal('React', React);
    state.search = 'tab=awards';
    state.awards = 'ready';
  });
  afterEach(() => vi.unstubAllGlobals());

  it('opens the cabinet independently of progress data and hides the link to itself', () => {
    state.awards = 'ready';
    const html = renderToStaticMarkup(createElement(ProgressPage));
    expect(html).toContain('Tide Companion');
    expect(html).toContain('Quests &amp; Path');
    expect(html).toContain('Wardrobe');
    expect(html).toContain('Daily Combo Bonus');
    expect(html).toContain('Monthly Challenges');
    expect(html).toContain('Trophy Cabinet');
    expect(html).not.toContain('href="/progress?tab=awards"');
  });

  it.each([
    ['wardrobe', 'Costume wardrobe'],
    ['monthly', 'Repeatable monthly challenges'],
    ['trophies', 'Filter medals by category'],
  ])('opens only the requested %s panel', (section, content) => {
    state.search = `tab=awards&section=${section}`;
    const html = renderToStaticMarkup(createElement(ProgressPage));
    expect(html).toContain(content);
    expect(html).not.toContain('Daily Combo Bonus');
    for (const other of ['Costume wardrobe', 'Repeatable monthly challenges', 'Filter medals by category']) {
      if (other !== content) expect(html).not.toContain(other);
    }
  });

  it('shows every costume and all seven preview poses in the wardrobe', () => {
    state.search = 'tab=awards&section=wardrobe';
    const html = renderToStaticMarkup(createElement(ProgressPage));
    for (const costume of MASCOT_COSTUMES) expect(html).toContain(tideCostumeThumbPath(costume));
    for (const label of ['Stand', 'Train', 'Run', 'Fuel', 'Coach', 'Cheer', 'Flex']) expect(html).toContain(`>${label}</button>`);
    expect(html).toContain('Equipped · Starter Kit');
    expect(html).toContain('Lv 3 or Bronze Tide Rising');
  });

  it('shows playable quest destinations in the Today strip and leaves the rings to Awards', () => {
    const summary = GamificationSummaryDto.parse(computeGamificationSummary({ today: '2026-12-01' }));
    const html = renderToStaticMarkup(createElement(TideCompanionCard, { summary, variant: 'strip' }));
    expect(html).toContain('href="/nutrition"');
    expect(html).toContain('href="/training"');
    expect(html).toContain('href="/progress?tab=measurements"');
    expect(html).toContain('Wardrobe &amp; Awards');
    expect(html).not.toContain('Daily Tide Rings');
  });

  it('keeps the painted costume on standing and resolves action poses to their own art', () => {
    expect(tideArtPath('standing', 'girl', true, 'dojo_master')).toBe('/mascot/girl-costume-dojo_master.webp?v=3');
    expect(tideArtPath('running', 'boy', false, 'dojo_master')).toBe('/mascot/boy-running.png?v=3');
    expect(tideArtPath('avatar', 'boy', true)).toBe('/mascot/boy-avatar.webp?v=3');
    expect(tideAvatarPath('girl', false)).toBe('/mascot/girl-avatar.png?v=3');
    expect(tidePose('apex', 'idle', 'lean_mass')).toBe('celebrating');
    expect(tidePose('rookie', 'encouraging')).toBe('coaching');
    expect(tidePose('steady', 'idle', 'endurance')).toBe('running');
    expect(tidePose('forged', 'idle')).toBe('standing');
  });

  it('shows the awards loading state and offers a retry when its own request fails', () => {
    state.awards = 'loading';
    expect(renderToStaticMarkup(createElement(ProgressPage))).toContain('aria-busy="true"');
    state.awards = 'error';
    const html = renderToStaticMarkup(createElement(ProgressPage));
    expect(html).toContain('role="alert"');
    expect(html).toContain('Tide and your awards');
    expect(html).toContain('Retry');
  });
});

describe('automatic Awards celebrations', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout }));
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key), setItem: (key: string, value: string) => storage.set(key, value) });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('queues simultaneous milestones for 2.5 seconds each', () => {
    const show = vi.fn();
    const unsubscribe = subscribeCelebrations(show);
    try {
      for (const tone of ['quest', 'combo', 'costume'] as const) celebrate({ tone, sound: false });
      expect(show.mock.calls.map(([event]) => event?.tone)).toEqual(['quest']);
      vi.advanceTimersByTime(2499);
      expect(show).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(1);
      expect(show.mock.calls.at(-1)?.[0].tone).toBe('combo');
      vi.advanceTimersByTime(2500);
      expect(show.mock.calls.at(-1)?.[0].tone).toBe('costume');
      vi.advanceTimersByTime(2500);
      expect(show).toHaveBeenLastCalledWith(null);
    } finally { unsubscribe(); }
  });

  it('baselines on load, debounces writes and celebrates each new milestone only once', async () => {
    const base = GamificationSummaryDto.parse(computeGamificationSummary({ today: '2026-12-01' }));
    const next = structuredClone(base);
    next.daily_quests[0]!.completed = true;
    next.daily_combo_completed = true;
    next.rings.move.closed = true;
    next.unlocks.unlocked_ids.push('costume_streetwear');
    next.level.level++;
    next.medals[0]!.tier = 'bronze';
    const fetch = vi.spyOn(api.gamification, 'get').mockResolvedValueOnce(base).mockResolvedValue(next);
    const tones: string[] = [];
    window.addEventListener('cadence:celebrate', (event) => tones.push((event as CustomEvent).detail.tone));
    const props = { userId: 'owner', onSummary: vi.fn() };
    let stop = subscribeGamification(props);
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(tones).toEqual([]);
      expect(localStorage.getItem('cadence.gamification.seen.v1.2026-12-01')).toContain('owner');
      notifyDataChanged();
      notifyDataChanged();
      await vi.advanceTimersByTimeAsync(299);
      expect(fetch).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(tones).toEqual(['quest', 'combo', 'ring', 'costume', 'level_up', 'medal']);
      notifyDataChanged();
      await vi.advanceTimersByTimeAsync(300);
      expect(tones).toHaveLength(6);
      stop();
      stop = subscribeGamification(props);
      await vi.advanceTimersByTimeAsync(0);
      expect(tones).toHaveLength(6);
    } finally { stop(); }
  });
});
