'use client';

import { CloudOff, LayoutGrid, LogOut, Menu, Moon, RefreshCw, Rows3, Sun, Volume2, VolumeX } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { api, ApiError, DATA_EVENT, installOutbox, UNAUTH_EVENT, type AuthStatusDto, type GamificationSummaryDto, type SessionUser } from '../../lib/client/api';
import { useApi, useMounted, useOnline, useOutbox } from '../../lib/client/hooks';
import { outbox } from '../../lib/client/outbox';
import { setPrefs, usePrefs } from '../../lib/client/prefs';
import { isSoundEnabled, playSound, setSoundEnabled, subscribeSoundPreference } from '../../lib/client/sound';
import { clearCachedUnits, UnitsProvider } from '../../lib/client/units';
import { CoachDrawer, CoachOrb } from '../coach/CoachDrawer';
import { CoachProvider, useCoach } from '../coach/CoachProvider';
import { TideAvatar } from '../mascot/TideMascot';
import { IconCardio, IconCoach, IconFuel, IconFuelFlame, IconGoals, IconProgress, IconReceipts, IconSettings, IconSpark, IconToday, IconTrain, IconTrophyCrest, TidemarkMark, type CadenceIcon } from '../ui/CadenceIcons';
import { CelebrateLayer } from '../ui/Celebrate';
import { cx, EnvPill, Kbd, Meter, Sheet, Skeleton } from '../ui/kit';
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
/** The sidebar reads in three short groups: the day, what gets logged, and what gets reviewed. */
const NAV_GROUPS: readonly { label: string; items: NavItem[] }[] = [
  { label: 'Daily', items: [navItem('/'), navItem('/coach')] },
  { label: 'Log', items: [navItem('/nutrition'), navItem('/training'), navItem('/cardio')] },
  { label: 'Review', items: [navItem('/progress'), navItem('/goals'), navItem('/activity')] },
];
const AWARDS_HREF = '/progress?tab=awards';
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

// ─────────────────────────────────────────────────────────────── Tide status

/** `undefined` = first read in flight, `null` = the server could not say (older API, offline). */
type TideStatusState = GamificationSummaryDto | null | undefined;
let tideCache: TideStatusState;
const TIDE_REFRESH_MIN_MS = 12_000;
const TIDE_REFRESH_SETTLE_MS = 1_500;

/**
 * Level, streak and Tide's stage for the shell. One `GET /gamification` on load; after that a write
 * (`notifyDataChanged`) schedules a single trailing refresh: it waits for a burst of writes to settle and
 * never runs more than once per 12 s, and not at all while the tab is hidden. The last value is kept in
 * module scope, so a remount (a route change, the More sheet) paints at once instead of fetching again.
 */
function useTideStatus(enabled: boolean): TideStatusState {
  const [state, setState] = useState<TideStatusState>(tideCache);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    let timer: number | null = null;
    let controller: AbortController | null = null;
    let last = 0;
    let stale = false;
    const load = () => {
      timer = null;
      if (document.visibilityState === 'hidden') {
        stale = true;
        return;
      }
      stale = false;
      last = Date.now();
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      api.gamification
        .get(signal)
        .then((value) => {
          tideCache = value;
          if (alive && !signal.aborted) setState(value);
        })
        .catch(() => {
          if (!alive || signal.aborted) return;
          // Keep the last good value on a failed refresh; only a failed first read shows the fallback.
          if (tideCache === undefined) {
            tideCache = null;
            setState(null);
          }
        });
    };
    const schedule = () => {
      if (timer !== null) return;
      timer = window.setTimeout(load, Math.max(TIDE_REFRESH_SETTLE_MS, TIDE_REFRESH_MIN_MS - (Date.now() - last)));
    };
    const onVisible = () => {
      if (stale && document.visibilityState === 'visible') schedule();
    };
    if (tideCache === undefined || tideCache === null) load();
    else schedule();
    window.addEventListener(DATA_EVENT, schedule);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive = false;
      if (timer !== null) window.clearTimeout(timer);
      controller?.abort();
      window.removeEventListener(DATA_EVENT, schedule);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [enabled]);
  return enabled ? state : undefined;
}

function streakLine(days: number): string {
  return days > 0 ? `${days}-day streak` : 'Log anything to start a streak';
}

/**
 * The Tide mini-widget: Tide's portrait, level and rank, progress to the next level and the current streak.
 * The whole card links to Awards. While the first read is in flight it shows skeletons, never a made-up level.
 */
