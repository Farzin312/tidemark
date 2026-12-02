'use client';

import { Eraser, Maximize2, PanelRightClose, PanelRightOpen, X } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { TideAvatar } from '../mascot/TideMascot';
import { IconCoach } from '../ui/CadenceIcons';
import { cx } from '../ui/kit';
import { AutoLogToggle } from './AutoLogToggle';
import { EngineBadge } from './Cards';
import { CoachComposer } from './CoachComposer';
import { useCoach } from './CoachProvider';
import { CoachEmptyState, CoachStarters, CoachThread, useCoachToday } from './CoachThread';

export function CoachDrawer() {
  const { open, setOpen, thread, engine, clear, docked, setDocked } = useCoach();
  const context = useCoachToday(open);
  const close = () => setOpen(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, setOpen]);

  // Mount on first use. Hiding the landmark on close preserves drafts and reviewed cards.
  const [visited, setVisited] = useState(false);
  useEffect(() => {
    if (open) setVisited(true);
  }, [open]);
  if (!open && !visited) return null;
  const empty = thread.length === 0;
  const tide = context.data?.gamification?.mascot;

  return (
    <>
      {open ? <button type="button" aria-label="Close coach" tabIndex={-1} className={cx('fade-in fixed inset-0 z-[55] cursor-default', docked ? 'xl:hidden' : '')} style={{ background: 'var(--scrim)' }} onClick={close} /> : null}
      <aside
        aria-label="Tidemark AI Coach"
        hidden={!open}
        className={cx(
          'fixed inset-y-0 right-0 z-[60] w-full flex-col border-l border-line bg-bg sm:max-w-[460px] lg:max-w-[500px] xl:max-w-[440px] 2xl:max-w-[500px]',
          open ? 'flex' : 'hidden',
        )}
        style={{ boxShadow: open ? 'var(--shadow-sheet)' : 'none' }}
      >
        <header className="flex shrink-0 items-center gap-2 border-b border-line/80 px-3 pb-2 pt-[max(0.5rem,env(safe-area-inset-top))]">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <div className="flex shrink-0 items-center gap-1.5">
              {context.mascotOn ? (
                <TideAvatar stage={tide?.stage} mood={tide?.mood} size={24} />
              ) : (
                <IconCoach size={20} tone="accent" />
              )}
              <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-ink">Coach</h2>
            </div>
            {!engine.loading ? (
              <div className="flex min-w-0 overflow-hidden">
                <EngineBadge engine={engine} />
              </div>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            <AutoLogToggle compact className="mr-0.5 shrink-0 max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11" />
            <Link href="/coach" onClick={close} className="btn btn-quiet btn-icon btn-sm shrink-0" title="Expand Coach" aria-label="Expand Coach">
              <Maximize2 size={15} />
            </Link>
            {!empty ? (
              <button type="button" className="btn btn-quiet btn-icon btn-sm shrink-0" onClick={clear} title="Clear thread" aria-label="Clear thread">
                <Eraser size={15} />
              </button>
            ) : null}
            <button
              type="button"
              className="btn btn-quiet btn-icon btn-sm hidden shrink-0 xl:inline-flex"
              onClick={() => setDocked(!docked)}
              aria-pressed={docked}
              title={docked ? 'Undock Coach' : 'Dock Coach'}
              aria-label={docked ? 'Undock Coach' : 'Dock Coach'}
            >
              {docked ? <PanelRightClose size={16} /> : <PanelRightOpen size={16} />}
            </button>
            <button type="button" className="btn btn-quiet btn-icon btn-sm shrink-0" onClick={close} title="Close Coach" aria-label="Close Coach">
              <X size={18} />
            </button>
          </div>
        </header>

        <div className="scroll-quiet min-h-0 flex-1 overflow-y-auto overscroll-contain px-4">
          {empty ? (
            <div className="flex min-h-full flex-col justify-center gap-5 py-4">
              <CoachEmptyState compact context={context} />
              <CoachStarters compact onNavigate={close} />
            </div>
          ) : <CoachThread onNavigate={close} className="pb-6 pt-4" />}
        </div>

        <div className="shrink-0 border-t border-line/80 bg-bg px-4 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] pt-3">
          <CoachComposer variant="drawer" />
        </div>
      </aside>
    </>
  );
}

/**
 * The Coach capsule. Phones: a calm 48px pill above the tab bar. Desktop: the top-bar command pill and ⌘K
 * already open the Coach, so the capsule only appears when there is something waiting for you.
 */
export function CoachOrb() {
  const { open, setOpen, unread, needsYou, busy } = useCoach();
  if (open) return null;
  const waiting = needsYou || busy || unread > 0;
  return (
    <button
      type="button"
      onClick={() => setOpen(true)}
      data-attn={needsYou || busy}
      aria-label={`Open Coach${unread > 0 ? `, ${unread} new` : ''}${needsYou ? ', needs your confirmation' : ''}`}
      title="Coach  ⌘K"
      className={cx('orb fixed bottom-[calc(env(safe-area-inset-bottom)+70px)] right-4 z-[45] md:bottom-6 md:right-6', !waiting && 'md:hidden')}
    >
      <IconCoach size={22} tone="accent" />
      {needsYou || unread > 0 ? (
        <span className={cx('num absolute -right-1 -top-1 grid h-5 min-w-5 place-items-center rounded-full border-2 border-bg px-1 text-[12px] font-bold', needsYou ? 'bg-ink text-bg' : 'bg-accent text-on-accent')}>
          {needsYou ? '!' : unread}
        </span>
      ) : null}
    </button>
  );
}
