'use client';

import { CloudOff, LayoutGrid, LogOut, Menu, Moon, RefreshCw, Rows3, Sun } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, ApiError, installOutbox, UNAUTH_EVENT, type AuthStatusDto, type SessionUser } from '../../lib/client/api';
import { useApi, useMounted, useOnline, useOutbox } from '../../lib/client/hooks';
import { outbox } from '../../lib/client/outbox';
import { setPrefs, usePrefs } from '../../lib/client/prefs';
import { clearCachedUnits, UnitsProvider } from '../../lib/client/units';
import { CoachDrawer, CoachOrb } from '../coach/CoachDrawer';
import { CoachProvider, useCoach } from '../coach/CoachProvider';
import { CadenceMark, IconCardio, IconCoach, IconFuel, IconGoals, IconProgress, IconReceipts, IconSettings, IconSpark, IconToday, IconTrain, type CadenceIcon } from '../ui/CadenceIcons';
import { CelebrateLayer } from '../ui/Celebrate';
import { cx, EnvPill, Kbd, Sheet } from '../ui/kit';
import { ToastProvider, useToast } from '../ui/Toast';
// Side-effect import: attaches the `beforeinstallprompt` listener on every app route, so Chromium's one-shot
// install prompt is captured even when the visit never opens Today's setup guide or Settings.
import '../settings/install';

interface NavItem {
  href: string;
  /** One name per destination: the sidebar and the phone tab bar both print this. */
  label: string;
  icon: CadenceIcon;
}

const NAV: NavItem[] = [
  { href: '/', label: 'Today', icon: IconToday },
  { href: '/coach', label: 'Coach', icon: IconCoach },
  { href: '/nutrition', label: 'Nutrition', icon: IconFuel },
  { href: '/training', label: 'Training', icon: IconTrain },
  { href: '/cardio', label: 'Cardio', icon: IconCardio },
  { href: '/progress', label: 'Progress', icon: IconProgress },
  { href: '/goals', label: 'Goals', icon: IconGoals },
  { href: '/activity', label: 'Activity', icon: IconReceipts },
];
const navItem = (href: string): NavItem => NAV.find((n) => n.href === href)!;
/** Five balanced phone tabs (`Today | Nutrition | Training | Coach | Progress`); everything else lives behind the top-bar menu. */
const TABS = [navItem('/'), navItem('/nutrition'), navItem('/training'), navItem('/coach'), navItem('/progress')];
const APP_PATHS = ['/coach', '/nutrition', '/training', '/cardio', '/progress', '/goals', '/activity', '/settings'];

