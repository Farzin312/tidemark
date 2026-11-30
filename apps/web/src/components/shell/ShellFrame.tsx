'use client';

import { CloudOff, LayoutGrid, LogOut, Menu, Moon, RefreshCw, Rows3, Sun } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, ApiError, installOutbox, UNAUTH_EVENT, type SessionUser } from '../../lib/client/api';
import { useApi, useMounted, useOnline, useOutbox } from '../../lib/client/hooks';
import { outbox } from '../../lib/client/outbox';
import { setPrefs, usePrefs } from '../../lib/client/prefs';
import { CoachDrawer, CoachOrb } from '../coach/CoachDrawer';
import { CoachProvider, useCoach } from '../coach/CoachProvider';
import { CadenceMark, IconCardio, IconFuel, IconGoals, IconProgress, IconReceipts, IconSettings, IconSpark, IconToday, IconTrain, type CadenceIcon } from '../ui/CadenceIcons';
import { CelebrateLayer } from '../ui/Celebrate';
import { cx, Kbd, Sheet } from '../ui/kit';
import { ToastProvider, useToast } from '../ui/Toast';

interface NavItem {
  href: string;
  label: string;
  short: string;
  icon: CadenceIcon;
}

const NAV: NavItem[] = [
  { href: '/', label: 'Today', short: 'Today', icon: IconToday },
  { href: '/nutrition', label: 'Nutrition', short: 'Fuel', icon: IconFuel },
  { href: '/training', label: 'Training', short: 'Train', icon: IconTrain },
  { href: '/cardio', label: 'Cardio', short: 'Cardio', icon: IconCardio },
  { href: '/progress', label: 'Progress', short: 'Progress', icon: IconProgress },
  { href: '/goals', label: 'Goals', short: 'Goals', icon: IconGoals },
  { href: '/activity', label: 'Activity', short: 'Activity', icon: IconReceipts },
];
const TABS = [NAV[0]!, NAV[1]!, NAV[2]!, NAV[4]!];
const APP_PATHS = ['/nutrition', '/training', '/cardio', '/progress', '/goals', '/activity', '/settings'];