function TideStatusCard({ tide, onNavigate, className }: { tide: TideStatusState; onNavigate?: () => void; className?: string }) {
  return (
    <Link href={AWARDS_HREF} onClick={onNavigate} data-tone="accent" aria-label={tide ? `Tide, your training companion: level ${tide.level.level}, ${tide.level.rank_title}. ${streakLine(tide.streak.current_days)}. Open awards.` : 'Tide, your training companion. Open awards.'} className={cx('card card-press flex items-center gap-3 p-2.5', className)}>
      <TideAvatar stage={tide?.mascot.stage} mood={tide?.mascot.mood} size={44} className="shrink-0" />
      <span className="min-w-0 flex-1">
        {tide ? (
          <>
            <span className="flex items-baseline gap-1.5">
              <span className="num shrink-0 rounded-[5px] bg-accent px-1.5 py-[3px] text-[10.5px] font-bold leading-none text-on-accent shadow-[0_1.5px_0_var(--accent-lip)]">LV {tide.level.level}</span>
              <span className="truncate text-[12.5px] font-semibold leading-tight text-ink">{tide.level.rank_title}</span>
            </span>
            <span className="mt-1.5 block">
              <Meter value={tide.level.xp_in_level} max={tide.level.xp_for_next_level} height={6} label="Progress to the next level" />
            </span>
            <span className={cx('mt-1.5 flex items-center gap-1 text-[11px] font-medium leading-none', tide.streak.current_days > 0 ? 'text-coral-ink' : 'text-ink-3')}>
              <IconFuelFlame size={12} tone={tide.streak.current_days > 0 ? 'coral' : 'ink'} className="shrink-0" />
              <span className="num truncate">{streakLine(tide.streak.current_days)}</span>
            </span>
          </>
        ) : tide === undefined ? (
          <>
            <Skeleton className="h-3.5 w-24" />
            <Skeleton className="mt-2 h-[5px] w-full" />
            <Skeleton className="mt-2 h-2.5 w-20" />
          </>
        ) : (
          <>
            <span className="block truncate text-[12.5px] font-semibold text-ink">Tide</span>
            <span className="mt-0.5 flex items-center gap-1 text-[11px] text-ink-2">
              <IconTrophyCrest size={12} className="shrink-0" /> Awards and streaks
            </span>
          </>
        )}
      </span>
    </Link>
  );
}

/**
 * Root frame. Auth, OAuth and unknown paths (the `not-found` screen) render bare on the canvas; every app route
 * gets the persistent chrome: navigation, the
 * Tide status card, the ⌘K pill, the sync badge and the Coach. The chrome is flat: solid surfaces, hairlines
 * and a 2px lip on the pieces that press, so each route's content reads as one open canvas (max 1080px).
 *
 * Desktop: a left rail (brand, Tide, ⌘K, grouped navigation, theme and sound switches, account). The slim top
 * bar names the current place and carries the sync badge. Phones: a top bar (brand, ask-or-log pill, Tide,
 * menu), five bottom tabs and a More sheet. Today carries its own Quick-Log bar, so the phone pill steps aside
 * there. Nothing in the chrome is a bare status dot: a waiting Coach shows a counter on its tab.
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

/** Sidebar row. The current place is an Electric Cobalt pill with a solid 3px indicator bar on its leading edge. */
function navClass(on: boolean): string {
  return cx(
    'relative flex h-10 items-center gap-3 rounded-xl border px-3 text-[14px] font-medium transition-[background-color,border-color,color,box-shadow] duration-150',
    on
      ? 'border-accent/35 bg-accent-soft font-semibold text-accent-ink shadow-[0_2px_0_color-mix(in_oklab,var(--accent)_30%,var(--line))]'
      : 'border-transparent text-ink-2 hover:bg-surface hover:text-ink',
  );
}

/** The solid indicator bar inside an active sidebar row: a flat rule, never a dot. */
function NavIndicator({ on }: { on: boolean }) {
  return on ? <span aria-hidden className="absolute inset-y-2 left-0 w-[3px] rounded-r-[3px] bg-accent" /> : null;
}

/** The Coach's waiting state as a counter: the unread count, or `!` when it needs an answer. Never a bare dot. */
function CoachBadge({ unread, needsYou, className }: { unread: number; needsYou: boolean; className?: string }) {
  if (!needsYou && unread <= 0) return null;
  return (
    <span className={cx('badge-count', className)} data-tone={needsYou ? undefined : 'accent'} aria-hidden>
      {needsYou ? '!' : unread > 9 ? '9+' : unread}
    </span>
  );
}

