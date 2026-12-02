import { afterEach, expect, it, vi } from 'vitest';
import { playSound } from '../../lib/client/sound';
import { celebrate } from '../ui/Celebrate';
import { acknowledgeSets } from './setFeedback';

vi.mock('../../lib/client/sound', () => ({ playSound: vi.fn() }));
vi.mock('../ui/Celebrate', () => ({ celebrate: vi.fn() }));
afterEach(() => vi.clearAllMocks());

it('acknowledges an ordinary set or an offline save with a single tap', () => {
  acknowledgeSets(0);
  expect(playSound).toHaveBeenCalledExactlyOnceWith('tap');
  expect(celebrate).not.toHaveBeenCalled();
});

it('plays one PR celebration for a batch containing multiple records', () => {
  acknowledgeSets(2, 'Bench press');
  expect(celebrate).toHaveBeenCalledExactlyOnceWith({ tone: 'pr', label: 'New PR!', detail: 'Bench press' });
  expect(playSound).not.toHaveBeenCalled();
});
