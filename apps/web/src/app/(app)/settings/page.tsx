'use client';

import { Loader2 } from 'lucide-react';
import { useCallback, useEffect, useState, type KeyboardEvent, type ReactNode } from 'react';
import { api, notifyDataChanged, type ServerCoachMode, type SettingsPatch, type SettingsView } from '../../../lib/client/api';
import { toNumber } from '../../../lib/client/format';
import { useApi } from '../../../lib/client/hooks';
import { setPrefs, usePrefs, type Shell, type Theme } from '../../../lib/client/prefs';
import { AccountSecurity, InstallPanel, InvitesPanel, MembersPanel, Row } from '../../../components/settings/Account';
import { ACTIVITY_LEVELS, cmToFtIn, ftInToCm } from '../../../components/settings/coach-profile';
import { CoachProfilePanel, RerunOnboarding } from '../../../components/settings/CoachProfile';
import { AiPermissionsPanel, McpConnect, McpPanel, ModelsPanel } from '../../../components/settings/Connections';
import { ExportPanel, OutboxInspector } from '../../../components/settings/DataPanels';
import { useSession } from '../../../components/shell/ShellFrame';
import { useToast } from '../../../components/ui/Toast';
import { cx, Field, Kbd, LoadError, PageHeader, Segmented, SkeletonRows, ViewTabs } from '../../../components/ui/kit';

type Profile = SettingsView['profile'];

/**
 * Settings is one category at a time — never a wall of sections. Each category answers one question, so the
 * page under a tab is short enough to read without scrolling past unrelated controls.
 */
type Category = 'profile' | 'units' | 'appearance' | 'coach' | 'models' | 'apps' | 'data' | 'account' | 'invites';

const CATEGORIES: { id: Category; label: string; adminOnly?: boolean }[] = [
  { id: 'profile', label: 'Profile' },
  { id: 'units', label: 'Units' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'coach', label: 'Coach' },
  { id: 'models', label: 'Models' },
  { id: 'apps', label: 'Apps' },
  { id: 'data', label: 'Data' },
  { id: 'account', label: 'Account' },
  { id: 'invites', label: 'Team & invites', adminOnly: true },
];

/** Older links still resolve: they open the owning category and, where one exists, scroll to the section. */
const LEGACY_ANCHORS: Record<string, { category: Category; anchor?: string }> = {
  general: { category: 'profile' },
  'coach-preferences': { category: 'coach' },
  permissions: { category: 'models', anchor: 'permissions' },
  export: { category: 'data', anchor: 'export' },
  offline: { category: 'data', anchor: 'offline' },
  security: { category: 'account' },
  about: { category: 'account', anchor: 'about' },
  install: { category: 'account', anchor: 'install' },
  mcp: { category: 'apps' },
  onboarding: { category: 'profile', anchor: 'onboarding' },
};

interface Route {
  category: Category;
  /** A section inside the category to scroll to (deep links only). */
  anchor: string | null;
}