function isAppPath(pathname: string): boolean {
  return pathname === '/' || APP_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

// ─────────────────────────────────────────────────────────────── session

export interface SessionState {
  user: SessionUser | null;
  /** `unavailable` = the API did not answer; the interface still renders its instruments. */
  status: 'loading' | 'authed' | 'unavailable' | 'error';
  reload: () => void;
  /** Deployment environment from `/auth/status`; `null` until known. Only non-production values are ever shown. */
  env?: AuthStatusDto['env'] | null;
}

type AppEnv = AuthStatusDto['env'] | null;
let envRequest: Promise<AppEnv> | null = null;

/** Reads the deployment environment once per page load (shared across mounts). */
function useAppEnv(): AppEnv {
  const [env, setEnv] = useState<AppEnv>(null);
  useEffect(() => {
    let alive = true;
    envRequest ??= api.auth
      .status()
      .then((s): AppEnv => (s.env === 'development' || s.env === 'staging' || s.env === 'production' ? s.env : null))
      .catch((): AppEnv => {
        envRequest = null;
        return null;
      });
    void envRequest.then((value) => {
      if (alive) setEnv(value);
    });
    return () => {
      alive = false;
    };
  }, []);
  return env;
}

const SessionContext = createContext<SessionState>({ user: null, status: 'loading', reload: () => undefined });

export function useSession(): SessionState {
  return useContext(SessionContext);
}

/**
 * Root frame. Auth and OAuth pages render bare; every app route gets the persistent chrome —
 * navigation, the command pill, the sync badge and the Coach. The chrome is deliberately quiet: a tinted
 * sidebar and soft hairlines, so each route's content reads as one open canvas (max 1080px) rather than a box.
 *
 * One entry for "ask or log" per screen: Today carries its own Quick-Log bar, so the top-bar command pill
 * steps aside there (⌘K still opens the Coach); every other route keeps the pill. On phones the Coach is a tab,
 * so there is no floating orb: the tab carries a dot when the Coach has something new or needs an answer.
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

  // 401 anywhere → sign in, then come back to the same place (query included, e.g. `?date=`).
  // `middleware.ts` already turns away a visit with no session cookie; this covers an expired or revoked one.
  useEffect(() => {
    const onUnauth = () => router.replace(`/login?next=${encodeURIComponent(pathname + window.location.search)}`);
    window.addEventListener(UNAUTH_EVENT, onUnauth);
    return () => window.removeEventListener(UNAUTH_EVENT, onUnauth);
  }, [router, pathname]);

  // Offline outbox: replay on `online`, and on load if anything is waiting.
  useEffect(() => installOutbox(), []);

  // Installed-PWA shell cache: production builds only. Anywhere else a worker left behind by an earlier
  // production build would keep serving stale chunks, so it is unregistered.
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    if (process.env.NODE_ENV === 'production') {
      navigator.serviceWorker.register('/sw.js').catch(() => undefined);
      return;
    }
    navigator.serviceWorker
      .getRegistrations()
      .then((registrations) => Promise.all(registrations.map((r) => r.unregister())))
      .catch(() => undefined);
  }, []);

  const env = useAppEnv();

  return (
    <SessionContext.Provider value={{ user: me.data, status, reload: me.reload, env }}>
      {/* One settings read for the whole app: every route formats with `useUnits()` from here. */}
      <UnitsProvider>
        <CoachProvider enabled={status === 'authed'}>
          <Chrome pathname={pathname} status={status}>
            {children}
          </Chrome>
        </CoachProvider>
      </UnitsProvider>
    </SessionContext.Provider>
  );
}

