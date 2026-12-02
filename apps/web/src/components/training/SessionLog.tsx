'use client';

import { Trash2 } from 'lucide-react';
import { fmtTrim } from '../../lib/client/format';
import type { LoadUnit } from '../../lib/client/units';
import { PR_LABEL, PrMedal } from '../ui/CadenceIcons';
import { cx } from '../ui/kit';
import { kgText, setLoadText, setQuantityText, sideOf, TYPE_LABEL, type BlockDto, type SetDto } from './live';
import { SetEditor } from './SetEditor';

/** Which logged set has its inline editor open, and on which surface (the set table or this log). */
export interface EditingSet {
  id: string;
  where: 'table' | 'log';
}

/** `Working · RPE 8 · Left`: the quiet meta beside a logged set. */
export function setMeta(s: SetDto): string {
  const side = sideOf(s.notes);
  return [TYPE_LABEL[s.set_type] ?? s.set_type, s.rir !== null ? `RPE ${fmtTrim(10 - s.rir, 1)}` : null, side === 'left' ? 'Left' : side === 'right' ? 'Right' : null].filter(Boolean).join(' · ');
}

/**
 * Everything logged in this session, by exercise, newest block last. Tap an exercise to make it the active
 * logger; tap a set to edit it in place; the bin removes one set (with Undo in the toast).
 */
export function SessionLog({
  sessionId,
  blocks,
  unit,
  activeBlocks,
  flash,
  editing,
  onEditing,
  onSelect,
  onRemove,
}: {
  sessionId: string;
  blocks: readonly BlockDto[];
  unit: LoadUnit;
  activeBlocks: readonly BlockDto[];
  flash: ReadonlySet<string>;
  editing: EditingSet | null;
  onEditing: (next: EditingSet | null) => void;
  onSelect: (block: BlockDto) => void;
  onRemove: (set: SetDto, block: BlockDto) => Promise<boolean>;
}) {
  if (blocks.length === 0) {
    return <p className="border-t border-line py-5 text-[13.5px] leading-relaxed text-ink-3">No sets yet. Log your first set and it lands here.</p>;
  }
  return (
    <div className="flex flex-col gap-5">
      {blocks.map((block) => {
        const active = activeBlocks.includes(block);
        return (
          <section key={`${block.block_index}-${block.exercise_id}`} className="min-w-0" aria-label={block.exercise_name}>
            <button
              type="button"
              className={cx('flex min-h-[44px] w-full items-center justify-between gap-2 border-t py-1.5 text-left', active ? 'border-accent bg-accent-soft px-2' : 'border-line px-2')}
              aria-pressed={active}
              title={active ? 'This exercise is in the logger' : 'Log more sets of this exercise'}
              onClick={() => onSelect(block)}
            >
              <span className="min-w-0">
                <span className="block truncate text-[14.5px] font-semibold text-ink">{block.exercise_name}</span>
                {block.variant_name && block.variant_name.toLowerCase() !== block.exercise_name.toLowerCase() ? <span className="block truncate text-[12px] text-ink-3">{block.variant_name}</span> : null}
              </span>
              <span className="num shrink-0 text-[12px] text-ink-3">
                {block.sets.length} set{block.sets.length === 1 ? '' : 's'}
              </span>
            </button>
            <ol className="divide-y divide-line border-t border-line">
              {block.sets.map((s, i) => {
                const pr = flash.has(s.id);
                const open = editing?.id === s.id && editing.where === 'log';
                return (
                  <li key={s.id} className={cx(pr && 'animate-enter bg-gold/10')}>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        className="flex min-h-[44px] min-w-0 flex-1 items-center gap-2.5 py-1 text-left"
                        aria-expanded={open}
                        title={open ? 'Close the editor' : 'Edit this set'}
                        onClick={() => onEditing(open ? null : { id: s.id, where: 'log' })}
                      >
                        <span className="num w-5 shrink-0 text-[12px] text-ink-3">{i + 1}</span>
                        <span className="min-w-0 flex-1">
                          <span className="num block truncate text-[14.5px] font-semibold text-ink">
                            {setLoadText(s, unit)} × {setQuantityText(s)}
                          </span>
                          <span className="block truncate text-[11.5px] text-ink-3">{setMeta(s)}</span>
                        </span>
                        {s.pr_flags.map((f) => (
                          <span key={f} title={`Personal record: ${PR_LABEL[f]}`} className="shrink-0">
                            <PrMedal flag={f} size={18} />
                          </span>
                        ))}
                        <span className="num shrink-0 text-[12px] text-ink-2" title={s.e1rm_kg !== null ? 'Estimated one-rep max (Epley)' : 'No e1RM for this set'}>
                          {s.e1rm_kg !== null ? `~${kgText(s.e1rm_kg, unit)}` : '—'}
                        </span>
                        <span className="sr-only">{open ? 'Close editor' : 'Edit set'}</span>
                      </button>
                      <button type="button" className="btn btn-quiet btn-icon btn-sm shrink-0" aria-label={`Remove set ${i + 1} of ${block.exercise_name}`} onClick={() => void onRemove(s, block)}>
                        <Trash2 size={14} />
                      </button>
                    </div>
                    {open ? <SetEditor key={s.id} sessionId={sessionId} set={s} exerciseName={block.exercise_name} unit={unit} onClose={() => onEditing(null)} onDelete={() => onRemove(s, block)} /> : null}
                  </li>
                );
              })}
            </ol>
          </section>
        );
      })}
    </div>
  );
}
