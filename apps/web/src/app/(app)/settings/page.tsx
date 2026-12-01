'use client';

import type { SettingsDto } from '@cadence/contracts';
import { Loader2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { api, notifyDataChanged, type ServerCoachMode, type SettingsPatch } from '../../../lib/client/api';
import { toNumber } from '../../../lib/client/format';
import { useApi } from '../../../lib/client/hooks';
import { setPrefs, usePrefs, type Shell, type Theme } from '../../../lib/client/prefs';
import { AccountSecurity, InvitesPanel, Row } from '../../../components/settings/Account';
import { McpPanel, ModelsPanel } from '../../../components/settings/Connections';
import { ExportPanel, OutboxInspector } from '../../../components/settings/DataPanels';
import { useSession } from '../../../components/shell/ShellFrame';
import { useToast } from '../../../components/ui/Toast';
import { cx, Field, Kbd, LoadError, PageHeader, SectionHead, Segmented, Skeleton, SkeletonRows } from '../../../components/ui/kit';

type Profile = SettingsDto['profile'];

const NAV: { id: string; label: string; adminOnly?: boolean }[] = [
  { id: 'profile', label: 'Profile' },
  { id: 'units', label: 'Units' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'coach', label: 'Coach' },
  { id: 'models', label: 'AI models' },
  { id: 'apps', label: 'Connected apps' },
  { id: 'export', label: 'Export' },
  { id: 'offline', label: 'Offline outbox' },
  { id: 'account', label: 'Account' },
  { id: 'invites', label: 'Invites', adminOnly: true },
  { id: 'about', label: 'About' },
];

const ACTIVITY: { value: NonNullable<Profile['activity_level']>; label: string; tip: string }[] = [
  { value: 'sedentary', label: 'Sedentary', tip: 'Desk job, little deliberate exercise' },
  { value: 'light', label: 'Light', tip: 'Light exercise 1–3 days/wk' },
  { value: 'moderate', label: 'Moderate', tip: 'Moderate exercise 3–5 days/wk' },
  { value: 'active', label: 'Active', tip: 'Hard exercise 6–7 days/wk' },
  { value: 'very_active', label: 'Very active', tip: 'Physical job plus training' },
];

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
  const [activeNav, setActiveNav] = useState('profile');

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

  const isAdmin = data ? data.account.role === 'owner' || data.account.role === 'admin' : false;
  const nav = NAV.filter((n) => !n.adminOnly || isAdmin);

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
        <div className="space-y-6">
          <Skeleton className="h-[260px] w-full rounded-3xl" />
          <SkeletonRows rows={5} />
        </div>
      ) : !data ? (
        <LoadError error={settings.error} what="your settings" onRetry={settings.reload} />
      ) : (
        <div className="grid gap-8 lg:grid-cols-[190px_1fr] lg:gap-10">
          <nav
            aria-label="Settings sections"
            className="no-scrollbar sticky top-[56px] z-20 -mx-4 flex gap-1.5 overflow-x-auto border-b border-line bg-bg/92 px-4 py-2 backdrop-blur-md lg:top-24 lg:mx-0 lg:block lg:self-start lg:space-y-0.5 lg:overflow-visible lg:border-0 lg:bg-transparent lg:px-0 lg:py-0 lg:backdrop-blur-none"
          >
            {nav.map((n) => {
              const on = activeNav === n.id;
              return (
                <a
                  key={n.id}
                  href={`#${n.id}`}
                  onClick={() => setActiveNav(n.id)}
                  className={cx(
                    'shrink-0 whitespace-nowrap rounded-lg px-3 py-1.5 text-[13px] font-medium transition-colors lg:block',
                    on ? 'bg-surface text-ink' : 'text-ink-2 hover:bg-surface/60 hover:text-ink',
                  )}
                >
                  {n.label}
                </a>
              );
            })}
          </nav>

          <div className="min-w-0 space-y-12">
            <Section id="profile" index="01" title="Profile">
              <ProfileForm key={data.account.user_id} profile={data.profile} busy={saving === 'profile'} onSave={(patch) => save('profile', patch, 'Profile saved')} />
            </Section>

            <Section id="units" index="02" title="Units">
              <UnitsPanel profile={data.profile} saving={saving} onSave={(key, profile, label) => void save(key, { profile }, label)} />
            </Section>

            <Section id="appearance" index="03" title="Appearance">
              <AppearancePanel onMirror={(ui) => void api.settings.patch({ ui }).catch(() => undefined)} />
            </Section>

            <Section id="coach" index="04" title="Coach">
              <CoachPanel preferences={data.preferences} saving={saving} onSave={(key, patch, label) => void save(key, patch, label)} />
            </Section>

            <Section id="models" index="05" title="AI models">
              <ModelsPanel />
            </Section>

            <Section id="apps" index="06" title="Connected apps">
              <McpPanel publicUrl={data.instance.public_url || (typeof window !== 'undefined' ? window.location.origin : '')} />
            </Section>

            <Section id="export" index="07" title="Export">
              <ExportPanel />
            </Section>

            <Section id="offline" index="08" title="Offline outbox">
              <OutboxInspector />
            </Section>

            <Section id="account" index="09" title="Account & security">
              <AccountSecurity account={data.account} username={session.user?.username ?? null} isDemo={session.user?.is_demo === true} />
            </Section>

            {isAdmin ? (
              <Section id="invites" index="10" title="Multi-user & invites">
                <InvitesPanel instance={data.instance} />
              </Section>
            ) : null}

            <Section id="about" index={isAdmin ? '11' : '10'} title="About">
              <AboutPanel data={data} />
            </Section>
          </div>
        </div>
      )}
    </div>
  );
}

