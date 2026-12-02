import { describe, expect, it } from 'vitest';
import { partialTip, splitWorkoutTitle } from './format';

describe('splitWorkoutTitle', () => {
  it('splits week + weekday prefixes across em-dash, en-dash, hyphen, colon, and middle-dot separators', () => {
    expect(splitWorkoutTitle('Week 1 Wednesday — Upper A')).toEqual({
      schedule: 'Week 1 Wednesday',
      title: 'Upper A',
      full: 'Week 1 Wednesday · Upper A',
    });

    expect(splitWorkoutTitle('Week 1 Friday - Upper B + Posterior Chain')).toEqual({
      schedule: 'Week 1 Friday',
      title: 'Upper B + Posterior Chain',
      full: 'Week 1 Friday · Upper B + Posterior Chain',
    });

    expect(splitWorkoutTitle('Week 2 Monday – Lower A')).toEqual({
      schedule: 'Week 2 Monday',
      title: 'Lower A',
      full: 'Week 2 Monday · Lower A',
    });

    expect(splitWorkoutTitle('Week 1 Wednesday: Upper A')).toEqual({
      schedule: 'Week 1 Wednesday',
      title: 'Upper A',
      full: 'Week 1 Wednesday · Upper A',
    });

    expect(splitWorkoutTitle('Week 1 Wednesday · Upper A')).toEqual({
      schedule: 'Week 1 Wednesday',
      title: 'Upper A',
      full: 'Week 1 Wednesday · Upper A',
    });
  });

  it('splits Day, Session, and standalone weekday prefixes', () => {
    expect(splitWorkoutTitle('Day 2: Lower A')).toEqual({
      schedule: 'Day 2',
      title: 'Lower A',
      full: 'Day 2 · Lower A',
    });

    expect(splitWorkoutTitle('Mon: Push')).toEqual({
      schedule: 'Mon',
      title: 'Push',
      full: 'Mon · Push',
    });

    expect(splitWorkoutTitle('Thursday — Pull + Arms')).toEqual({
      schedule: 'Thursday',
      title: 'Pull + Arms',
      full: 'Thursday · Pull + Arms',
    });

    expect(splitWorkoutTitle('Session 3 - Full Body')).toEqual({
      schedule: 'Session 3',
      title: 'Full Body',
      full: 'Session 3 · Full Body',
    });
  });

  it('replaces em-dashes in non-schedule titles so no ugly em-dash ever renders', () => {
    expect(splitWorkoutTitle('Push — Chest & Triceps')).toEqual({
      schedule: null,
      title: 'Push · Chest & Triceps',
      full: 'Push · Chest & Triceps',
    });

    expect(splitWorkoutTitle('Week 1 Wednesday — Push — Chest & Triceps')).toEqual({
      schedule: 'Week 1 Wednesday',
      title: 'Push · Chest & Triceps',
      full: 'Week 1 Wednesday · Push · Chest & Triceps',
    });
  });

  it('leaves plain workout titles and hyphenated exercise names intact', () => {
    expect(splitWorkoutTitle('Upper A')).toEqual({
      schedule: null,
      title: 'Upper A',
      full: 'Upper A',
    });

    expect(splitWorkoutTitle('Push')).toEqual({
      schedule: null,
      title: 'Push',
      full: 'Push',
    });

    expect(splitWorkoutTitle('Open session')).toEqual({
      schedule: null,
      title: 'Open session',
      full: 'Open session',
    });

    expect(splitWorkoutTitle('Pull-Up & Dip Focus')).toEqual({
      schedule: null,
      title: 'Pull-Up & Dip Focus',
      full: 'Pull-Up & Dip Focus',
    });

    expect(splitWorkoutTitle('  ')).toEqual({
      schedule: null,
      title: '',
      full: '',
    });
  });
});

describe('partialTip', () => {
  it('avoids em-dashes in fallback lower-bound tooltips', () => {
    expect(partialTip(2, 3)).toBe('2/3 items reported (lower bound)');
    expect(partialTip(0, 0)).toBe('Lower bound: some items unreported');
  });
});