function isAppPath(pathname: string): boolean {
  return pathname === '/' || APP_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

// ─────────────────────────────────────────────────────────────── session

export interface SessionState {
  user: SessionUser | null;
  /** `unavailable` = the API did not answer; the interface still renders its instruments. */
  status: 'loading' | 'authed' | 'unavailable' | 'error';
  reload: () => void;
}

const SessionContext = createContext<SessionState>({ user: null, status: 'loading', reload: () => undefined });

export function useSession(): SessionState {
  return useContext(SessionContext);
}

/**
 * Root frame. Auth and OAuth pages render bare; every app route gets the persistent chrome —
 * navigation, the command pill, the outbox badge and the always-available Coach.
 */
export function ShellFrame({ children }: { children: ReactNode }) {
  const pathname = usePathname() ?? '/';
  if (!isAppPath(pathname)) return <ToastProvider>{children}</ToastProvider>;
  return (
    <ToastProvider>
      <AppChrome pathname={pathname}>{children}</AppChrome>
      <CelebrateLayer />
    </ToastProvider>
  );
}

function AppChrome({ pathname, children }: { pathname: string; children: ReactNode }) {
  const router = useRouter();
  const me = useApi('session', () => api.auth.me());
  const status: SessionState['status'] = me.data
    ? 'authed'
    : me.initial
      ? 'loading'
      : me.error instanceof ApiError && (me.error.unavailable || me.error.offline)
        ? 'unavailable'
        : 'error';

  // 401 anywhere → sign in, then come back.
  useEffect(() => {
    const onUnauth = () => router.replace(`/login?next=${encodeURIComponent(pathname)}`);
    window.addEventListener(UNAUTH_EVENT, onUnauth);
    return () => window.removeEventListener(UNAUTH_EVENT, onUnauth);
  }, [router, pathname]);

  // Offline outbox: replay on `online`, and on load if anything is waiting.
  useEffect(() => installOutbox(), []);

  // Installed-PWA shell cache. Registered in production builds only so HMR is never intercepted.
  useEffect(() => {
    if (process.env.NODE_ENV !== 'production' || !('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  }, []);

  return (
    <SessionContext.Provider value={{ user: me.data, status, reload: me.reload }}>
      <CoachProvider enabled={status === 'authed'}>
        <Chrome pathname={pathname} status={status}>
          {children}
        </Chrome>
      </CoachProvider>
    </SessionContext.Provider>
  );
}

function Chrome({ pathname, status, children }: { pathname: string; status: SessionState['status']; children: ReactNode }) {
  const coach = useCoach();
  const [moreOpen, setMoreOpen] = useState(false);
  const isActive = (href: string) => (href === '/' ? pathname === '/' : pathname.startsWith(href));

  return (
    <div className={cx('min-h-dvh md:pl-[232px]', coach.open && coach.docked && 'xl:pr-[460px]')}>
      {/* ── Desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-[232px] flex-col border-r border-line bg-bg md:flex">
        <Link href="/" className="flex items-baseline gap-2 px-6 pb-6 pt-7" aria-label="Tidemark — Today">
          <Wordmark />
        </Link>
        <nav aria-label="Primary" className="flex-1 px-3">
          <ul className="space-y-0.5">
            {NAV.map((item, i) => (
              <li key={item.href}>
                <Link
                  href={item.href}
                  aria-current={isActive(item.href) ? 'page' : undefined}
                  className={cx(
                    'group flex h-11 items-center gap-3 rounded-xl px-3 text-[14px] font-medium transition-colors',
                    isActive(item.href) ? 'bg-surface text-ink' : 'text-ink-2 hover:bg-surface/60 hover:text-ink',
                  )}
                >
                  <span className={cx('idx w-5', !isActive(item.href) && '!text-ink-3')}>{String(i + 1).padStart(2, '0')}</span>
                  <item.icon size={19} live={isActive(item.href)} />
                  {item.label}
                  {isActive(item.href) ? <span className="ml-auto h-1.5 w-1.5 rounded-full bg-accent" aria-hidden /> : null}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <div className="space-y-1 border-t border-line px-3 py-3">
          <Link
            href="/settings"
            aria-current={isActive('/settings') ? 'page' : undefined}
            className={cx('flex h-10 items-center gap-3 rounded-xl px-3 text-[13.5px] font-medium', isActive('/settings') ? 'bg-surface text-ink' : 'text-ink-2 hover:text-ink')}
          >
            <IconSettings size={18} /> Settings
          </Link>
          <UserFoot />
        </div>
      </aside>

      {/* ── Top bar */}
      <header className="safe-t sticky top-0 z-30 border-b border-line bg-bg/85 backdrop-blur-md">
        <div className="mx-auto flex h-[60px] max-w-[1180px] items-center gap-2.5 px-4 md:px-10">
          <Link href="/" className="mr-1 md:hidden" aria-label="Tidemark — Today">
            <Wordmark compact />
          </Link>
          <button
            type="button"
            onClick={() => coach.setOpen(true)}
            className="group flex h-10 min-w-0 flex-1 items-center gap-2.5 rounded-full border border-line-strong bg-elevated px-3.5 text-left text-[13.5px] text-ink-3 transition-colors hover:border-ink-3 md:max-w-[440px]"
            aria-label="Open the command bar"
          >
            <IconSpark size={17} className="shrink-0" />
            <span className="truncate">Log, ask, or correct…</span>
            <span className="ml-auto hidden shrink-0 items-center gap-1 sm:flex">
              <Kbd>⌘</Kbd>
              <Kbd>K</Kbd>
            </span>
          </button>
          <div className="ml-auto flex items-center gap-1.5">
            <SyncBadge />
            <ShellToggle />
            <ThemeToggle />
          </div>
        </div>
        {status === 'unavailable' ? (
          <p className="border-t border-dashed border-line-strong bg-surface px-4 py-1.5 text-center text-[12px] text-ink-2 md:px-10">
            This instance&apos;s API isn&apos;t answering, so saved data can&apos;t load. Calculators, plate math and planners still work on this device.
          </p>
        ) : null}
      </header>

      {/* ── Page */}
      <main id="main" className="mx-auto max-w-[1180px] px-4 pb-[calc(env(safe-area-inset-bottom)+110px)] pt-7 md:px-10 md:pb-24 md:pt-10">
        {children}
      </main>

      {/* ── Mobile tab bar */}
      <nav aria-label="Primary" className="safe-b fixed inset-x-0 bottom-0 z-40 border-t border-line bg-bg/92 backdrop-blur-md md:hidden">
        <ul className="mx-auto grid h-[62px] max-w-[520px] grid-cols-5">
          {TABS.map((item) => (
            <li key={item.href}>
              <Link href={item.href} aria-current={isActive(item.href) ? 'page' : undefined} className={cx('flex h-full flex-col items-center justify-center gap-1', isActive(item.href) ? 'text-ink' : 'text-ink-3')}>
                <item.icon size={23} tone={isActive(item.href) ? 'terracotta' : 'ink'} />
                <span className="text-[10.5px] font-semibold">{item.short}</span>
              </Link>
            </li>
          ))}
          <li>
            <button type="button" onClick={() => setMoreOpen(true)} className={cx('flex h-full w-full flex-col items-center justify-center gap-1', TABS.some((t) => isActive(t.href)) ? 'text-ink-3' : 'text-ink')}>
              <Menu size={20} strokeWidth={1.6} aria-hidden />
              <span className="text-[10.5px] font-semibold">More</span>
            </button>
          </li>
        </ul>
      </nav>

      <Sheet open={moreOpen} onClose={() => setMoreOpen(false)} title="Everything else" eyebrow="Tidemark" side="center" width={460}>
        <ul className="divide-y divide-line">
          {[...NAV.filter((n) => !TABS.includes(n)), { href: '/settings', label: 'Settings', short: 'Settings', icon: IconSettings }].map((item) => (
            <li key={item.href}>
              <Link href={item.href} onClick={() => setMoreOpen(false)} className="flex h-14 items-center gap-3 text-[16px] font-medium text-ink">
                <item.icon size={22} />
                {item.label}
              </Link>
            </li>
          ))}
        </ul>
      </Sheet>

      <CoachOrb />
      <CoachDrawer />
    </div>
  );
}

export function Wordmark({ compact = false }: { compact?: boolean }) {
  return (
    <span className="inline-flex items-baseline gap-1.5">
      <CadenceMark size={compact ? 20 : 23} className="translate-y-[4px] text-ink" />
      <span className={cx('display text-ink', compact ? 'text-[20px]' : 'text-[23px]')} style={{ letterSpacing: '-0.045em', fontWeight: 700 }}>
        Tidemark
      </span>
    </span>
  );
}

function UserFoot() {
  const { user, status } = useSession();
  const router = useRouter();
  const toast = useToast();
  const signOut = () => {
    api.auth
      .logout()
      .catch((error: unknown) => toast.fail("Couldn't sign out cleanly", error))
      .finally(() => router.replace('/login'));
  };
  return (
    <div className="flex items-center gap-2.5 rounded-xl px-3 py-2">
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-ink text-[12px] font-bold uppercase text-bg">
        {(user?.display_name ?? user?.email ?? '·').slice(0, 1)}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[12.5px] font-semibold text-ink">{user?.display_name ?? user?.email ?? (status === 'loading' ? 'Loading…' : 'Not signed in')}</p>
        <p className="truncate text-[11px] text-ink-3">{user?.is_demo ? 'Demo athlete' : status === 'unavailable' ? 'API not reachable' : 'Self-hosted instance'}</p>
      </div>
      {user ? (
        <button type="button" onClick={signOut} className="btn btn-quiet btn-icon btn-sm" aria-label="Sign out" title="Sign out">
          <LogOut size={14} />
        </button>
      ) : null}
    </div>
  );
}

/** `Synced` · `Offline · 3 queued` · `Syncing…` — the header badge from 05 §4.2. */
function SyncBadge() {
  const box = useOutbox();
  const online = useOnline();
  const mounted = useMounted();
  const toast = useToast();
  if (!mounted) return null;
  const queued = box.entries.length;
  if (online && queued === 0 && !box.syncing) return null;
  const label = box.syncing ? 'Syncing…' : !online ? (queued > 0 ? `Offline · ${queued} queued` : 'Offline') : `${queued} queued`;
  return (
    <button
      type="button"
      className="chip chip-dashed !h-8 !rounded-full !px-2.5"
      title={online ? 'Sync now' : 'Will sync when you reconnect'}
      disabled={box.syncing || !online}
      onClick={() => {
        void outbox.replay().then((r) => {
          if (r.sent > 0 || r.failed > 0) toast.push({ title: `${r.sent} synced${r.failed ? ` · ${r.failed} rejected` : ''}`, detail: r.remaining ? `${r.remaining} still queued` : 'Outbox is empty', tone: r.failed ? 'attn' : 'ok' });
        });
      }}
    >
      {box.syncing ? <RefreshCw size={12} className="animate-spin" aria-hidden /> : <CloudOff size={12} aria-hidden />}
      <span className="num">{label}</span>
    </button>
  );
}

export function ShellToggle() {
  const prefs = usePrefs();
  const chronicle = prefs.shell === 'chronicle';
  return (
    <div role="radiogroup" aria-label="Layout shell" className="hidden h-9 items-center rounded-full border border-line p-0.5 sm:inline-flex">
      {(
        [
          ['atelier', 'Atelier', LayoutGrid],
          ['chronicle', 'Chronicle', Rows3],
        ] as const
      ).map(([value, label, Icon]) => {
        const on = (value === 'chronicle') === chronicle;
        return (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => setPrefs({ shell: value })}
            title={value === 'atelier' ? 'Atelier — editorial dashboard' : 'Chronicle — one chronological day stream'}
            className={cx('inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-semibold transition-colors', on ? (value === 'chronicle' ? 'bg-cobalt text-white' : 'bg-ink text-bg') : 'text-ink-3 hover:text-ink')}
          >
            <Icon size={13} aria-hidden />
            <span className="hidden lg:inline">{label}</span>
          </button>
        );
      })}
    </div>
  );
}

export function ThemeToggle() {
  const prefs = usePrefs();
  const dark = prefs.theme === 'dark';
  return (
    <button type="button" className="btn btn-quiet btn-icon !border-line" aria-label={dark ? 'Switch to the light theme' : 'Switch to the dark theme'} aria-pressed={dark} onClick={() => setPrefs({ theme: dark ? 'light' : 'dark' })}>
      {dark ? <Sun size={16} /> : <Moon size={16} />}
    </button>
  );
}