function Chrome({ pathname, status, children }: { pathname: string; status: SessionState['status']; children: ReactNode }) {
  const coach = useCoach();
  const { env } = useSession();
  const tide = useTideStatus(status === 'authed');
  const [moreOpen, setMoreOpen] = useState(false);
  const isActive = (href: string) => (href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`));
  // The full-canvas Coach page replaces the floating orb and drawer.
  const onCoach = pathname === '/coach';
  // Today has its own Quick-Log bar; a second "ask or log" field stacked above it would be a duplicate.
  const hideCommandPill = onCoach || pathname === '/';
  const coachWaiting = coach.needsYou || coach.unread > 0;
  const coachWaitingText = coach.needsYou ? ', needs your confirmation' : `, ${coach.unread} new`;
  const here = [...NAV, { href: '/settings', label: 'Settings', icon: IconSettings }].find((n) => isActive(n.href));

  return (
    <div data-app-shell className={cx('min-h-dvh md:pl-[208px] lg:pl-[228px]', !onCoach && coach.open && coach.docked && 'xl:pr-[440px] 2xl:pr-[500px]')}>
      {/* ── Desktop rail */}
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-[208px] flex-col border-r border-line bg-elevated md:flex lg:w-[228px]">
        <div className="flex items-center gap-2.5 px-4 pb-4 pt-5 lg:px-5">
          <Link href="/" aria-label="Tidemark — Today" className="rounded-lg">
            <Wordmark />
          </Link>
          <EnvPill env={env} />
        </div>
        <div className="space-y-2 px-2.5 pb-3 lg:px-3">
          <TideStatusCard tide={tide} />
          <button
            type="button"
            onClick={() => coach.setOpen(true)}
            aria-label="Ask or log with the Coach"
            aria-keyshortcuts="Meta+K Control+K"
            className="flex h-10 w-full items-center gap-2.5 rounded-xl border border-line bg-elevated px-3 text-left text-[13px] text-ink-3 shadow-[0_2px_0_var(--line)] transition-[border-color,color,transform,box-shadow] duration-150 hover:border-line-strong hover:text-ink-2 active:translate-y-[2px] active:shadow-none"
          >
            <IconSpark size={16} className="shrink-0" />
            <span className="min-w-0 flex-1 truncate">Ask or log…</span>
            <span className="flex shrink-0 items-center gap-1">
              <Kbd>⌘</Kbd>
              <Kbd>K</Kbd>
            </span>
          </button>
        </div>
        <nav aria-label="Primary" className="scroll-quiet flex-1 overflow-y-auto px-2.5 pb-3 lg:px-3">
          {NAV_GROUPS.map((group, index) => (
            <div key={group.label} className={cx(index > 0 && 'mt-3')}>
              <p className="eyebrow px-3 pb-1.5 !text-[10px]" id={`nav-${group.label}`}>
                {group.label}
              </p>
              <ul className="space-y-1" aria-labelledby={`nav-${group.label}`}>
                {group.items.map((item) => {
                  const on = isActive(item.href);
                  const badge = item.href === '/coach' && !on && coachWaiting;
                  return (
                    <li key={item.href}>
                      <Link href={item.href} aria-current={on ? 'page' : undefined} className={navClass(on)}>
                        <NavIndicator on={on} />
                        <item.icon size={19} tone={on ? 'accent' : 'ink'} active={on} />
                        <span className="min-w-0 flex-1 truncate">{item.label}</span>
                        {badge ? <CoachBadge unread={coach.unread} needsYou={coach.needsYou} className="!border-elevated" /> : null}
                        {badge ? <span className="sr-only">{coachWaitingText}</span> : null}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>
        <div className="space-y-1 border-t border-line px-2.5 py-3 lg:px-3">
          <Link href="/settings" aria-current={isActive('/settings') ? 'page' : undefined} className={navClass(isActive('/settings'))}>
            <NavIndicator on={isActive('/settings')} />
            <IconSettings size={19} tone={isActive('/settings') ? 'accent' : 'ink'} active={isActive('/settings')} />
            <span className="min-w-0 flex-1 truncate">Settings</span>
          </Link>
          <div className="flex items-center gap-1.5 px-1 pt-1">
            <ThemeToggle />
            <SoundToggle />
            <span className="ml-auto">
              <SyncBadge />
            </span>
          </div>
          <UserFoot />
        </div>
      </aside>

      {/* ── Top bar */}
      <header className="safe-t safe-x sticky top-0 z-30 border-b border-line bg-bg">
        <div className="mx-auto flex h-14 max-w-[1080px] items-center gap-2 px-4 md:px-6 lg:px-10">
          <div className="flex shrink-0 items-center gap-2 md:hidden">
            <Link href="/" aria-label="Tidemark — Today" className="inline-flex min-h-[44px] items-center rounded-lg">
              <Wordmark compact markOnly={!hideCommandPill} />
            </Link>
            <EnvPill env={env} />
          </div>
          {/* Desktop: the rail holds the ⌘K pill, so the bar only names the current place. */}
          <p className="eyebrow hidden min-w-0 items-center gap-2 md:flex" aria-hidden>
            {here ? <here.icon size={15} tone="accent" /> : null}
            <span className="truncate">{here?.label ?? 'Tidemark'}</span>
          </p>
          {hideCommandPill ? (
            <span className="flex-1 md:hidden" />
          ) : (
            <button
              type="button"
              onClick={() => coach.setOpen(true)}
              className="flex h-11 min-w-0 flex-1 items-center gap-2.5 rounded-full border border-line bg-elevated px-3.5 text-left text-[13.5px] text-ink-3 shadow-[0_2px_0_var(--line)] transition-[border-color,color,transform,box-shadow] duration-150 hover:border-line-strong hover:text-ink-2 active:translate-y-[2px] active:shadow-none md:hidden"
              aria-label="Open Coach"
            >
              <IconSpark size={16} className="shrink-0" />
              <span className="truncate">Ask or log…</span>
            </button>
          )}
          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            <span className="md:hidden">
              <SyncBadge />
            </span>
            <Link
              href={AWARDS_HREF}
              aria-label={tide ? `Tide, your training companion: level ${tide.level.level}. Open awards.` : 'Tide, your training companion. Open awards.'}
              className="relative inline-flex h-11 w-11 items-center justify-center rounded-xl transition-transform duration-150 active:scale-95 md:hidden"
            >
              <TideAvatar stage={tide?.mascot.stage} mood={tide?.mascot.mood} size={34} />
              {tide ? (
                <span className="badge-count absolute -bottom-0.5 -right-1" data-tone="accent" aria-hidden>
                  {tide.level.level}
                </span>
              ) : null}
            </Link>
            <button
              type="button"
              onClick={() => setMoreOpen(true)}
              aria-haspopup="dialog"
              aria-label="More pages and settings"
              className={cx('btn btn-icon !h-11 !w-11 !rounded-xl md:hidden', !TABS.some((t) => isActive(t.href)) && '!border-accent text-accent-ink')}
            >
              <Menu size={18} strokeWidth={1.8} aria-hidden />
            </button>
          </div>
        </div>
        {status === 'unavailable' ? (
          <p role="status" className="border-t border-line bg-surface px-4 py-1.5 text-center text-[12px] text-ink-2 md:px-6 lg:px-10">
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

      {/* ── Phone tab bar */}
      <nav aria-label="Primary" className="safe-b safe-x fixed inset-x-0 bottom-0 z-40 border-t border-line bg-elevated md:hidden">
        <ul className="mx-auto grid h-[62px] max-w-[520px] grid-cols-5">
          {TABS.map((item) => {
            const on = isActive(item.href);
            // The Coach has no floating orb on phones: its tab carries a counter when something is waiting.
            const badge = item.href === '/coach' && !on && coachWaiting;
            return (
              <li key={item.href} className="min-w-0">
                <Link href={item.href} aria-current={on ? 'page' : undefined} className={cx('relative flex h-full min-h-[48px] min-w-0 flex-col items-center justify-center gap-1 px-0.5 transition-colors duration-150', on ? 'text-accent-ink' : 'text-ink-3')}>
                  {on ? <span aria-hidden className="absolute left-1/2 top-0 h-[3px] w-8 -translate-x-1/2 rounded-b-[3px] bg-accent" /> : null}
                  <span className={cx('relative grid h-[30px] w-[52px] place-items-center rounded-[10px] border transition-[background-color,border-color] duration-150', on ? 'border-accent/35 bg-accent-soft' : 'border-transparent')}>
                    <item.icon size={21} tone={on ? 'accent' : 'ink'} active={on} />
                    {badge ? <CoachBadge unread={coach.unread} needsYou={coach.needsYou} className="absolute -right-1.5 -top-2" /> : null}
                  </span>
                  <span className={cx('max-w-full truncate text-[10px] leading-none tracking-[0.01em]', on ? 'font-bold' : 'font-semibold')}>{item.label}</span>
                  {badge ? <span className="sr-only">{coachWaitingText}</span> : null}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      <Sheet open={moreOpen} onClose={() => setMoreOpen(false)} title="More" side="center" width={460}>
        <TideStatusCard tide={tide} onNavigate={() => setMoreOpen(false)} className="!p-3" />
        <ul className="mt-3 divide-y divide-line">
          {[...NAV.filter((n) => !TABS.includes(n)), { href: '/settings', label: 'Settings', icon: IconSettings }].map((item) => (
            <li key={item.href}>
              <Link href={item.href} onClick={() => setMoreOpen(false)} aria-current={isActive(item.href) ? 'page' : undefined} className={cx('flex h-14 items-center gap-3.5 text-[15.5px] text-ink', isActive(item.href) ? 'font-semibold' : 'font-medium')}>
                <span className={cx('grid h-9 w-9 shrink-0 place-items-center rounded-[10px] border', isActive(item.href) ? 'border-accent/35 bg-accent-soft' : 'border-line bg-surface')}>
                  <item.icon size={20} tone={isActive(item.href) ? 'accent' : 'ink'} active={isActive(item.href)} />
                </span>
                {item.label}
              </Link>
            </li>
          ))}
        </ul>
        <div className="mt-2 flex items-center gap-2 border-t border-line pt-3">
          <div className="min-w-0 flex-1">
            <UserFoot />
          </div>
          <ThemeToggle />
          <SoundToggle />
        </div>
      </Sheet>

      {onCoach ? null : (
        <>
          {/* Desktop only. On phones the Coach tab (with its counter) is the way in, so nothing floats over the page. */}
          <div className="hidden md:contents">
            <CoachOrb />
          </div>
          <CoachDrawer />
        </>
      )}
    </div>
  );
}

/** The brand lockup: the Tidemark emblem beside the wordmark. `markOnly` keeps the name for screen readers only. */
export function Wordmark({ compact = false, markOnly = false }: { compact?: boolean; markOnly?: boolean }) {
  return (
    <span className={cx('inline-flex items-center', compact ? 'gap-1.5' : 'gap-2')}>
      <TidemarkMark size={compact ? 24 : 26} className="shrink-0 text-ink" />
      <span className={cx('display leading-none text-ink', compact ? 'text-[19px]' : 'text-[21px]', markOnly && 'sr-only min-[400px]:not-sr-only')} style={{ letterSpacing: '-0.045em', fontWeight: 700 }}>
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
    <div className="flex items-center gap-2.5 rounded-xl px-1.5 py-2">
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-[10px] border border-line-strong bg-elevated text-[12px] font-bold uppercase text-ink" aria-hidden>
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
      className="chip chip-dashed !h-9 !rounded-full !bg-elevated !px-3"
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
    <button
      type="button"
      className="btn btn-icon !rounded-xl"
      aria-label={dark ? 'Switch to the light theme' : 'Switch to the dark theme'}
      aria-pressed={dark}
      title={dark ? 'Light theme' : 'Dark theme'}
      onClick={() => {
        playSound('tap');
        setPrefs({ theme: dark ? 'light' : 'dark' });
      }}
    >
      {dark ? <Sun size={16} aria-hidden /> : <Moon size={16} aria-hidden />}
    </button>
  );
}

/** Interface sounds on or off (device-local, see `lib/client/sound.ts`). Turning them on plays one tap as proof. */
export function SoundToggle() {
  // One source of truth with Settings: both read the same device preference and hear each other's changes.
  const enabled = useSyncExternalStore(subscribeSoundPreference, isSoundEnabled, () => true);
  return (
    <button
      type="button"
      className="btn btn-icon !rounded-xl"
      aria-label={enabled ? 'Turn interface sounds off' : 'Turn interface sounds on'}
      aria-pressed={enabled}
      title={enabled ? 'Sounds on' : 'Sounds off'}
      onClick={() => {
        const next = !enabled;
        setSoundEnabled(next);
        if (next) playSound('tap');
      }}
    >
      {enabled ? <Volume2 size={16} aria-hidden /> : <VolumeX size={16} aria-hidden />}
    </button>
  );
}