/** Only known ids are honoured; anything else in the hash is ignored. */
function parseHash(hash: string): Route | null {
  const raw = hash.replace(/^#/, '');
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
  const settings = useApi('settings', (signal) => api.settings.get(signal));
  const data = settings.data;
  const [saving, setSaving] = useState<string | null>(null);
  const [route, setRoute] = useState<Route>({ category: 'profile', anchor: null });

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

  const select = useCallback((category: Category) => {
    setRoute({ category, anchor: null });
    window.history.replaceState(null, '', `#${category}`);
    window.scrollTo({ top: 0 });
  }, []);

  const save = async (key: string, patch: SettingsPatch, label: string) => {
    setSaving(key);
    try {
      const next = await api.settings.patch(patch);
      settings.setData(next);
      notifyDataChanged();
      toast.push({ title: label, tone: 'ok', ttlMs: 2200 });
      return true;
    } catch (error) {
      toast.fail('That setting was not saved', error);
      return false;
    } finally {
      setSaving(null);
    }
  };

  const isOwner = data?.account.role === 'owner';
  const isAdmin = data ? isOwner || data.account.role === 'admin' : false;
  const categories = CATEGORIES.filter((c) => !c.adminOnly || isAdmin);
  // A member who follows an `#invites` link lands on Profile instead of an empty view.
  const active: Category = categories.some((c) => c.id === route.category) ? route.category : 'profile';
  const activeLabel = categories.find((c) => c.id === active)?.label ?? 'Settings';

  // Section anchors: once the category has rendered, bring the section into view.
  const anchor = data ? route.anchor : null;
  useEffect(() => {
    if (anchor) document.getElementById(anchor)?.scrollIntoView({ block: 'start' });
  }, [anchor]);

  return (
    <div>
      <PageHeader
        eyebrow="Settings"
        title={
          <>
            Make it <span className="display-italic">yours</span>.
          </>
        }
      />

      {settings.initial ? (
        <SkeletonRows rows={6} />
      ) : !data ? (
        <LoadError error={settings.error} what="your settings" onRetry={settings.reload} />
      ) : (
        <div className="grid gap-x-10 gap-y-6 lg:grid-cols-[176px_minmax(0,1fr)]">
          {/* Phones and tablets: the underline tab bar, pinned under the header */}
          <div className="sticky top-[56px] z-20 -mx-4 bg-bg/92 px-4 backdrop-blur-md md:-mx-6 md:px-6 lg:hidden">
            <ViewTabs label="Settings categories" value={active} onChange={select} options={categories.map((c) => ({ value: c.id, label: c.label }))} />
          </div>

          {/* Desktop: the same tabs as a sticky rail */}
          <CategoryRail categories={categories} active={active} onSelect={select} />

          <div role="tabpanel" aria-label={activeLabel} key={active} className="animate-enter min-w-0">
            {active === 'profile' ? (
              <>
                <Group title="Profile" sub="Who you are, and the inputs behind your starting energy estimate.">
                  <ProfileForm key={`${data.account.user_id}:${data.profile.length_unit}`} profile={data.profile} busy={saving === 'profile'} onSave={(patch) => save('profile', patch, 'Profile saved')} />
                </Group>
                <Group title="Coaching context" sub="What the Coach knows about your goal, training and food. It reaches any model or assistant app you connect.">
                  <CoachProfilePanel preferences={data.preferences} busy={saving === 'coach_profile'} onSave={(patch) => save('coach_profile', patch, 'Coaching context saved')} />
                </Group>
                <Group id="onboarding" title="Setup guide">
                  <RerunOnboarding />
                </Group>
              </>
            ) : null}

            {active === 'units' ? (
              <Group title="Units" sub="Applies across supported views.">
                <UnitsPanel profile={data.profile} saving={saving} onSave={(key, profile, label) => void save(key, { profile }, label)} />
              </Group>
            ) : null}

            {active === 'appearance' ? (
              <Group title="Appearance" sub="Layout and theme on this device.">
                <AppearancePanel onMirror={(ui) => void api.settings.patch({ ui }).catch(() => undefined)} />
              </Group>
            ) : null}

            {active === 'coach' ? (
              <Group title="Coach" sub="How the Coach behaves when you ask or log.">
                <CoachPanel preferences={data.preferences} saving={saving} onSave={(key, patch, label) => void save(key, patch, label)} />
              </Group>
            ) : null}

            {active === 'models' ? (
              <>
                <Group title="AI models" sub="Bring your own model. Typed logging works without one.">
                  <ModelsPanel />
                </Group>
                <Group id="permissions" title="Remote AI permissions" sub="What may be sent to a third-party model. Local models never need these.">
                  <AiPermissionsPanel />
                </Group>
              </>
            ) : null}

            {active === 'apps' ? (
              <>
                <Group title="Connect ChatGPT or Claude (MCP)" sub="Talk to your own Tidemark data from an assistant you already pay for.">
                  <McpConnect publicUrl={data.instance.public_url} multiUser={data.instance.mode === 'multi_user'} />
                </Group>
                <Group title="Connected apps" sub="MCP clients that can read or log on your behalf.">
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
                <Group title="Account & security">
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
                <Group id="about" title="About this instance">
                  <AboutPanel data={data} />
                </Group>
              </>
            ) : null}

            {active === 'invites' ? (
              <>
                <Group title="Access">
                  <AccessSummary instance={data.instance} />
                </Group>
                <Group title="Invites" sub={isOwner ? 'Invite a member or an admin. Each link works once.' : 'Invite a member. Each link works once.'}>
                  <InvitesPanel instance={data.instance} isOwner={isOwner} />
                </Group>
                {isOwner ? (
                  <Group title="Members" sub="Everyone with an account on this instance.">
                    <MembersPanel currentUserId={data.account.user_id} />
                  </Group>
                ) : null}
              </>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}

/** The desktop category rail: a vertical tab list with the same underline grammar turned on its side. */
function CategoryRail({ categories, active, onSelect }: { categories: readonly { id: Category; label: string }[]; active: Category; onSelect: (category: Category) => void }) {
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = categories.findIndex((c) => c.id === active);
    const last = categories.length - 1;
    const to = event.key === 'ArrowDown' ? (at >= last ? 0 : at + 1) : event.key === 'ArrowUp' ? (at <= 0 ? last : at - 1) : event.key === 'Home' ? 0 : event.key === 'End' ? last : -1;
    const next = categories[to];
    if (!next) return;
    event.preventDefault();
    onSelect(next.id);
    event.currentTarget.querySelector<HTMLElement>(`[data-category="${next.id}"]`)?.focus();
  };
  return (
    <div role="tablist" aria-label="Settings categories" aria-orientation="vertical" onKeyDown={onKeyDown} className="sticky top-24 hidden self-start border-l border-line lg:block">
      {categories.map((c) => {
        const on = c.id === active;
        return (
          <button
            key={c.id}
            type="button"
            role="tab"
            aria-selected={on}
            tabIndex={on ? 0 : -1}
            data-category={c.id}
            onClick={() => onSelect(c.id)}
            className={cx(
              '-ml-px flex min-h-9 w-full items-center border-l-2 pl-3.5 pr-2 text-left text-[13.5px] font-semibold transition-colors duration-150',
              on ? 'border-accent text-ink' : 'border-transparent text-ink-3 hover:text-ink',
            )}
          >
            {c.label}
          </button>
        );
      })}
    </div>
  );
}

/** One titled band inside a category. Bands are separated by a hairline only — never framed. */
function Group({ id, title, sub, children }: { id?: string; title: string; sub?: string; children: ReactNode }) {
  return (
    <section id={id} aria-label={title} className="band scroll-mt-32 py-8 first:border-t-0 first:pt-0 last:pb-0 lg:scroll-mt-24">
      <header className="mb-5">
        <h2 className="text-[16px] font-semibold tracking-[-0.015em] text-ink">{title}</h2>
        {sub ? <p className="mt-0.5 text-[12.5px] leading-snug text-ink-3">{sub}</p> : null}
      </header>
      {children}
    </section>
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

  const year = new Date().getFullYear();
  const birthN = birth.trim() === '' ? null : toNumber(birth);
  const feetN = toNumber(feet);
  const inchesN = inches.trim() === '' ? 0 : toNumber(inches);
  const heightTyped = imperial ? feet.trim() !== '' || inches.trim() !== '' : height.trim() !== '';
  const typedCm = !heightTyped ? null : imperial ? (feetN !== null && inchesN !== null ? ftInToCm(feetN, inchesN) : null) : toNumber(height);
  // Feet and inches round-trip to the nearest inch; untouched, they must not read as a change to the stored height.
  const unchangedImperial = imperial && profile.height_cm !== null && feet === String(cmToFtIn(profile.height_cm).ft) && inches === String(cmToFtIn(profile.height_cm).inch);
  const heightN = unchangedImperial ? profile.height_cm : typedCm;
  const birthBad = birth.trim() !== '' && (birthN === null || !Number.isInteger(birthN) || birthN < 1900 || birthN > year);
  const heightBad = heightTyped && (heightN === null || heightN < 50 || heightN > 272);
  const dirty =
    name.trim() !== (profile.display_name ?? '') ||
    timezone.trim() !== profile.timezone ||
    birthN !== profile.birth_year ||
    heightN !== profile.height_cm ||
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
    await onSave({
      display_name: name.trim() === '' ? null : name.trim(),
      timezone: timezone.trim(),
      profile: { birth_year: birthN, height_cm: heightN, sex_for_energy_equations: sex, activity_level: activity },
    });
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Display name">
          <input className="input" maxLength={80} autoComplete="nickname" value={name} onChange={(e) => setName(e.target.value)} placeholder="Your name" />
        </Field>
        <Field label="Time zone">
          <input className="input num text-[13.5px]" spellCheck={false} value={timezone} onChange={(e) => setTimezone(e.target.value)} placeholder="America/New_York" />
          {deviceZone && deviceZone !== timezone ? (
            <button type="button" className="mt-1 text-[11.5px] font-semibold text-accent-ink underline-offset-2 hover:underline" onClick={() => setTimezone(deviceZone)}>
              Use device: {deviceZone}
            </button>
          ) : null}
        </Field>
        <Field label="Birth year" hint={birthBad ? <span className="text-err">1900–{year}.</span> : undefined}>
          <input className="input input-num" inputMode="numeric" placeholder="—" aria-invalid={birthBad} value={birth} onChange={(e) => setBirth(e.target.value)} />
        </Field>
        {imperial ? (
          <div>
            <span className="label">Height (ft / in)</span>
            <span className="flex gap-2">
              <input className="input input-num" inputMode="numeric" placeholder="ft" aria-label="Height, feet" aria-invalid={heightBad} value={feet} onChange={(e) => setFeet(e.target.value)} />
              <input className="input input-num" inputMode="decimal" placeholder="in" aria-label="Height, inches" aria-invalid={heightBad} value={inches} onChange={(e) => setInches(e.target.value)} />
            </span>
            {heightBad ? <span className="mt-1 block text-[11.5px] text-err">1 ft 8 in – 8 ft 11 in.</span> : null}
          </div>
        ) : (
          <Field label="Height (cm)" hint={heightBad ? <span className="text-err">50–272 cm.</span> : undefined}>
            <input className="input input-num" inputMode="decimal" placeholder="—" aria-invalid={heightBad} value={height} onChange={(e) => setHeight(e.target.value)} />
          </Field>
        )}
      </div>

      <div className="mt-5 grid gap-x-4 gap-y-5 sm:grid-cols-2">
        <div>
          <span className="label">Sex (energy equation)</span>
          <Segmented
            label="Sex used in the energy equation"
            value={sex ?? 'unset'}
            onChange={(v) => setSex(v === 'unset' ? null : v)}
            options={[
              { value: 'female', label: 'Female' },
              { value: 'male', label: 'Male' },
              { value: 'unset', label: 'Not set' },
            ]}
          />
          <p className="mt-1.5 text-[11.5px] leading-snug text-ink-3">Used only to pick the constant in the Mifflin-St Jeor starting estimate. Not set uses the midpoint.</p>
        </div>
        <div>
          <span className="label">Baseline activity</span>
          <select
            className="input input-sm sm:hidden"
            aria-label="Activity level"
            value={activity ?? 'moderate'}
            onChange={(e) => setActivity(e.target.value as Profile['activity_level'])}
          >
            {ACTIVITY_LEVELS.map((a) => (
              <option key={a.value} value={a.value}>
                {a.label}
              </option>
            ))}
          </select>
          <div className="hidden sm:block">
            <Segmented label="Activity level" size="sm" value={activity} onChange={setActivity} options={ACTIVITY_LEVELS} />
          </div>
          <p className="mt-1.5 text-[11.5px] leading-snug text-ink-3">Starting prior until diary and scale data take over.</p>
        </div>
      </div>

      {error ? <p className="mt-3 text-[12.5px] text-err">{error}</p> : null}
      <div className="mt-6 flex items-center justify-between gap-3">
        <p className="text-[11.5px] text-ink-3">{dirty ? 'Unsaved changes' : 'Up to date'}</p>
        <button type="submit" className="btn btn-primary tactile" disabled={!dirty || busy || birthBad || heightBad}>
          {busy ? <Loader2 size={14} className="animate-spin" /> : null} Save profile
        </button>
      </div>
    </form>
  );
}

// ─────────────────────────────────────────────────────────────── units

function UnitsPanel({ profile, saving, onSave }: { profile: Profile; saving: string | null; onSave: (key: string, profile: Partial<Profile>, label: string) => void }) {
  const system = (s: Profile['unit_system']): Partial<Profile> =>
    s === 'metric' ? { unit_system: s, body_weight_unit: 'kg', load_unit: 'kg', length_unit: 'cm', distance_unit: 'km' } : { unit_system: s, body_weight_unit: 'lb', load_unit: 'lb', length_unit: 'in', distance_unit: 'mi' };

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-4">
        <div>
          <p className="text-[13.5px] font-medium text-ink">System preset</p>
          <p className="text-[11.5px] text-ink-3">Sets every unit below at once.</p>
        </div>
        <Segmented
          label="Unit system"
          tone="accent"
          value={profile.unit_system}
          onChange={(v) => onSave('unit_system', system(v), v === 'metric' ? 'Metric units' : 'Imperial units')}
          options={[
            { value: 'metric', label: 'Metric' },
            { value: 'imperial', label: 'Imperial' },
          ]}
        />
      </div>
      <dl className={cx('divide-y divide-line', saving?.startsWith('unit') && 'opacity-70 transition-opacity')}>
        <UnitRow label="Body weight">
          <Segmented label="Body weight unit" size="sm" value={profile.body_weight_unit} onChange={(v) => onSave('unit_bw', { body_weight_unit: v }, 'Body weight unit saved')} options={[{ value: 'kg', label: 'kg' }, { value: 'lb', label: 'lb' }, { value: 'st', label: 'st' }]} />
        </UnitRow>
        <UnitRow label="Barbell & plate loads">
          <Segmented label="Load unit" size="sm" value={profile.load_unit} onChange={(v) => onSave('unit_load', { load_unit: v }, 'Load unit saved')} options={[{ value: 'kg', label: 'kg' }, { value: 'lb', label: 'lb' }]} />
        </UnitRow>
        <UnitRow label="Lengths">
          <Segmented label="Length unit" size="sm" value={profile.length_unit} onChange={(v) => onSave('unit_len', { length_unit: v }, 'Length unit saved')} options={[{ value: 'cm', label: 'cm' }, { value: 'in', label: 'in' }]} />
        </UnitRow>
        <UnitRow label="Distance & pace">
          <Segmented label="Distance unit" size="sm" value={profile.distance_unit} onChange={(v) => onSave('unit_dist', { distance_unit: v }, 'Distance unit saved')} options={[{ value: 'km', label: 'km' }, { value: 'mi', label: 'mi' }]} />
        </UnitRow>
        <UnitRow label="Energy">
          <Segmented label="Energy unit" size="sm" value={profile.energy_unit} onChange={(v) => onSave('unit_energy', { energy_unit: v }, 'Energy unit saved')} options={[{ value: 'kcal', label: 'kcal' }, { value: 'kJ', label: 'kJ' }]} />
        </UnitRow>
        <UnitRow label="Week starts on">
          <Segmented
            label="First day of the week"
            size="sm"
            value={String(profile.week_start)}
            onChange={(v) => onSave('unit_week', { week_start: Number(v) }, 'Week start saved')}
            options={[
              { value: '1', label: 'Mon' },
              { value: '6', label: 'Sat' },
              { value: '7', label: 'Sun' },
            ]}
          />
        </UnitRow>
        <UnitRow label="Day ends at" hint="Late logs before this time count toward the previous day.">
          <select
            className="input input-sm !w-[132px] sm:hidden"
            aria-label="Day boundary"
            value={String(profile.day_boundary_minutes)}
            onChange={(e) => onSave('unit_day', { day_boundary_minutes: Number(e.target.value) }, 'Day boundary saved')}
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
              onChange={(v) => onSave('unit_day', { day_boundary_minutes: Number(v) }, 'Day boundary saved')}
              options={DAY_BOUNDARIES.map((m) => ({ value: String(m), label: m === 0 ? 'Midnight' : `${m / 60}am` }))}
            />
          </div>
        </UnitRow>
      </dl>
    </div>
  );
}

function UnitRow({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
      <dt className="min-w-0">
        <span className="block text-[13.5px] font-medium text-ink">{label}</span>
        {hint ? <span className="block text-[11.5px] text-ink-3">{hint}</span> : null}
      </dt>
      <dd className="shrink-0">{children}</dd>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── appearance

function AppearancePanel({ onMirror }: { onMirror: (ui: { shell?: Shell; theme?: Theme }) => void }) {
  const prefs = usePrefs();
  const pickShell = (shell: Shell) => {
    setPrefs({ shell });
    onMirror({ shell });
  };
  const pickTheme = (theme: Theme) => {
    setPrefs({ theme });
    onMirror({ theme });
  };

  return (
    <div>
      <span className="label">Today layout</span>
      <div role="radiogroup" aria-label="Layout shell" className="grid gap-3 sm:grid-cols-2">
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
              <circle cx={18} cy={y + 4} r={3} fill="currentColor" opacity={i === 2 ? 1 : 0.5} />
              <rect x={28} y={y} width={i === 2 ? 62 : 48 - i * 4} height={8} rx={3} fill="currentColor" opacity={i === 2 ? 0.75 : 0.3} />
            </g>
          ))}
        </ShellCard>
      </div>

      <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
        <p className="text-[13.5px] font-medium text-ink">Theme</p>
        <Segmented
          label="Theme"
          value={prefs.theme}
          onChange={pickTheme}
          options={[
            { value: 'light', label: 'Light' },
            { value: 'dark', label: 'Dark' },
          ]}
        />
      </div>

      <details className="mt-5 hidden border-t border-line pt-4 sm:block">
        <summary className="eyebrow flex cursor-pointer list-none items-center justify-between">
          <span>Keyboard shortcuts</span>
          <span className="text-[11px] font-medium normal-case tracking-normal text-ink-3">Show</span>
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
    </div>
  );
}

function ShellCard({ on, name, blurb, onPick, children }: { on: boolean; name: string; blurb: string; onPick: () => void; children: ReactNode }) {
  return (
    <button type="button" role="radio" aria-checked={on} onClick={onPick} className={cx('tactile flex items-center gap-3.5 rounded-xl border px-3.5 py-3 text-left transition-colors', on ? 'border-accent bg-accent-soft/40' : 'border-line/80 hover:border-line-strong')}>
      <svg viewBox="0 0 100 60" className={cx('h-[54px] w-[90px] shrink-0 rounded-lg bg-surface', on ? 'text-accent' : 'text-ink-3')} aria-hidden>
        {children}
      </svg>
      <span className="min-w-0">
        <span className="flex items-center gap-2 text-[14.5px] font-semibold text-ink">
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
  const storedTarget = typeof preferences['hydration.target_ml'] === 'number' ? preferences['hydration.target_ml'] : null;
  const [water, setWater] = useState<string | null>(null);
  const waterN = water !== null ? toNumber(water) : storedTarget;
  const waterBad = water !== null && water.trim() !== '' && (waterN === null || !Number.isInteger(waterN) || waterN < 500 || waterN > 10000);

  return (
    <div>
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
        <button
          type="button"
          role="switch"
          aria-checked={auto}
          aria-labelledby="auto-log-label"
          aria-describedby="auto-log-desc"
          disabled={saving === 'coach_auto'}
          onClick={() => onSave('coach_auto', { preferences: { 'agent.auto_execute_tier1': !auto } }, !auto ? 'Auto-log enabled' : 'Coach will ask first')}
          className={cx(
            'relative inline-flex h-[26px] w-[44px] shrink-0 items-center rounded-full border transition-colors duration-200 ease-out disabled:opacity-50',
            auto ? 'border-accent bg-accent' : 'border-line-strong bg-sunken',
          )}
        >
          <span
            className="pointer-events-none block h-[20px] w-[20px] rounded-full bg-elevated shadow-sm transition-transform duration-200 ease-out"
            style={{ transform: auto ? 'translateX(20px)' : 'translateX(2px)' }}
          />
        </button>
      </div>

      <form
        className="mt-4 flex flex-wrap items-end justify-between gap-3 border-t border-line pt-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (water !== null && !waterBad && waterN !== null) {
            onSave('water', { preferences: { 'hydration.target_ml': waterN } }, 'Water target saved');
            setWater(null);
          }
        }}
      >
        <div>
          <p className="text-[13.5px] font-medium text-ink">Daily water target</p>
          {waterBad ? <p className="text-[11.5px] text-err">Enter 500–10,000 ml.</p> : null}
        </div>
        <span className="flex items-center gap-1.5">
          <input className="input input-sm input-num !w-[92px]" inputMode="numeric" placeholder="—" aria-label="Daily water target in millilitres" aria-invalid={waterBad} value={water ?? (storedTarget !== null ? String(storedTarget) : '')} onChange={(e) => setWater(e.target.value)} />
          <span className="text-[12px] text-ink-3">ml</span>
          <button type="submit" className="btn btn-sm tactile" disabled={water === null || waterBad || waterN === null || waterN === storedTarget || saving === 'water'}>
            {saving === 'water' ? <Loader2 size={13} className="animate-spin" /> : null} Save
          </button>
        </span>
      </form>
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
    <div>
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
