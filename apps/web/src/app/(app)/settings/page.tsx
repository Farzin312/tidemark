'use client';

import { Check, ChevronRight, Loader2, Music2, ShieldCheck, Volume2, VolumeX } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { GamificationSummaryDto } from '@cadence/contracts';
import { CompanionStudio } from '../../../components/gamification/CompanionStudio';
import { api, notifyDataChanged, type ServerCoachMode, type SettingsPatch, type SettingsView } from '../../../lib/client/api';
import { fmtDate, localDate, toNumber } from '../../../lib/client/format';
import { useApi } from '../../../lib/client/hooks';
import { setPrefs, usePrefs, type Shell, type Theme } from '../../../lib/client/prefs';
import { isSoundEnabled, playSound, setSoundEnabled, subscribeSoundPreference, syncSoundPreference } from '../../../lib/client/sound';
import {
  FLUID_UNIT_PREF,
  fluidDisplayToMl,
  fluidLabel,
  fluidMlToDisplay,
  fluidName,
  unitsFromSettings,
  useSharedSettings,
  type FluidUnit,
  type Units,
} from '../../../lib/client/units';
import { AccountSecurity, InstallPanel, InvitesPanel, MembersPanel, Row } from '../../../components/settings/Account';
import { ACTIVITY_LEVELS, cmToFtIn, ftInToCm } from '../../../components/settings/coach-profile';
import { CoachProfilePanel, Pills, RerunOnboarding } from '../../../components/settings/CoachProfile';
import { AiPermissionsPanel, McpConnect, McpPanel, ModelsPanel, Switch } from '../../../components/settings/Connections';
import { HouseholdProfilesPanel, VoicePanel } from '../../../components/settings/HouseholdVoicePanels';
import { ExportPanel, OutboxInspector } from '../../../components/settings/DataPanels';
import { TideAvatar } from '../../../components/mascot/TideMascot';
import { useSession } from '../../../components/shell/ShellFrame';
import { IconCoach, IconMcpPlug, IconNutritionist, IconReceipts, IconShield, IconSpark, IconToday, type CadenceIcon, type IconTone } from '../../../components/ui/CadenceIcons';
import { useToast } from '../../../components/ui/Toast';
import { cx, Field, Kbd, LoadError, PageHeader, Segmented, Skeleton, SkeletonRows } from '../../../components/ui/kit';

type Profile = SettingsView['profile'];

/**
 * Settings is seven categories. Desktop: a sticky left rail beside one category of tactile card groups.
 * Phones: a sticky row of full-width pill tabs over the same cards. Exactly one category renders at a time,
 * and the open category lives in the URL hash (`/settings#models`).
 */
type Category = 'profile' | 'appearance' | 'coach' | 'models' | 'apps' | 'data' | 'account';

const CATEGORIES: { id: Category; label: string; short: string; blurb: string; icon: CadenceIcon; tone: IconTone }[] = [
  { id: 'profile', label: 'Profile & Units', short: 'Profile', blurb: 'Body stats, units, water target and setup.', icon: IconToday, tone: 'accent' },
  { id: 'appearance', label: 'Appearance & Sound', short: 'Appearance', blurb: 'Theme, layout, sounds and Tide.', icon: IconSpark, tone: 'gold' },
  { id: 'coach', label: 'Coaching Profile', short: 'Coaching', blurb: 'Goal focus, training context, Coach behavior.', icon: IconCoach, tone: 'accent' },
  { id: 'models', label: 'AI Models & Consent', short: 'Models', blurb: 'Optional models, photo and voice consent.', icon: IconNutritionist, tone: 'cobalt' },
  { id: 'apps', label: 'Connected Apps', short: 'Apps', blurb: 'ChatGPT, Claude and other MCP clients.', icon: IconMcpPlug, tone: 'cobalt' },
  { id: 'data', label: 'Data & Export', short: 'Data', blurb: 'CSV and JSON export, offline outbox.', icon: IconReceipts, tone: 'ink' },
  { id: 'account', label: 'Account & Team', short: 'Account', blurb: 'Security, install, invites and members.', icon: IconShield, tone: 'ink' },
];

/**
 * Every older hash and deep-link anchor resolves to its owning category and scrolls to the section.
 */
const LEGACY_ANCHORS: Record<string, { category: Category; anchor?: string }> = {
  general: { category: 'profile' },
  units: { category: 'profile', anchor: 'units' },
  hydration: { category: 'profile', anchor: 'units' },
  onboarding: { category: 'profile', anchor: 'onboarding' },
  display: { category: 'appearance' },
  theme: { category: 'appearance', anchor: 'theme' },
  sound: { category: 'appearance', anchor: 'sound' },
  companion: { category: 'appearance', anchor: 'companion' },
  mascot: { category: 'appearance', anchor: 'companion' },
  training: { category: 'appearance', anchor: 'training-defaults' },
  'coaching-context': { category: 'coach', anchor: 'coaching-context' },
  'coach-preferences': { category: 'coach', anchor: 'coach-preferences' },
  household: { category: 'account', anchor: 'household' },
  voice: { category: 'models', anchor: 'voice' },
  permissions: { category: 'models', anchor: 'permissions' },
  mcp: { category: 'apps', anchor: 'mcp' },
  clients: { category: 'apps', anchor: 'clients' },
  export: { category: 'data', anchor: 'export' },
  offline: { category: 'data', anchor: 'offline' },
  security: { category: 'account', anchor: 'security' },
  install: { category: 'account', anchor: 'install' },
  about: { category: 'account', anchor: 'about' },
  invites: { category: 'account', anchor: 'invites' },
  members: { category: 'account', anchor: 'members' },
};

interface Route {
  category: Category;
  /** A section inside the category to scroll to (deep links only). */
  anchor: string | null;
}

