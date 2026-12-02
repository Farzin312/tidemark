import { playSound } from '../../lib/client/sound';
import { celebrate } from '../ui/Celebrate';

/** One acknowledgement per successful write, including batches and offline saves. */
export function acknowledgeSets(recordCount: number, detail?: string): void {
  if (recordCount > 0) celebrate({ tone: 'pr', label: 'New PR!', detail });
  else playSound('tap');
}