function Section({ id, index, title, sub, children }: { id: string; index: string; title: string; sub?: string; children: ReactNode }) {
  return (
    <section id={id} aria-label={title} className="scroll-mt-32 lg:scroll-mt-24">
      <SectionHead index={index} title={title} sub={sub} />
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
  const [sex, setSex] = useState<Profile['sex_for_energy_equations']>(profile.sex_for_energy_equations);
  const [activity, setActivity] = useState<Profile['activity_level']>(profile.activity_level);
  const [error, setError] = useState<string | null>(null);

  const year = new Date().getFullYear();
  const birthN = birth.trim() === '' ? null : toNumber(birth);
  const heightN = height.trim() === '' ? null : toNumber(height);
  const birthBad = birth.trim() !== '' && (birthN === null || !Number.isInteger(birthN) || birthN < 1900 || birthN > year);
  const heightBad = height.trim() !== '' && (heightN === null || heightN < 50 || heightN > 272);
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
      className="panel px-4 py-5 sm:px-5"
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
        <Field label="Height (cm)" hint={heightBad ? <span className="text-err">50–272 cm.</span> : undefined}>
          <input className="input input-num" inputMode="decimal" placeholder="—" aria-invalid={heightBad} value={height} onChange={(e) => setHeight(e.target.value)} />
        </Field>
      </div>

      <div className="mt-4 grid gap-4 sm:grid-cols-2">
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
          <p className="mt-1.5 text-[11.5px] leading-snug text-ink-3">Used only for the Mifflin-St Jeor starting estimate.</p>
        </div>
        <div>
          <span className="label">Baseline activity</span>
          <select
            className="input input-sm sm:hidden"
            aria-label="Activity level"
            value={activity ?? 'moderate'}
            onChange={(e) => setActivity(e.target.value as Profile['activity_level'])}
          >
            {ACTIVITY.map((a) => (
              <option key={a.value} value={a.value}>
                {a.label}
              </option>
            ))}
          </select>
          <div className="hidden sm:block">
            <Segmented label="Activity level" size="sm" value={activity} onChange={setActivity} options={ACTIVITY} />
          </div>
          <p className="mt-1.5 text-[11.5px] leading-snug text-ink-3">Starting prior until diary and scale data take over.</p>
        </div>
      </div>

      {error ? <p className="mt-3 text-[12.5px] text-err">{error}</p> : null}
      <div className="mt-5 flex items-center justify-between gap-3 border-t border-line pt-4">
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
    <div className="panel px-4 py-5 sm:px-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-4">
        <div>
          <p className="text-[14px] font-semibold text-ink">System preset</p>
          <p className="text-[12px] text-ink-3">Applies across supported views.</p>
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
    <div className="panel px-4 py-5 sm:px-5">
      <span className="label">Today layout</span>
      <div role="radiogroup" aria-label="Layout shell" className="grid gap-3 sm:grid-cols-2">
        <ShellCard on={prefs.shell === 'atelier'} name="Atelier" blurb="Dashboard of dials, cards, and charts." onPick={() => pickShell('atelier')}>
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
        <summary className="eyebrow cursor-pointer list-none flex items-center justify-between">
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
    <button type="button" role="radio" aria-checked={on} onClick={onPick} className={cx('tactile flex items-center gap-3.5 rounded-2xl border px-3.5 py-3 text-left transition-colors', on ? 'border-accent bg-accent-soft/40' : 'border-line hover:border-line-strong')}>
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

function CoachPanel({ preferences, saving, onSave }: { preferences: SettingsDto['preferences']; saving: string | null; onSave: (key: string, patch: SettingsPatch, label: string) => void }) {
  const mode = COACH_MODES.find((m) => m.value === preferences['coach.default_mode'])?.value ?? 'quick_log';
  const auto = preferences['agent.auto_execute_tier1'] === true;
  const storedTarget = typeof preferences['hydration.target_ml'] === 'number' ? preferences['hydration.target_ml'] : null;
  const [water, setWater] = useState<string | null>(null);
  const waterN = water !== null ? toNumber(water) : storedTarget;
  const waterBad = water !== null && water.trim() !== '' && (waterN === null || !Number.isInteger(waterN) || waterN < 500 || waterN > 10000);

  return (
    <div className="panel px-4 py-5 sm:px-5">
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
            'relative inline-flex h-[26px] w-[44px] shrink-0 items-center rounded-full border transition-colors duration-200 ease-out focus-visible:outline-none disabled:opacity-50',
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

// ─────────────────────────────────────────────────────────────── about

function AboutPanel({ data }: { data: SettingsDto }) {
  const i = data.instance;
  return (
    <div className="panel px-4 py-5 sm:px-5">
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
      {data.consents.length > 0 ? (
        <div className="mt-4 border-t border-line pt-4">
          <p className="eyebrow mb-2">Consents</p>
          <ul className="space-y-1.5">
            {data.consents.map((c) => (
              <li key={`${c.consent_type}:${c.subject_id ?? ''}`} className="flex flex-wrap items-baseline justify-between gap-x-4 text-[12.5px]">
                <span className="text-ink-2">{c.consent_type.replace(/[_.]/g, ' ')}</span>
                <span className="text-ink-3">
                  <span className={cx('chip mr-2', c.decision === 'granted' ? 'chip-ok' : 'chip-dashed')}>{c.decision}</span>
                  <span className="num">v{c.policy_version}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
