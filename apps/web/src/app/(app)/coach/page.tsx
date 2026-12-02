'use client';

import { Plus } from 'lucide-react';
import { useEffect } from 'react';
import { AutoLogToggle } from '../../../components/coach/AutoLogToggle';
import { EngineBadge } from '../../../components/coach/Cards';
import { CoachComposer } from '../../../components/coach/CoachComposer';
import { useCoach } from '../../../components/coach/CoachProvider';
import { CoachEmptyState, CoachStarters, CoachThread, useCoachToday } from '../../../components/coach/CoachThread';
import { cx } from '../../../components/ui/kit';

/**
 * The full-canvas Coach: one centred column, a minimal status strip, the frameless thread, and the composer
 * pinned above the mobile tab bar. The shell hides the floating orb and drawer on this route.
 */
export default function CoachPage() {
  const { thread, engine, clear, setOpen, focusRef } = useCoach();
  const empty = thread.length === 0;
  const context = useCoachToday(empty);

  // While this page is showing, the Coach counts as open: replies are never "unread" and ⌘K focuses the composer.
  // On touch screens the arrival focus is skipped so the keyboard does not cover the page uninvited.
  useEffect(() => {
    let timer = 0;
    if (window.matchMedia('(hover: none)').matches) {
      const focus = focusRef.current;
      focusRef.current = null;
      setOpen(true);
      timer = window.setTimeout(() => {
        if (focusRef.current === null) focusRef.current = focus;
      }, 150);
    } else {
      setOpen(true);
    }
    return () => {
      window.clearTimeout(timer);
      setOpen(false);
    };
  }, [setOpen, focusRef]);

  return (
    <div className={cx(
      'mx-auto flex w-full max-w-[740px] flex-col pb-[calc(4rem+env(safe-area-inset-bottom))] md:pb-0',
      empty
        ? 'min-h-[calc(100dvh_-_4.3125rem_-_env(safe-area-inset-top))] md:min-h-[calc(100dvh_-_4.8125rem_-_env(safe-area-inset-top))]'
        : 'h-[calc(100dvh_-_4.3125rem_-_env(safe-area-inset-top))] md:h-[calc(100dvh_-_4.8125rem_-_env(safe-area-inset-top))]',
    )}>
      <header className="flex min-h-11 shrink-0 items-center gap-2 border-b border-line/70 pb-2">
        <h1 className="text-[17px] font-semibold tracking-[-0.015em] text-ink">Coach</h1>
        <div className="min-w-0 max-w-[9rem]">
          <EngineBadge engine={engine} />
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <AutoLogToggle compact className="max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11" />
          {!empty ? (
            <button type="button" className="btn btn-quiet btn-sm shrink-0" onClick={clear} title="Start a new conversation" aria-label="New chat">
              <Plus size={14} aria-hidden /> <span className="hidden min-[360px]:inline">New chat</span>
            </button>
          ) : null}
        </div>
      </header>

      <div className={cx('flex min-h-0 flex-1 flex-col items-center', empty && 'justify-center gap-4 py-6')}>
        {empty ? (
          <CoachEmptyState variant="page" context={context} />
        ) : (
          <div className="scroll-quiet min-h-0 w-full flex-1 overflow-y-auto overscroll-contain">
            <CoachThread className="mx-auto w-full max-w-[680px] pb-6 pt-4" />
          </div>
        )}
        <div className={cx('w-full shrink-0', empty ? 'max-w-[680px]' : 'sticky bottom-0 z-20 border-t border-line bg-bg pb-3 pt-3 md:pb-5')}>
          <CoachComposer variant="page" menuPlacement={empty ? 'down' : 'up'} className="mx-auto max-w-[680px]" />
        </div>
        {empty ? <CoachStarters /> : null}
      </div>
    </div>
  );
}