/** Only known ids are honoured; anything else in the hash is ignored. */
function parseHash(hash: string): Route | null {
  const raw = hash.replace(/^#/, '').trim();
  if (!raw) return null;
  if (CATEGORIES.some((c) => c.id === raw)) return { category: raw as Category, anchor: null };
  const legacy = Object.hasOwn(LEGACY_ANCHORS, raw) ? LEGACY_ANCHORS[raw] : undefined;
  return legacy ? { category: legacy.category, anchor: legacy.anchor ?? null } : null;
}

const COACH_MODES: { value: ServerCoachMode; label: string }[] = [
  { value: 'quick_log', label: 'Quick log' },
  { value: 'nutritionist', label: 'Nutritionist' },
  { value: 'strength', label: 'Strength' },
  { value: 'analyst', label: 'Analyst' },
  { value: 'meal_prep', label: 'Meal prep' },
];

const DAY_BOUNDARIES = [0, 60, 120, 180, 240, 300] as const;

export default function SettingsPage() {
  const toast = useToast();
  const session = useSession();
  // Share the shell's single settings read so unit changes update `UnitsProvider` across the whole app at once.
  const sharedSettings = useSharedSettings();
  const ownSettings = useApi(sharedSettings ? null : 'settings', (signal) => api.settings.get(signal));
  const settings = sharedSettings ?? ownSettings;
  const data = settings.data;
  const [savingKeys, setSavingKeys] = useState<string[]>([]);
  const saveSeqRef = useRef(0);
  const [savedGroup, setSavedGroup] = useState<string | null>(null);
  const [route, setRoute] = useState<Route>({ category: 'profile', anchor: null });

  const isSaving = useCallback((key: string) => savingKeys.includes(key), [savingKeys]);
  const saving = savingKeys[savingKeys.length - 1] ?? null;

  // The URL hash is the source of truth for the open category (`/settings#models`), read after mount so the
  // route stays statically renderable.
  useEffect(() => {
    const read = () => {
      const next = parseHash(window.location.hash);
      if (next) setRoute(next);
    };
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);

  // The server's `ui.sound_effects` is the account-wide choice: mirror it onto this device when settings load.
  const soundPref = data?.preferences['ui.sound_effects'];
  useEffect(() => {
    syncSoundPreference(soundPref);
  }, [soundPref]);

  useEffect(() => {
    if (!savedGroup) return;
    const id = window.setTimeout(() => setSavedGroup(null), 2800);
    return () => window.clearTimeout(id);
  }, [savedGroup]);

  const select = useCallback((category: Category) => {
    setRoute({ category, anchor: null });
    window.history.replaceState(null, '', `#${category}`);
    window.scrollTo({ top: 0 });
  }, []);

  const save = async (key: string, patch: SettingsPatch, label: string, group?: string) => {
    const seq = ++saveSeqRef.current;
    setSavingKeys((cur) => [...cur, key]);
    try {
      const next = await api.settings.patch(patch);
      if (seq === saveSeqRef.current) {
        settings.setData(next);
        notifyDataChanged();
      }
      if (group) setSavedGroup(group);
      toast.push({ title: label, tone: 'ok', ttlMs: 2200 });
      return true;
    } catch (error) {
      toast.fail('That setting was not saved', error);
      return false;
    } finally {
      setSavingKeys((cur) => {
        const i = cur.indexOf(key);
        return i >= 0 ? [...cur.slice(0, i), ...cur.slice(i + 1)] : cur;
      });
    }
  };

  const isOwner = data?.account.role === 'owner';
  const isAdmin = data ? isOwner || data.account.role === 'admin' : false;
  const active: Category = route.category;
  const activeMeta = CATEGORIES.find((c) => c.id === active) ?? CATEGORIES[0]!;
  const units = data ? unitsFromSettings(data) : null;
  const wantsTide = active === 'profile' || active === 'appearance';
  const tide = useApi(data && wantsTide ? 'settings:tide' : null, (signal) => api.gamification.get(signal));

  // Section anchors: once the category has rendered, scroll smoothly to the requested section.
  const anchor = data ? route.anchor : null;
  useEffect(() => {
    if (!anchor) return;
    const el = document.getElementById(anchor);
    if (!el) return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
    el.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
  }, [anchor, active]);

  return (
    <div className="min-w-0">
      <PageHeader title="Settings" lede="Everything here works without a model. Changes save to your account unless marked as this device only." />

      {settings.initial ? (
        <SkeletonRows rows={6} />
      ) : !data || !units ? (
        <LoadError error={settings.error} what="your settings" onRetry={settings.reload} />
      ) : (
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-x-8 gap-y-5 md:grid-cols-[208px_minmax(0,1fr)] lg:grid-cols-[232px_minmax(0,1fr)]">
          {/* Phones: one sticky row of pill tabs that scrolls sideways (never wraps). */}
          <nav aria-label="Settings categories" className="sticky top-[calc(3.5rem+env(safe-area-inset-top))] z-20 -mx-4 min-w-0 border-b border-line bg-bg py-2.5 md:hidden">
            {/* Padding lives on the scroller, so pills scroll cleanly out to the screen edge instead of clipping at a 16px gutter. */}
            <ul className="scroll-quiet flex scroll-px-4 gap-1.5 overflow-x-auto px-4">
              {CATEGORIES.map((c) => (
                <li key={c.id} className="shrink-0">
                  <button type="button" className="pill" data-tone="accent" data-on={c.id === active} aria-current={c.id === active ? 'page' : undefined} onClick={() => select(c.id)}>
                    <c.icon size={14} tone={c.id === active ? c.tone : 'ink'} className="shrink-0" />
                    {c.short}
                  </button>
                </li>
              ))}
            </ul>
          </nav>

          {/* Desktop: a sticky left rail. */}
          <nav aria-label="Settings categories" className="hidden md:block">
            <ul className="sticky top-[calc(4.5rem+env(safe-area-inset-top))] space-y-1">
              {CATEGORIES.map((c) => {
                const on = c.id === active;
                return (
                  <li key={c.id}>
                    <button
                      type="button"
                      aria-current={on ? 'page' : undefined}
                      onClick={() => select(c.id)}
                      className={cx(
                        'flex min-h-11 w-full items-center gap-2.5 rounded-xl border px-2.5 py-2 text-left text-[13.5px] font-medium transition-[background-color,border-color,color] duration-150',
                        on ? 'border-line bg-elevated text-ink shadow-[var(--shadow-lip)]' : 'border-transparent text-ink-2 hover:bg-surface hover:text-ink',
                      )}
                    >
                      <span className={cx('grid h-7 w-7 shrink-0 place-items-center rounded-lg', on ? 'bg-accent-soft' : 'bg-surface')}>
                        <c.icon size={16} tone={on ? c.tone : 'ink'} active={on} />
                      </span>
                      <span className="min-w-0 truncate">{c.label}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </nav>

          <div className="min-w-0 max-w-[820px]">
            <header className="mb-4 flex items-center gap-3">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-line bg-elevated shadow-[var(--shadow-lip)]">
                <activeMeta.icon size={20} tone={activeMeta.tone} />
              </span>
              <div className="min-w-0">
                <h2 className="text-[19px] font-semibold leading-tight tracking-[-0.02em] text-ink">{activeMeta.label}</h2>
                <p className="mt-0.5 text-[12.5px] leading-snug text-ink-3">{activeMeta.blurb}</p>
              </div>
            </header>

            {/* Profile and Coaching stay mounted across switches so unsaved form edits are preserved. */}
            <div role="region" aria-label="Profile & Units" hidden={active !== 'profile'} className="animate-enter min-w-0 space-y-2">
              <TidePreview tide={tide.data} loading={tide.loading} mascotOn={data.preferences['ui.mascot_enabled'] !== false} displayName={data.profile.display_name} onboarded={data.profile.onboarding_completed_at ?? null} />
              <Group title="Profile" sub="Who you are, and the inputs behind your starting energy estimate.">
                <ProfileForm key={`${data.account.user_id}:${data.profile.length_unit}`} profile={data.profile} busy={isSaving('profile')} onSave={(patch) => save('profile', patch, 'Profile saved', 'profile')} />
              </Group>
              <Group
                id="units"
                title="Units & hydration"
                sub="Unit switches auto-save and apply at once across Today, Nutrition, Training, Cardio, Progress and Goals. Select Save to update your daily water target."
                aside={<AutoSaveStatus busy={savingKeys.some((k) => k.startsWith('unit') && k !== 'unit_water')} saved={savedGroup === 'units'} />}
              >
                <UnitsPanel profile={data.profile} preferences={data.preferences} units={units} saving={saving} onSave={(key, patch, label) => save(key, patch, label, 'units')} />
              </Group>
              <Group id="onboarding" title="Guided Setup & Quick Jump" sub="Adjust any step of your setup in one tap." aside={<OnboardingStatus completedAt={data.profile.onboarding_completed_at ?? null} />}>
                <RerunOnboarding />
              </Group>
            </div>

            <div role="region" aria-label="Coaching Profile" hidden={active !== 'coach'} className="animate-enter min-w-0 space-y-2">
              <Group id="coaching-context" title="Coaching context" sub="What the Coach knows about your goal, training and food. It reaches any model or assistant app you connect.">
                <CoachProfilePanel preferences={data.preferences} busy={isSaving('coach_profile')} onSave={(patch) => save('coach_profile', patch, 'Coaching context saved', 'coach_profile')} />
              </Group>
              <Group
                id="coach-preferences"
                title="Coach behavior"
                sub="How the Coach behaves when you ask or quick-log."
                aside={<AutoSaveStatus busy={saving === 'coach_mode' || saving === 'coach_auto'} saved={savedGroup === 'coach'} />}
              >
                <CoachPanel preferences={data.preferences} saving={saving} onSave={(key, patch, label) => void save(key, patch, label, 'coach')} />
              </Group>
            </div>

            {active !== 'profile' && active !== 'coach' ? (
              <div role="region" aria-label={activeMeta.label} key={active} className="animate-enter min-w-0 space-y-2">
                {active === 'appearance' ? (
                  <AppearancePanel
                    preferences={data.preferences}
                    tide={tide}
                    saving={saving}
                    savedGroup={savedGroup}
                    onSave={(key, patch, label) => save(key, patch, label, 'appearance')}
                  />
                ) : null}

                {active === 'models' ? (
                  <>
                    <p className="flex items-start gap-2.5 rounded-r-xl border-l-2 border-accent bg-surface/55 px-4 py-3 text-[13px] leading-snug text-ink-2">
                      <ShieldCheck size={16} className="mt-px shrink-0 text-ok" aria-hidden />
                      <span>
                        <strong className="font-semibold text-ink">100% manual &amp; local by default.</strong> Every meal, set, workout, cardio session, measurement and local calculator works with zero AI models connected. Adding a model is optional.
                      </span>
                    </p>
                    <Group id="models" title="AI models" sub="Optional bring-your-own-model connections for chat, photo drafts and voice.">
                      <ModelsPanel />
                    </Group>
                    <Group id="voice" title="Voice Call & Audio"><VoicePanel /></Group>
                    <Group id="permissions" title="Remote AI permissions" sub="Vision and speech-to-text consent: what may be sent to a third-party model. Local models never need these.">
                      <AiPermissionsPanel />
                    </Group>
                  </>
                ) : null}

                {active === 'apps' ? (
                  <>
                    <Group id="mcp" title="Connect ChatGPT or Claude (MCP)" sub="Talk to your own Tidemark data from an assistant you already pay for.">
                      <McpConnect publicUrl={data.instance.public_url} multiUser={data.instance.mode === 'multi_user'} />
                    </Group>
                    <Group id="clients" title="Authorized clients" sub="OAuth clients that can read or log on your behalf. Revoke any of them at once.">
                      <McpPanel publicUrl={data.instance.public_url} />
                    </Group>
                  </>
                ) : null}

                {active === 'data' ? (
                  <>
                    <Group id="export" title="Export" sub="Your data, in open formats.">
                      <ExportPanel />
                    </Group>
                    <Group id="offline" title="Offline outbox" sub="Changes made offline wait here until they sync.">
                      <OutboxInspector />
                    </Group>
                  </>
                ) : null}

                {active === 'account' ? (
                  <>
                    <HouseholdProfilesPanel />
                    <Group id="security" title="Account & security">
                      <AccountSecurity
                        account={data.account}
                        username={session.user?.username ?? null}
                        isDemo={session.user?.is_demo === true}
                        onChanged={() => {
                          session.reload();
                          settings.reload();
                        }}
                      />
                    </Group>
                    <Group id="install" title="Install Tidemark on your phone" sub="Full screen, one tap from your Home Screen, with offline logging.">
                      <InstallPanel />
                    </Group>
                    {isAdmin ? (
                      <>
                        <Group id="invites" title="Team & invites" sub={isOwner ? 'Invite a member or an admin. Each link works once.' : 'Invite a member. Each link works once.'}>
                          <div className="mb-5">
                            <AccessSummary instance={data.instance} />
                          </div>
                          <InvitesPanel instance={data.instance} isOwner={isOwner} />
                        </Group>
                        {isOwner ? (
                          <Group id="members" title="Members" sub="Everyone with an account on this instance.">
                            <MembersPanel currentUserId={data.account.user_id} />
                          </Group>
                        ) : null}
                      </>
                    ) : null}
                    <Group id="about" title="About this instance">
                      <AboutPanel data={data} />
                    </Group>
                  </>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}

/** Quiet live sync status for auto-saving setting groups. */
function AutoSaveStatus({ busy, saved, idleLabel = 'Auto-saves' }: { busy: boolean; saved: boolean; idleLabel?: string }) {
  return (
    <span aria-live="polite" className="inline-flex items-center gap-1.5 text-[12px]">
      {busy ? (
        <span className="inline-flex items-center gap-1.5 font-medium text-ink-2">
          <Loader2 size={12} className="animate-spin" aria-hidden /> Saving…
        </span>
      ) : saved ? (
        <span className="inline-flex items-center gap-1 font-medium text-ok">
          <Check size={13} aria-hidden /> Saved
        </span>
      ) : (
        <span className="text-ink-3">{idleLabel}</span>
      )}
    </span>
  );
}

/**
 * One titled group inside a category: a frameless `.band` on the open canvas (one hairline above, no box), so
 * the tiles and wells inside it never sit card-in-card.
 */
function Group({ id, title, sub, aside, children }: { id?: string; title: string; sub?: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section id={id} aria-label={title} className="band min-w-0 scroll-mt-36 !pb-2 !pt-6">
      <header className="mb-5 flex flex-wrap items-start justify-between gap-x-4 gap-y-1.5">
        <div className="min-w-0">
          <h3 className="text-[16px] font-semibold tracking-[-0.015em] text-ink">{title}</h3>
          {sub ? <p className="mt-1 max-w-[62ch] text-[13px] leading-snug text-ink-3">{sub}</p> : null}
        </div>
        {aside ? <div className="shrink-0 pt-0.5">{aside}</div> : null}
      </header>
      {children}
    </section>
  );
}

/** Setup guide state in one chip: finished (with the date) or still open on Today. */
function OnboardingStatus({ completedAt }: { completedAt: string | null }) {
  return completedAt ? (
    <span className="chip chip-ok">
      <Check size={11} aria-hidden /> Finished {fmtDate(localDate(new Date(completedAt)), { weekday: false })}
    </span>
  ) : (
    <span className="chip chip-attn">Open on Today</span>
  );
}

/**
 * Tide's preview strip at the top of Profile: who Tide (the studio Fox/Shiba companion) is for you right now, and
 * a link to the full story. Open type on the canvas, no box.
 */
function TidePreview({ tide, loading, mascotOn, displayName, onboarded }: { tide: GamificationSummaryDto | null; loading: boolean; mascotOn: boolean; displayName: string | null; onboarded: string | null }) {
  const level = tide?.level;
  return (
    <div className="flex min-w-0 items-center gap-4 pb-3">
      {mascotOn ? <TideAvatar stage={tide?.mascot.stage ?? 'rookie'} mood={tide?.mascot.mood ?? 'idle'} size={56} className="shrink-0" /> : null}
      <div className="min-w-0 flex-1">
        <p className="truncate text-[16px] font-semibold tracking-[-0.015em] text-ink">{displayName ?? 'Your profile'}</p>
        <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-ink-3">
          {level ? (
            <>
              <span className="chip chip-accent">
                <span className="num">Lv {level.level}</span>
              </span>
              <span className="truncate">{level.rank_title}</span>
            </>
          ) : loading ? (
            <Skeleton className="h-4 w-28" />
          ) : null}
          {!onboarded ? <span className="text-attn">Setup guide still open</span> : null}
        </p>
        {mascotOn ? <p className="mt-1 truncate text-[12px] text-ink-3">Tide, your Fox/Shiba training companion, levels up with every log.</p> : null}
      </div>
      <Link href="/progress" className="btn btn-sm tactile shrink-0">
        Tide <ChevronRight size={14} aria-hidden />
      </Link>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── profile

function ProfileForm({ profile, busy, onSave }: { profile: Profile; busy: boolean; onSave: (patch: SettingsPatch) => Promise<boolean> }) {
  const [name, setName] = useState(profile.display_name ?? '');
  const [timezone, setTimezone] = useState(profile.timezone);
  const [birth, setBirth] = useState(profile.birth_year ? String(profile.birth_year) : '');
  const [height, setHeight] = useState(profile.height_cm !== null ? String(profile.height_cm) : '');
  // Lengths in inches: height is typed as feet and inches and stored as centimetres, like everything else.
  const imperial = profile.length_unit === 'in';
  const [feet, setFeet] = useState(() => (profile.height_cm !== null ? String(cmToFtIn(profile.height_cm).ft) : ''));
  const [inches, setInches] = useState(() => (profile.height_cm !== null ? String(cmToFtIn(profile.height_cm).inch) : ''));
  const [sex, setSex] = useState<Profile['sex_for_energy_equations']>(profile.sex_for_energy_equations);
  const [activity, setActivity] = useState<Profile['activity_level']>(profile.activity_level);
  const [error, setError] = useState<string | null>(null);
  const [justSaved, setJustSaved] = useState(false);

  useEffect(() => {
    if (!justSaved) return;
    const id = window.setTimeout(() => setJustSaved(false), 3200);
    return () => window.clearTimeout(id);
  }, [justSaved]);

  const year = new Date().getFullYear();
  const birthN = birth.trim() === '' ? null : toNumber(birth);
  const feetN = toNumber(feet);
  const inchesN = inches.trim() === '' ? 0 : toNumber(inches);
  const rawMetricCm = toNumber(height);
  const heightTyped = imperial ? feet.trim() !== '' || inches.trim() !== '' : height.trim() !== '';
  const imperialPartsBad = imperial && ((feetN !== null && !Number.isInteger(feetN)) || (inchesN !== null && (inchesN < 0 || inchesN >= 12)));
  const typedCm = !heightTyped
    ? null
    : imperial
      ? feetN !== null && inchesN !== null && !imperialPartsBad
        ? ftInToCm(feetN, inchesN)
        : null
      : rawMetricCm !== null
        ? Math.round(rawMetricCm * 10) / 10
        : null;
  // Feet and inches round-trip to the nearest inch; untouched, they must not read as a change to the stored height.
  const unchangedImperial = imperial && profile.height_cm !== null && feet === String(cmToFtIn(profile.height_cm).ft) && inches === String(cmToFtIn(profile.height_cm).inch);
  const heightN = unchangedImperial ? profile.height_cm : typedCm;
  const birthBad = birth.trim() !== '' && (birthN === null || !Number.isInteger(birthN) || birthN < 1900 || birthN > year);
  const heightBad = heightTyped && (imperialPartsBad || heightN === null || heightN < 50 || heightN > 272);
  const storedHeightCmp = profile.height_cm !== null ? Math.round(profile.height_cm * 10) / 10 : null;
  const dirty =
    name.trim() !== (profile.display_name ?? '') ||
    timezone.trim() !== profile.timezone ||
    birthN !== profile.birth_year ||
    heightN !== storedHeightCmp ||
    sex !== profile.sex_for_energy_equations ||
    activity !== profile.activity_level;
  const deviceZone = typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : null;

  const submit = async () => {
    setError(null);
    if (birthBad || heightBad) return;
    if (timezone.trim() === '') {
      setError('Time zone is required.');
      return;
    }
    const ok = await onSave({
      display_name: name.trim() === '' ? null : name.trim(),
      timezone: timezone.trim(),
      profile: { birth_year: birthN, height_cm: heightN, sex_for_energy_equations: sex, activity_level: activity },
    });
    if (ok) setJustSaved(true);
  };

  return (
    <form
      className="min-w-0"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="grid min-w-0 gap-4 sm:grid-cols-2">
        <Field label="Display name" className="min-w-0">
          <input
            className="input"
            maxLength={80}
            autoComplete="nickname"
            value={name}
            onChange={(e) => {
              setJustSaved(false);
              setName(e.target.value);
            }}
            placeholder="Your name"
          />
        </Field>
        <Field label="Time zone" className="min-w-0">
          <input
            className="input num text-[13.5px]"
            spellCheck={false}
            value={timezone}
            onChange={(e) => {
              setJustSaved(false);
              setTimezone(e.target.value);
            }}
            placeholder="America/New_York"
          />
          {deviceZone && deviceZone !== timezone ? (
            <button
              type="button"
              className="link-target mt-1 text-[12px] font-semibold text-accent-ink underline-offset-2 hover:underline"
              onClick={() => {
                setJustSaved(false);
                setTimezone(deviceZone);
              }}
            >
              Use device: {deviceZone}
            </button>
          ) : null}
        </Field>
        <Field label="Birth year" hint={birthBad ? <span className="text-err">1900–{year}.</span> : undefined} className="min-w-0">
          <input
            className="input num"
            inputMode="numeric"
            placeholder="—"
            aria-invalid={birthBad}
            value={birth}
            onChange={(e) => {
              setJustSaved(false);
              setBirth(e.target.value);
            }}
          />
        </Field>
        {imperial ? (
          <div className="min-w-0">
            <span className="label">Height (ft / in)</span>
            <span className="flex min-w-0 gap-2">
              <input
                className="input num min-w-0 flex-1"
                inputMode="numeric"
                placeholder="ft"
                aria-label="Height, feet"
                aria-invalid={heightBad}
                value={feet}
                onChange={(e) => {
                  setJustSaved(false);
                  setFeet(e.target.value);
                }}
              />
              <input
                className="input num min-w-0 flex-1"
                inputMode="decimal"
                placeholder="in"
                aria-label="Height, inches"
                aria-invalid={heightBad}
                value={inches}
                onChange={(e) => {
                  setJustSaved(false);
                  setInches(e.target.value);
                }}
              />
            </span>
            {heightBad ? <span className="mt-1 block text-[12px] text-err">1 ft 8 in – 8 ft 11 in.</span> : null}
          </div>
        ) : (
          <Field label="Height (cm)" hint={heightBad ? <span className="text-err">50–272 cm.</span> : undefined} className="min-w-0">
            <input
              className="input num"
              inputMode="decimal"
              placeholder="—"
              aria-invalid={heightBad}
              value={height}
              onChange={(e) => {
                setJustSaved(false);
                setHeight(e.target.value);
              }}
            />
          </Field>
        )}
      </div>

      <div className="mt-5 grid min-w-0 gap-x-4 gap-y-5 sm:grid-cols-2">
        <div className="min-w-0">
          <span className="label">Sex (energy equation)</span>
          <Segmented
            label="Sex used in the energy equation"
            value={sex ?? 'unset'}
            onChange={(v) => {
              setJustSaved(false);
              setSex(v === 'unset' ? null : v);
            }}
            options={[
              { value: 'female', label: 'Female' },
              { value: 'male', label: 'Male' },
              { value: 'unset', label: 'Not set' },
            ]}
          />
          <p className="mt-1.5 text-[12px] leading-snug text-ink-3">Used only to pick the constant in the Mifflin-St Jeor starting estimate. Not set uses the midpoint.</p>
        </div>
        <div className="min-w-0">
          <span className="label">Baseline activity</span>
          <Pills
            label="Activity level"
            options={ACTIVITY_LEVELS}
            isOn={(v) => v === activity}
            onPick={(v) => {
              setJustSaved(false);
              setActivity(v);
            }}
          />
          <p className="mt-1.5 text-[12px] leading-snug text-ink-3">Starting prior until diary and scale data take over.</p>
        </div>
      </div>

      {error ? <p className="mt-3 text-[12.5px] text-err">{error}</p> : null}
      <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <p aria-live="polite" className="inline-flex items-center gap-1.5 text-[12px]">
          {busy ? (
            <span className="inline-flex items-center gap-1.5 font-medium text-ink-2">
              <Loader2 size={12} className="animate-spin" aria-hidden /> Saving…
            </span>
          ) : dirty ? (
            <span className="font-medium text-attn">Unsaved changes</span>
          ) : justSaved ? (
            <span className="inline-flex items-center gap-1 font-medium text-ok">
              <Check size={13} aria-hidden /> Saved
            </span>
          ) : (
            <span className="text-ink-3">Up to date</span>
          )}
        </p>
        <button type="submit" className="btn btn-primary tactile" disabled={!dirty || busy || birthBad || heightBad}>
          {busy ? <Loader2 size={14} className="animate-spin" /> : null} Save profile
        </button>
      </div>
    </form>
  );
}

// ─────────────────────────────────────────────────────────────── units & hydration

function UnitsPanel({
  profile,
  preferences,
  units,
  saving,
  onSave,
}: {
  profile: Profile;
  preferences: SettingsView['preferences'];
  units: Units;
  saving: string | null;
  onSave: (key: string, patch: SettingsPatch, label: string) => Promise<boolean>;
}) {
  const isPureMetric =
    units.body_weight_unit === 'kg' &&
    units.load_unit === 'kg' &&
    units.length_unit === 'cm' &&
    units.distance_unit === 'km' &&
    units.energy_unit === 'kcal' &&
    units.fluid_unit === 'ml';

  const isPureImperial =
    units.body_weight_unit === 'lb' &&
    units.load_unit === 'lb' &&
    units.length_unit === 'in' &&
    units.distance_unit === 'mi' &&
    units.energy_unit === 'kcal' &&
    units.fluid_unit === 'fl oz';

  const preset: 'metric' | 'imperial' | 'custom' = isPureMetric ? 'metric' : isPureImperial ? 'imperial' : 'custom';

  const applyPreset = (s: Profile['unit_system']): SettingsPatch =>
    s === 'metric'
      ? {
          profile: { unit_system: s, body_weight_unit: 'kg', load_unit: 'kg', length_unit: 'cm', distance_unit: 'km', energy_unit: 'kcal' },
          preferences: { [FLUID_UNIT_PREF]: 'ml' },
        }
      : {
          profile: { unit_system: s, body_weight_unit: 'lb', load_unit: 'lb', length_unit: 'in', distance_unit: 'mi', energy_unit: 'kcal' },
          preferences: { [FLUID_UNIT_PREF]: 'fl oz' },
        };

  const storedWaterMl = typeof preferences['hydration.target_ml'] === 'number' ? preferences['hydration.target_ml'] : null;

  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-4">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2 text-[13.5px] font-medium text-ink">
            <span>System preset</span>
            {preset === 'custom' ? <span className="chip chip-accent">Custom</span> : null}
          </p>
          <p className="mt-0.5 text-[12px] text-ink-3">
            {preset === 'custom' ? 'Mixed units active. Pick Metric or Imperial to apply all at once.' : 'Sets every unit below at once.'}
          </p>
        </div>
        <div className="min-w-0 max-w-full">
          <Segmented
            label="Unit system"
            tone="accent"
            value={preset === 'custom' ? null : preset}
            onChange={(v) => void onSave('unit_system', applyPreset(v), v === 'metric' ? 'Metric units' : 'Imperial units')}
            options={[
              { value: 'metric', label: 'Metric' },
              { value: 'imperial', label: 'Imperial' },
            ]}
          />
        </div>
      </div>

      <dl className="divide-y divide-line">
        <UnitRow label="Body weight">
          <Segmented
            label="Body weight unit"
            size="sm"
            value={units.body_weight_unit}
            onChange={(v) => void onSave('unit_bw', { profile: { body_weight_unit: v } }, 'Body weight unit saved')}
            options={[
              { value: 'kg', label: 'kg' },
              { value: 'lb', label: 'lb' },
              { value: 'st', label: 'st' },
            ]}
          />
        </UnitRow>
        <UnitRow label="Barbell & plate loads">
          <Segmented
            label="Load unit"
            size="sm"
            value={units.load_unit}
            onChange={(v) => void onSave('unit_load', { profile: { load_unit: v } }, 'Load unit saved')}
            options={[
              { value: 'kg', label: 'kg' },
              { value: 'lb', label: 'lb' },
            ]}
          />
        </UnitRow>
        <UnitRow label="Lengths">
          <Segmented
            label="Length unit"
            size="sm"
            value={units.length_unit}
            onChange={(v) => void onSave('unit_len', { profile: { length_unit: v } }, 'Length unit saved')}
            options={[
              { value: 'cm', label: 'cm' },
              { value: 'in', label: 'in' },
            ]}
          />
        </UnitRow>
        <UnitRow label="Distance & pace">
          <Segmented
            label="Distance unit"
            size="sm"
            value={units.distance_unit}
            onChange={(v) => void onSave('unit_dist', { profile: { distance_unit: v } }, 'Distance unit saved')}
            options={[
              { value: 'km', label: 'km' },
              { value: 'mi', label: 'mi' },
            ]}
          />
        </UnitRow>
        <UnitRow label="Energy">
          <Segmented
            label="Energy unit"
            size="sm"
            value={units.energy_unit}
            onChange={(v) => void onSave('unit_energy', { profile: { energy_unit: v } }, 'Energy unit saved')}
            options={[
              { value: 'kcal', label: 'kcal' },
              { value: 'kJ', label: 'kJ' },
            ]}
          />
        </UnitRow>
        <UnitRow label="Hydration">
          <Segmented<FluidUnit>
            label="Hydration unit"
            size="sm"
            value={units.fluid_unit}
            onChange={(v) => void onSave('unit_fluid', { preferences: { [FLUID_UNIT_PREF]: v } }, 'Hydration unit saved')}
            options={[
              { value: 'ml', label: 'ml' },
              { value: 'fl oz', label: 'fl oz' },
            ]}
          />
        </UnitRow>
        <WaterTargetRow
          key={units.fluid_unit}
          units={units}
          storedMl={storedWaterMl}
          busy={saving === 'unit_water'}
          onSave={(ml) => onSave('unit_water', { preferences: { 'hydration.target_ml': ml } }, 'Water target saved')}
        />
        <UnitRow label="Week starts on">
          <Segmented
            label="First day of the week"
            size="sm"
            value={String(profile.week_start)}
            onChange={(v) => void onSave('unit_week', { profile: { week_start: Number(v) } }, 'Week start saved')}
            options={[
              { value: '1', label: 'Mon' },
              { value: '6', label: 'Sat' },
              { value: '7', label: 'Sun' },
            ]}
          />
        </UnitRow>
        <UnitRow label="Day ends at" hint="Late logs before this time count toward the previous day.">
          <select
            className="input input-sm !w-[140px] sm:hidden"
            aria-label="Day boundary"
            value={String(profile.day_boundary_minutes)}
            onChange={(e) => void onSave('unit_day', { profile: { day_boundary_minutes: Number(e.target.value) } }, 'Day boundary saved')}
          >
            {DAY_BOUNDARIES.map((m) => (
              <option key={m} value={String(m)}>
                {m === 0 ? 'Midnight' : `${m / 60}:00 am`}
              </option>
            ))}
          </select>
          <div className="hidden sm:block">
            <Segmented
              label="Day boundary"
              size="sm"
              value={String(profile.day_boundary_minutes)}
              onChange={(v) => void onSave('unit_day', { profile: { day_boundary_minutes: Number(v) } }, 'Day boundary saved')}
              options={DAY_BOUNDARIES.map((m) => ({ value: String(m), label: m === 0 ? 'Midnight' : `${m / 60}am` }))}
            />
          </div>
        </UnitRow>
      </dl>
    </div>
  );
}

function WaterTargetRow({
  units,
  storedMl,
  busy,
  onSave,
}: {
  units: Units;
  storedMl: number | null;
  busy: boolean;
  onSave: (ml: number) => Promise<boolean>;
}) {
  const unitLabel = fluidLabel(units);
  const unitSpoken = fluidName(units);
  const storedDisplay = storedMl !== null ? String(Math.round(fluidMlToDisplay(storedMl, units.fluid_unit))) : '';
  const [draft, setDraft] = useState<string | null>(null);
  const [justSaved, setJustSaved] = useState(false);

  useEffect(() => {
    if (!justSaved) return;
    const id = window.setTimeout(() => setJustSaved(false), 3000);
    return () => window.clearTimeout(id);
  }, [justSaved]);

  const raw = draft ?? storedDisplay;
  const trimmed = raw.trim();
  const dirty = draft !== null && trimmed !== storedDisplay;
  const parsed = trimmed === '' ? null : toNumber(trimmed);
  const targetMl = parsed !== null ? fluidDisplayToMl(parsed, units.fluid_unit) : null;
  const isWhole = parsed !== null && (units.fluid_unit === 'ml' ? Number.isInteger(parsed) : true);
  const bad = trimmed !== '' && (parsed === null || !isWhole || targetMl === null || targetMl < 500 || targetMl > 10000);
  const rangeHint = units.fluid_unit === 'ml' ? 'Enter 500–10,000 ml.' : 'Enter 17–338 oz.';

  return (
    <div id="hydration" className="grid scroll-mt-32 items-center gap-3 py-3.5 sm:grid-cols-[1fr_auto]">
      <dt className="min-w-0">
        <span className="block text-[13.5px] font-medium text-ink">Daily water target</span>
        {bad ? (
          <span className="block text-[12px] text-err">{rangeHint}</span>
        ) : (
          <span className="block text-[12px] text-ink-3" aria-live="polite">
            {busy ? 'Saving…' : dirty ? 'Unsaved target' : justSaved ? 'Saved' : `Shown in ${unitSpoken} across Today and Nutrition.`}
          </span>
        )}
      </dt>
      <dd className="min-w-0 max-w-full shrink-0">
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!dirty || bad || targetMl === null || busy) return;
            void onSave(targetMl).then((ok) => {
              if (ok) {
                setDraft(null);
                setJustSaved(true);
              }
            });
          }}
        >
          <span className="inline-flex items-center gap-1.5">
            <input
              className="input input-sm input-num !w-[104px]"
              inputMode={units.fluid_unit === 'ml' ? 'numeric' : 'decimal'}
              placeholder={units.fluid_unit === 'ml' ? '2500' : '85'}
              aria-label={`Daily water target in ${unitSpoken}`}
              aria-invalid={bad}
              value={raw}
              onChange={(e) => {
                setJustSaved(false);
                setDraft(e.target.value);
              }}
            />
            <span className="text-[12.5px] font-medium text-ink-3">{unitLabel}</span>
          </span>
          <button type="submit" className="btn btn-primary btn-sm tactile" disabled={!dirty || bad || targetMl === null || busy}>
            {busy ? <Loader2 size={13} className="animate-spin" /> : null} Save
          </button>
        </form>
      </dd>
    </div>
  );
}

function UnitRow({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3.5">
      <dt className="min-w-0">
        <span className="block text-[13.5px] font-medium text-ink">{label}</span>
        {hint ? <span className="block text-[12px] text-ink-3">{hint}</span> : null}
      </dt>
      <dd className="min-w-0 max-w-full shrink-0">{children}</dd>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── appearance, sound & companion

type ThemeChoice = Theme | 'system';

const THEMES: { value: ThemeChoice; label: string; note: string }[] = [
  { value: 'light', label: 'Light', note: 'Bright studio canvas' },
  { value: 'dark', label: 'Dark', note: 'Deep midnight canvas' },
  { value: 'system', label: 'System', note: 'Matches OS' },
];

/**
 * Flat swatches of each canvas: bg, card, ink line, Electric Cobalt accent and Vibrant Tangerine. Solid fills only.
 * These preview the *other* theme too, so they mirror the `globals.css` values instead of reading live tokens.
 */
const SWATCH = {
  light: { bg: '#F5F7FC', card: '#FFFFFF', line: '#D7E0F0', ink: '#0F172A', accent: '#2563EB', coral: '#FF4F28' },
  dark: { bg: '#0B0E18', card: '#131828', line: '#26314D', ink: '#F4F7FF', accent: '#4F8BFF', coral: '#FF6B47' },
} as const;

function ThemeSwatch({ theme }: { theme: Theme }) {
  const c = SWATCH[theme];
  return (
    <>
      <rect width={100} height={60} fill={c.bg} />
      <rect x={8} y={8} width={84} height={44} rx={6} fill={c.card} stroke={c.line} />
      <rect x={15} y={15} width={34} height={5} rx={2} fill={c.ink} />
      <rect x={15} y={24} width={52} height={4} rx={2} fill={c.line} />
      <rect x={15} y={38} width={24} height={8} rx={3} fill={c.accent} />
      <rect x={43} y={38} width={14} height={8} rx={3} fill={c.coral} />
    </>
  );
}

const PREFS_KEY = 'cadence.prefs.v1';

/** "System" keeps no theme on this device, so every load (and the boot script) follows the OS again. */
function forgetDeviceTheme(): void {
  try {
    const raw = JSON.parse(window.localStorage.getItem(PREFS_KEY) ?? '{}') as Record<string, unknown>;
    delete raw.theme;
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(raw));
  } catch {
    /* storage blocked: the resolved theme still applies for this session */
  }
}

const REST_DEFAULTS = [60, 90, 120, 180] as const;

function AppearancePanel({
  preferences,
  tide,
  saving,
  savedGroup,
  onSave,
}: {
  preferences: SettingsView['preferences'];
  tide: ReturnType<typeof useApi<GamificationSummaryDto>>;
  saving: string | null;
  savedGroup: string | null;
  onSave: (key: string, patch: SettingsPatch, label: string) => Promise<boolean>;
}) {
  const prefs = usePrefs();
  const soundOn = useSyncExternalStore(subscribeSoundPreference, isSoundEnabled, () => true);
  const mascotOn = preferences['ui.mascot_enabled'] !== false;
  const themeChoice: ThemeChoice = preferences['ui.theme'] === 'system' ? 'system' : prefs.theme;
  const restDefault = typeof preferences['training.rest_timer_default_s'] === 'number' ? (preferences['training.rest_timer_default_s'] as number) : null;

  // While "System" is chosen, follow the OS live on this page too.
  useEffect(() => {
    if (themeChoice !== 'system') return;
    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!media) return;
    const follow = () => {
      setPrefs({ theme: media.matches ? 'dark' : 'light' });
      forgetDeviceTheme();
    };
    media.addEventListener('change', follow);
    return () => media.removeEventListener('change', follow);
  }, [themeChoice]);

  const pickTheme = (choice: ThemeChoice) => {
    if (choice === 'system') {
      setPrefs({ theme: window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light' });
      forgetDeviceTheme();
    } else {
      setPrefs({ theme: choice });
    }
    void onSave('ui_theme', { ui: { theme: choice } }, `${choice === 'system' ? 'System' : choice === 'dark' ? 'Dark' : 'Light'} theme`);
  };
  const pickShell = (shell: Shell) => {
    setPrefs({ shell });
    void onSave('ui_shell', { ui: { shell } }, `${shell === 'chronicle' ? 'Chronicle' : 'Atelier'} layout`);
  };
  const setSound = (next: boolean) => {
    const before = isSoundEnabled();
    setSoundEnabled(next);
    if (next) playSound('tap');
    void onSave('ui_sound', { ui: { sound_effects: next } }, next ? 'Sound effects on' : 'Sound effects off').then((ok) => {
      if (!ok) setSoundEnabled(before);
    });
  };

  return (
    <>
      <Group id="theme" title="Visual theme" sub="Cobalt & Tangerine Pop in both themes: solid fills and AA contrast throughout." aside={<AutoSaveStatus busy={saving === 'ui_theme' || saving === 'ui_shell'} saved={savedGroup === 'appearance'} />}>
        <div role="radiogroup" aria-label="Theme" className="grid min-w-0 grid-cols-3 gap-2 sm:gap-3">
          {THEMES.map((t) => {
            const on = themeChoice === t.value;
            return (
              <button
                key={t.value}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => pickTheme(t.value)}
                className={cx('tactile min-w-0 rounded-xl border p-2 text-left transition-colors sm:p-2.5', on ? 'border-accent bg-accent-soft' : 'border-line bg-elevated hover:border-line-strong')}
              >
                <svg viewBox="0 0 100 60" className="block aspect-[5/3] w-full overflow-hidden rounded-lg border border-line" aria-hidden>
                  {t.value === 'system' ? (
                    <>
                      <ThemeSwatch theme="light" />
                      <svg x={50} y={0} width={50} height={60} viewBox="50 0 50 60">
                        <ThemeSwatch theme="dark" />
                      </svg>
                      <line x1={50} y1={0} x2={50} y2={60} stroke="#8394B8" strokeWidth={1} />
                    </>
                  ) : (
                    <ThemeSwatch theme={t.value} />
                  )}
                </svg>
                <span className="mt-2 flex items-center gap-1.5 text-[13.5px] font-semibold text-ink">
                  {on ? <Check size={14} strokeWidth={2.6} className="shrink-0 text-accent-ink" aria-hidden /> : null}
                  {t.label}
                </span>
                <span className="num mt-0.5 block text-[12px] leading-snug text-ink-3 [overflow-wrap:anywhere]">{t.note}</span>
              </button>
            );
          })}
        </div>

        <p className="label mt-6">Today layout</p>
        <div role="radiogroup" aria-label="Layout shell" className="grid min-w-0 gap-3 sm:grid-cols-2">
          <ShellCard on={prefs.shell === 'atelier'} name="Atelier" blurb="One horizon, then a view at a time." onPick={() => pickShell('atelier')}>
            <rect x={6} y={6} width={50} height={22} rx={4} fill="currentColor" opacity={0.75} />
            <rect x={60} y={6} width={34} height={22} rx={4} fill="currentColor" opacity={0.3} />
            <rect x={6} y={32} width={27} height={22} rx={4} fill="currentColor" opacity={0.3} />
            <rect x={37} y={32} width={27} height={22} rx={4} fill="currentColor" opacity={0.3} />
            <rect x={68} y={32} width={26} height={22} rx={4} fill="currentColor" opacity={0.5} />
          </ShellCard>
          <ShellCard on={prefs.shell === 'chronicle'} name="Chronicle" blurb="Vertical day stream with a NOW horizon." onPick={() => pickShell('chronicle')}>
            <line x1={18} y1={4} x2={18} y2={56} stroke="currentColor" strokeWidth={1.5} opacity={0.35} />
            {[8, 21, 34, 47].map((y, i) => (
              <g key={y}>
                <rect x={14} y={y + 1} width={8} height={6} rx={1.5} fill="currentColor" opacity={i === 2 ? 1 : 0.5} />
                <rect x={28} y={y} width={i === 2 ? 62 : 48 - i * 4} height={8} rx={3} fill="currentColor" opacity={i === 2 ? 0.75 : 0.3} />
              </g>
            ))}
          </ShellCard>
        </div>
      </Group>

      <Group id="sound" title="Sound effects" sub="Short, quiet chimes for logs, PRs, medals and approvals. Synthesised on this device: nothing is downloaded." aside={<AutoSaveStatus busy={saving === 'ui_sound'} saved={false} />}>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
          <div className="flex min-w-0 items-center gap-3">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-line bg-surface">
              {soundOn ? <Volume2 size={18} className="text-accent-ink" aria-hidden /> : <VolumeX size={18} className="text-ink-3" aria-hidden />}
            </span>
            <div className="min-w-0">
              <p id="sound-label" className="text-[13.5px] font-medium text-ink">
                Play sound effects
              </p>
              <p id="sound-desc" className="mt-0.5 text-[12px] leading-snug text-ink-3">
                {soundOn ? 'On for this account. Your device volume still applies.' : 'Off. Tidemark stays silent.'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" className="btn btn-sm tactile" disabled={!soundOn} onClick={() => playSound('medal')} title={soundOn ? 'Play the medal chime' : 'Turn sound effects on first'}>
              <Music2 size={14} aria-hidden /> Test chime
            </button>
            <Switch on={soundOn} disabled={saving === 'ui_sound'} labelledBy="sound-label" describedBy="sound-desc" onChange={setSound} />
          </div>
        </div>
      </Group>

      <Group id="companion" title="Tide companion" sub="Tide, your studio Fox/Shiba training companion, cheers you on in Coach, Progress and celebrations. Tide grows stronger with your consistency, never rounder or thinner." aside={<AutoSaveStatus busy={saving === 'ui_mascot'} saved={false} />}>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
          <div className="flex min-w-0 items-center gap-3">
            <TideAvatar stage={tide.data?.mascot.stage} mood={mascotOn ? 'celebrating' : 'idle'} size={48} className={cx('shrink-0 transition-opacity', !mascotOn && 'opacity-40')} />
            <div className="min-w-0">
              <p id="mascot-label" className="text-[13.5px] font-medium text-ink">
                Show Tide
              </p>
              <p id="mascot-desc" className="mt-0.5 text-[12px] leading-snug text-ink-3">
                {mascotOn ? 'Tide appears beside your progress.' : 'Hidden. Rings, medals and streaks still count.'}
              </p>
            </div>
          </div>
          <Switch
            on={mascotOn}
            disabled={saving === 'ui_mascot'}
            labelledBy="mascot-label"
            describedBy="mascot-desc"
            onChange={(next) => {
              if (next) playSound('tap');
              void onSave('ui_mascot', { ui: { mascot_enabled: next } }, next ? 'Tide is back' : 'Tide hidden');
            }}
          />
        </div>
        {tide.data ? <CompanionStudio compact level={tide.data.level} stage={tide.data.mascot.stage} unlocks={tide.data.unlocks} />
          : tide.error ? <LoadError error={tide.error} what="your companion studio" onRetry={tide.reload} /> : <SkeletonRows rows={2} />}
      </Group>

      <Group id="training-defaults" title="Training defaults" sub="Fluid unit lives under Profile & Units. The rest default is stored with your account so the Coach and connected apps can use it." aside={<AutoSaveStatus busy={saving === 'rest_default'} saved={false} />}>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5">
          <div className="min-w-0">
            <p className="text-[13.5px] font-medium text-ink">Default rest between sets</p>
            <p className="mt-0.5 text-[12px] leading-snug text-ink-3">{restDefault === null ? 'Not set.' : `${restDefault} s`}</p>
          </div>
          <Segmented
            label="Default rest between sets"
            size="sm"
            value={restDefault !== null && (REST_DEFAULTS as readonly number[]).includes(restDefault) ? String(restDefault) : null}
            onChange={(v) => void onSave('rest_default', { preferences: { 'training.rest_timer_default_s': Number(v) } }, `Default rest ${v} s`)}
            options={REST_DEFAULTS.map((n) => ({ value: String(n), label: `${n}s` }))}
          />
        </div>
      </Group>

      <details className="band hidden sm:block">
        <summary className="eyebrow link-target flex w-full cursor-pointer list-none items-center justify-between">
          <span>Keyboard shortcuts</span>
          <span className="text-[12px] font-medium normal-case tracking-normal text-ink-3">Show</span>
        </summary>
        <dl className="mt-3 grid gap-x-8 gap-y-2 sm:grid-cols-2">
          <Shortcut keys={['⌘', 'K']} alt="Ctrl K">
            Open Coach
          </Shortcut>
          <Shortcut keys={['Enter']}>Log from Quick-Log bar</Shortcut>
          <Shortcut keys={['Shift', 'Enter']}>Stage before logging</Shortcut>
          <Shortcut keys={['Esc']}>Close sheet or readout</Shortcut>
          <Shortcut keys={['←', '→']}>Scrub focused chart</Shortcut>
          <Shortcut keys={['Space']}>Select muscle or plate</Shortcut>
        </dl>
      </details>
    </>
  );
}

function ShellCard({ on, name, blurb, onPick, children }: { on: boolean; name: string; blurb: string; onPick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      onClick={onPick}
      className={cx('tactile flex w-full min-w-0 items-center gap-3.5 rounded-xl border px-3.5 py-3 text-left transition-colors', on ? 'border-accent bg-accent-soft' : 'border-line bg-elevated hover:border-line-strong')}
    >
      <svg viewBox="0 0 100 60" className={cx('h-[50px] w-[82px] shrink-0 rounded-lg bg-surface sm:h-[54px] sm:w-[90px]', on ? 'text-accent' : 'text-ink-3')} aria-hidden>
        {children}
      </svg>
      <span className="min-w-0">
        <span className="flex flex-wrap items-center gap-2 text-[14.5px] font-semibold text-ink">
          {name} {on ? <span className="chip chip-accent">active</span> : null}
        </span>
        <span className="mt-0.5 block text-[12px] leading-snug text-ink-3">{blurb}</span>
      </span>
    </button>
  );
}

function Shortcut({ keys, alt, children }: { keys: string[]; alt?: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <dt className="text-[12.5px] text-ink-2">{children}</dt>
      <dd className="flex shrink-0 items-center gap-1" title={alt}>
        {keys.map((k) => (
          <Kbd key={k}>{k}</Kbd>
        ))}
      </dd>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── coach

function CoachPanel({ preferences, saving, onSave }: { preferences: SettingsView['preferences']; saving: string | null; onSave: (key: string, patch: SettingsPatch, label: string) => void }) {
  const mode = COACH_MODES.find((m) => m.value === preferences['coach.default_mode'])?.value ?? 'quick_log';
  const auto = preferences['agent.auto_execute_tier1'] === true;

  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[13.5px] font-medium text-ink">Default mode</p>
        <select
          className="input input-sm !w-[160px] sm:hidden"
          aria-label="Default Coach mode"
          value={mode}
          onChange={(e) => onSave('coach_mode', { preferences: { 'coach.default_mode': e.target.value as ServerCoachMode } }, 'Default Coach mode saved')}
        >
          {COACH_MODES.map((m) => (
            <option key={m.value} value={m.value}>
              {m.label}
            </option>
          ))}
        </select>
        <div className="hidden sm:block">
          <Segmented label="Default Coach mode" size="sm" value={mode} onChange={(v) => onSave('coach_mode', { preferences: { 'coach.default_mode': v } }, 'Default Coach mode saved')} options={COACH_MODES} />
        </div>
      </div>

      <div className="mt-4 flex items-center justify-between gap-4 border-t border-line pt-4">
        <div className="min-w-0">
          <p id="auto-log-label" className="text-[13.5px] font-medium text-ink">
            Log routine entries
          </p>
          <p id="auto-log-desc" className="mt-0.5 max-w-[54ch] text-[12px] leading-snug text-ink-3">
            Auto-log meals, sets, and weigh-ins with Undo. Goals and deletions always ask.
          </p>
        </div>
        <Switch
          on={auto}
          disabled={saving === 'coach_auto'}
          labelledBy="auto-log-label"
          describedBy="auto-log-desc"
          onChange={(next) => onSave('coach_auto', { preferences: { 'agent.auto_execute_tier1': next } }, next ? 'Auto-log enabled' : 'Coach will ask first')}
        />
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── team & invites

/** How people get onto this instance, in one line. */
function AccessSummary({ instance }: { instance: SettingsView['instance'] }) {
  const multi = instance.mode === 'multi_user';
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <span className={cx('chip', multi ? 'chip-accent' : 'chip-dashed')}>{multi ? 'Invite-only' : 'Single-user'}</span>
      <p className="min-w-0 text-[13px] leading-snug text-ink-2">
        {multi ? (
          'New accounts need an invite from an owner or admin. There is no public sign-up.'
        ) : (
          <>
            One account on this instance. Set <code className="num text-[12px] text-ink">CADENCE_MODE=multi_user</code> to invite others.
          </>
        )}
      </p>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── about

function AboutPanel({ data }: { data: SettingsView }) {
  const i = data.instance;
  return (
    <div className="min-w-0">
      <dl className="divide-y divide-line">
        <Row label="Product">
          Tidemark <span className="num text-ink-3">{i.version}</span>
        </Row>
        <Row label="Mode">{i.mode === 'multi_user' ? 'Multi-user' : 'Single user'}</Row>
        <Row label="Public URL">
          <span className="num break-all">{i.public_url || '—'}</span>
        </Row>
        <Row label="USDA FoodData Central">{i.usda_api_configured ? 'API key configured' : 'Bundled dataset'}</Row>
        <Row label="Open Food Facts">{i.off_enabled ? 'On' : 'Off'}</Row>
      </dl>
    </div>
  );
}
