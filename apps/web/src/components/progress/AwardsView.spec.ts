import { computeGamificationSummary } from '@cadence/domain';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ProgressPage from '../../app/(app)/progress/page';

const state = vi.hoisted(() => ({ awards: 'ready' as 'ready' | 'loading' | 'error' }));
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams('tab=awards'),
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
  beforeEach(() => vi.stubGlobal('React', React));
  afterEach(() => vi.unstubAllGlobals());

  it('opens the cabinet independently of progress data and hides the link to itself', () => {
    state.awards = 'ready';
    const html = renderToStaticMarkup(createElement(ProgressPage));
    expect(html).toContain('Tide Companion');
    expect(html).toContain('Monthly Challenges');
    expect(html).toContain('Trophy Cabinet');
    expect(html).not.toContain('href="/progress?tab=awards"');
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