function Chrome({ pathname, status, children }: { pathname: string; status: SessionState['status']; children: ReactNode }) {
  const coach = useCoach();
  const { env } = useSession();
  const [moreOpen, setMoreOpen] = useState(false);
  const isActive = (href: string) => (href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`));
  // The full-canvas Coach page replaces the floating orb and drawer.
  const onCoach = pathname === '/coach';
  // Today has its own Quick-Log bar; a second "ask or log" field stacked above it would be a duplicate.
  const hideCommandPill = onCoach || pathname === '/';
  const coachWaiting = coach.needsYou || coach.unread > 0;

  return (
    <div data-app-shell className={cx('min-h-dvh md:pl-[208px] lg:pl-[228px]', !onCoach && coach.open && coach.docked && 'xl:pr-[440px] 2xl:pr-[500px]')}>
      {/* ── Desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-[208px] flex-col border-r border-line/70 bg-surface/40 md:flex lg:w-[228px]">
        <div className="flex items-center gap-2.5 px-5 pb-6 pt-6 lg:px-6">
          <Link href="/" aria-label="Tidemark — Today">
            <Wordmark />
          </Link>
          <EnvPill env={env} />
        </div>
        <nav aria-label="Primary" className="flex-1 overflow-y-auto px-2.5 lg:px-3">
          <ul className="space-y-0.5">
            {NAV.map((item) => {
              const on = isActive(item.href);
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    aria-current={on ? 'page' : undefined}
                    className={cx(
                      'flex h-10 items-center gap-3 rounded-xl px-3 text-[14px] font-medium transition-colors duration-150',
                      on ? 'bg-elevated text-ink ring-1 ring-line/70' : 'text-ink-2 hover:bg-surface hover:text-ink',
                    )}
                  >
                    <item.icon size={19} tone={on ? 'terracotta' : 'ink'} active={on} />
                    {item.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
        <div className="space-y-0.5 border-t border-line/70 px-2.5 py-3 lg:px-3">
          <Link
            href="/settings"
            aria-current={isActive('/settings') ? 'page' : undefined}
            className={cx(
              'flex h-10 items-center gap-3 rounded-xl px-3 text-[14px] font-medium transition-colors duration-150',
              isActive('/settings') ? 'bg-elevated text-ink ring-1 ring-line/70' : 'text-ink-2 hover:bg-surface hover:text-ink',
            )}
          >
            <IconSettings size={19} tone={isActive('/settings') ? 'terracotta' : 'ink'} active={isActive('/settings')} /> Settings
          </Link>
          <UserFoot />
        </div>
      </aside>

      {/* ── Top bar */}
      <header className="safe-t safe-x sticky top-0 z-30 border-b border-line/65 bg-bg/85 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-[1080px] items-center gap-2.5 px-4 md:px-6 lg:px-10">
          <div className="flex shrink-0 items-center gap-2 md:hidden">
            <Link href="/" aria-label="Tidemark — Today" className="inline-flex min-h-[44px] items-center">
              <Wordmark compact />
            </Link>
            <EnvPill env={env} />
          </div>
          {hideCommandPill ? (
            <span className="flex-1" />
          ) : (
            <button
              type="button"
              onClick={() => coach.setOpen(true)}
              className="flex h-11 min-w-0 flex-1 items-center gap-2.5 rounded-full border border-line/80 bg-surface/50 px-3.5 text-left text-[13.5px] text-ink-3 transition-colors duration-150 hover:border-line-strong hover:text-ink-2 md:h-10 md:max-w-[400px]"
              aria-label="Open Coach"
            >
              <IconSpark size={16} className="shrink-0" />
              <span className="truncate">Ask or log…</span>
              <span className="ml-auto hidden shrink-0 items-center gap-1 md:flex">
                <Kbd>⌘</Kbd>
                <Kbd>K</Kbd>
              </span>
            </button>
          )}
          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            <SyncBadge />
            <span className="hidden md:contents">
              <ThemeToggle />
            </span>
            <button
              type="button"
              onClick={() => setMoreOpen(true)}
              aria-haspopup="dialog"
              aria-label="More pages and settings"
              className={cx('btn btn-quiet btn-icon !h-11 !w-11 !border-line md:hidden', !TABS.some((t) => isActive(t.href)) && 'text-ink')}
            >
              <Menu size={18} strokeWidth={1.8} aria-hidden />
            </button>
          </div>
        </div>
        {status === 'unavailable' ? (
          <p role="status" className="border-t border-line/65 bg-surface/70 px-4 py-1.5 text-center text-[12px] text-ink-2 md:px-6 lg:px-10">
            Offline — API unreachable. Local calculators remain available.
          </p>
        ) : null}
      </header>

      {/* ── Page */}
      <main
        id="main"
        className={cx(
          'mx-auto max-w-[1080px] pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] md:px-6 lg:px-10',
          // `/coach` pins its own composer above the tab bar, so it takes no bottom clearance from the shell.
          onCoach ? 'pb-0 pt-3 md:pt-5' : 'pb-[calc(8.5rem+env(safe-area-inset-bottom))] pt-6 md:pb-24 md:pt-9',
        )}
      >
        {children}
      </main>

      {/* ── Mobile tab bar */}
      <nav aria-label="Primary" className="safe-b safe-x fixed inset-x-0 bottom-0 z-40 border-t border-line/70 bg-bg/92 backdrop-blur-md md:hidden">
        <ul className="mx-auto grid h-[60px] max-w-[520px] grid-cols-5">
          {TABS.map((item) => {
            const on = isActive(item.href);
            // The Coach has no floating orb on phones: its tab carries the "something is waiting" dot.
            const dot = item.href === '/coach' && !on && coachWaiting;
            return (
              <li key={item.href} className="min-w-0">
                <Link href={item.href} aria-current={on ? 'page' : undefined} className={cx('flex h-full min-h-[48px] min-w-0 flex-col items-center justify-center gap-1 px-0.5 transition-colors duration-150', on ? 'text-ink' : 'text-ink-3')}>
                  <span className="relative">
                    <item.icon size={22} tone={on ? 'terracotta' : 'ink'} active={on} />
                    {dot ? <span className="absolute -right-1 -top-0.5 h-2.5 w-2.5 rounded-full border-2 border-bg bg-accent" aria-hidden /> : null}
                  </span>
                  <span className="max-w-full truncate text-[10px] font-semibold leading-none tracking-[0.01em]">{item.label}</span>
                  {dot ? <span className="sr-only">{coach.needsYou ? ', needs your confirmation' : `, ${coach.unread} new`}</span> : null}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      <Sheet open={moreOpen} onClose={() => setMoreOpen(false)} title="More" side="center" width={460}>
        <ul className="-my-2 divide-y divide-line">
          {[...NAV.filter((n) => !TABS.includes(n)), { href: '/settings', label: 'Settings', icon: IconSettings }].map((item) => (
            <li key={item.href}>
              <Link href={item.href} onClick={() => setMoreOpen(false)} aria-current={isActive(item.href) ? 'page' : undefined} className="flex h-14 items-center gap-3.5 text-[15.5px] font-medium text-ink">
                <item.icon size={21} tone={isActive(item.href) ? 'terracotta' : 'ink'} active={isActive(item.href)} />
                {item.label}
              </Link>
            </li>
          ))}
        </ul>
        <div className="mt-4 flex items-center gap-2 border-t border-line pt-2">
          <div className="min-w-0 flex-1">
            <UserFoot />
          </div>
          <ThemeToggle />
        </div>
      </Sheet>

      {onCoach ? null : (
        <>
          {/* Desktop only. On phones the Coach tab (with its dot) is the way in, so nothing floats over the page. */}
          <div className="hidden md:contents">
            <CoachOrb />
          </div>
          <CoachDrawer />
        </>
      )}
    </div>
  );
}

export function Wordmark({ compact = false }: { compact?: boolean }) {
  return (
    <span className={cx('inline-flex items-center', compact ? 'gap-1.5' : 'gap-2')}>
      <CadenceMark size={compact ? 19 : 22} className="shrink-0 text-ink" />
      <span className={cx('display leading-none text-ink', compact ? 'text-[19px]' : 'text-[22px]')} style={{ letterSpacing: '-0.045em', fontWeight: 700 }}>
        Tidemark
      </span>
    </span>
  );
}

function UserFoot() {
  const { user, status, env } = useSession();
  const router = useRouter();
  const toast = useToast();
  const signOut = () => {
    api.auth
      .logout()
      .then(() => {
        // The next person to sign in on this device must not inherit this account's units.
        clearCachedUnits();
        router.replace('/login');
      })
      .catch((error: unknown) => toast.fail("Couldn't sign out", error));
  };
  const handle = user?.username ? `@${user.username}` : null;
  const primary = user?.display_name ?? handle ?? user?.email ?? (status === 'loading' ? 'Loading…' : 'Not signed in');
  // Second line: the sign-in handle, falling back to the email. Never a tagline.
  const candidates = [status === 'unavailable' ? 'API unreachable' : null, user?.is_demo && env && env !== 'production' ? 'Sample data' : null, handle, user?.email ?? null];
  const secondary = candidates.find((line) => line && line !== primary) ?? null;
  return (
    <div className="flex items-center gap-2.5 rounded-xl px-3 py-2">
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-ink text-[12px] font-bold uppercase text-bg" aria-hidden>
        {(user?.display_name ?? user?.username ?? user?.email ?? '·').slice(0, 1)}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[12.5px] font-semibold text-ink">{primary}</p>
        {secondary ? <p className="truncate text-[11px] text-ink-3">{secondary}</p> : null}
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
      className="chip chip-dashed !h-9 !rounded-full !px-3"
      title={online ? 'Sync now' : 'Syncs when you reconnect'}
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

/** Atelier ↔ Chronicle. Lives in the Today header (the only page with two layouts). */
export function ShellToggle() {
  const prefs = usePrefs();
  const chronicle = prefs.shell === 'chronicle';
  return (
    <div role="radiogroup" aria-label="Today layout" className="seg" data-size="sm">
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
            aria-label={label}
            data-on={on}
            onClick={() => setPrefs({ shell: value })}
            title={value === 'atelier' ? 'Atelier — dashboard' : 'Chronicle — timeline'}
            className="seg-opt"
          >
            <Icon size={14} aria-hidden />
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
