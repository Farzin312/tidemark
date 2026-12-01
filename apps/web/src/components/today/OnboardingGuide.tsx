'use client';

import { ArrowRight, Check, Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api, notifyDataChanged, type SettingsPatch, type SettingsView } from '../../lib/client/api';
import { toNumber } from '../../lib/client/format';
import { useApi } from '../../lib/client/hooks';
import { IconCoach, IconGoals, IconSettings } from '../ui/CadenceIcons';
import { Num } from '../ui/Num';
import { cx, Field, InlineError, Segmented } from '../ui/kit';
import { useToast } from '../ui/Toast';

/** Device-local fallback so a finished guide stays finished even if the server cannot store the timestamp. */
const DONE_KEY = 'tidemark.onboarding.done';
const DAY_BOUNDARIES = [0, 60, 120, 180, 240, 300] as const;
type Profile = SettingsView['profile'];
type Step = 0 | 1 | 2;

const STEPS: { title: string; note: string }[] = [
  { title: 'Units & day', note: 'How numbers read, and when your day ends.' },
  { title: 'Daily target', note: 'Calories and protein to measure the day against.' },
  { title: 'Coach', note: 'Optional: connect a model or an app.' },
];

function readDone(): boolean {
  try {
    return window.localStorage.getItem(DONE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeDone(): void {
  try {
    window.localStorage.setItem(DONE_KEY, '1');
  } catch {
    /* storage blocked: the server timestamp is the record */
  }
}

/**
 * First-run guide on Today: three short steps, each saved as it is answered, none required. It renders nothing
 * once `profile.onboarding_completed_at` is set — both "Finish setup" and "Skip for now" set it.
 */
export function OnboardingGuide({ className }: { className?: string }) {
  const settings = useApi('settings', (signal) => api.settings.get(signal));
  // null until storage has been read, so the guide never flashes for someone who already finished it.
  const [done, setDone] = useState<boolean | null>(null);
  useEffect(() => setDone(readDone()), []);

  const data = settings.data;
  if (!data || done !== false || data.profile.onboarding_completed_at) return null;
  return <Guide settings={data} onSettings={settings.setData} onDone={() => setDone(true)} className={className} />;
}

function Guide({ settings, onSettings, onDone, className }: { settings: SettingsView; onSettings: (next: SettingsView) => void; onDone: () => void; className?: string }) {
  const toast = useToast();
  const [step, setStep] = useState<Step>(0);
  const [closing, setClosing] = useState<'finish' | 'skip' | null>(null);

  const close = async (how: 'finish' | 'skip') => {
    setClosing(how);
    try {
      onSettings(await api.settings.patchProfile({ onboarding_completed_at: new Date().toISOString() }));
    } catch {
      // Older servers do not store the timestamp. The device remembers instead; nothing else is lost.
    }
    writeDone();
    if (how === 'finish') toast.push({ title: 'Setup finished', detail: 'Change any of it in Settings', tone: 'ok' });
    onDone();
  };

  return (
    <section aria-label="First-time setup" className={cx('animate-enter border-y border-line py-5', className)}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <p className="eyebrow">
            Setup · <span className="num">{step + 1}</span> of <span className="num">{STEPS.length}</span>
          </p>
          <h2 className="mt-1 text-[19px] font-semibold tracking-[-0.02em] text-ink">{STEPS[step]?.title}</h2>
          <p className="mt-0.5 text-[12.5px] text-ink-3">{STEPS[step]?.note}</p>
        </div>
        <button type="button" className="btn btn-quiet btn-sm" disabled={closing !== null} onClick={() => void close('skip')}>
          {closing === 'skip' ? <Loader2 size={13} className="animate-spin" aria-hidden /> : null} Skip for now
        </button>
      </div>

      <ol className="mt-3 flex gap-1.5" aria-label="Setup steps">
        {STEPS.map((s, i) => (
          <li key={s.title} className="min-w-0 flex-1">
            <button
              type="button"
              onClick={() => setStep(i as Step)}
              aria-current={i === step ? 'step' : undefined}
              aria-label={`Step ${i + 1}: ${s.title}`}
              className="group block w-full py-1.5"
            >
              <span className={cx('block h-[3px] rounded-full transition-colors duration-200', i === step ? 'bg-accent' : i < step ? 'bg-ink-2' : 'bg-line-strong group-hover:bg-ink-3')} />
            </button>
          </li>
        ))}
      </ol>

      <div className="mt-3">
        {step === 0 ? <UnitsStep profile={settings.profile} onSettings={onSettings} /> : null}
        {step === 1 ? <TargetStep /> : null}
        {step === 2 ? <CoachStep /> : null}
      </div>

      <div className="mt-5 flex items-center justify-between gap-3">
        <button type="button" className={cx('btn btn-quiet', step === 0 && 'invisible')} onClick={() => setStep((s) => Math.max(0, s - 1) as Step)}>
          Back
        </button>
        {step < 2 ? (
          <button type="button" className="btn btn-ink tactile" onClick={() => setStep((s) => Math.min(2, s + 1) as Step)}>
            Next <ArrowRight size={15} aria-hidden />
          </button>
        ) : (
          <button type="button" className="btn btn-primary tactile" disabled={closing !== null} onClick={() => void close('finish')}>
            {closing === 'finish' ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <Check size={15} aria-hidden />} Finish setup
          </button>
        )}
      </div>
    </section>
  );
}

// ─────────────────────────────────────────────────────────────── 1 · units & day boundary

function UnitsStep({ profile, onSettings }: { profile: Profile; onSettings: (next: SettingsView) => void }) {
  const toast = useToast();
  const [saving, setSaving] = useState(false);
  const deviceZone = useDeviceZone();

  const save = async (patch: SettingsPatch, label: string) => {
    setSaving(true);
    try {
      onSettings(await api.settings.patch(patch));
      notifyDataChanged();
      toast.push({ title: label, tone: 'ok' });
    } catch (error) {
      toast.fail("Setting wasn't saved", error);
    } finally {
      setSaving(false);
    }
  };

  const system = (s: Profile['unit_system']): Partial<Profile> =>
    s === 'metric' ? { unit_system: s, body_weight_unit: 'kg', load_unit: 'kg', length_unit: 'cm', distance_unit: 'km' } : { unit_system: s, body_weight_unit: 'lb', load_unit: 'lb', length_unit: 'in', distance_unit: 'mi' };

  return (
    <dl className={cx('divide-y divide-line border-y border-line', saving && 'opacity-70 transition-opacity')}>
      <Row label="Units" hint={profile.unit_system === 'metric' ? 'kg · cm · km' : 'lb · in · mi'}>
        <Segmented
          label="Unit system"
          tone="accent"
          size="sm"
          value={profile.unit_system}
          onChange={(v) => void save({ profile: system(v) }, v === 'metric' ? 'Metric units' : 'Imperial units')}
          options={[
            { value: 'metric', label: 'Metric' },
            { value: 'imperial', label: 'Imperial' },
          ]}
        />
      </Row>
      <Row label="Day ends at" hint="A late snack before this time counts toward the previous day.">
        <select
          className="input input-sm !w-[132px]"
          aria-label="Day boundary"
          value={String(profile.day_boundary_minutes)}
          onChange={(e) => void save({ profile: { day_boundary_minutes: Number(e.target.value) } }, 'Day boundary saved')}
        >
          {DAY_BOUNDARIES.map((m) => (
            <option key={m} value={String(m)}>
              {m === 0 ? 'Midnight' : `${m / 60}:00 am`}
            </option>
          ))}
        </select>
      </Row>
      <Row label="Time zone" hint={deviceZone && deviceZone !== profile.timezone ? `This device is on ${deviceZone}.` : 'Days are filed in this zone.'}>
        <span className="flex flex-wrap items-center justify-end gap-2">
          <span className="text-[13px] text-ink-2">{profile.timezone}</span>
          {deviceZone && deviceZone !== profile.timezone ? (
            <button type="button" className="btn btn-sm" disabled={saving} onClick={() => void save({ timezone: deviceZone }, 'Time zone saved')}>
              Use device zone
            </button>
          ) : null}
        </span>
      </Row>
    </dl>
  );
}

function useDeviceZone(): string | null {
  const [zone, setZone] = useState<string | null>(null);
  useEffect(() => {
    try {
      setZone(Intl.DateTimeFormat().resolvedOptions().timeZone || null);
    } catch {
      setZone(null);
    }
  }, []);
  return zone;
}

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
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

// ─────────────────────────────────────────────────────────────── 2 · daily target

function TargetStep() {
  const toast = useToast();
  const goals = useApi('goals', (signal) => api.goals.overview(signal));
  const current = goals.data?.active.find((g) => g.kind === 'nutrition_targets') ?? null;
  const [editing, setEditing] = useState(false);
  const [energy, setEnergy] = useState('');
  const [protein, setProtein] = useState('');
  const [carbs, setCarbs] = useState('');
  const [fat, setFat] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const values = { energy_kcal: toNumber(energy), protein_g: toNumber(protein), carbohydrate_g: toNumber(carbs), fat_g: toNumber(fat) };
  const any = Object.values(values).some((v) => v !== null && v > 0);

  const save = async () => {
    if (!any) return;
    setBusy(true);
    setError(null);
    try {
      // Blank fields are left unset (no target), never sent as 0.
      const body = Object.fromEntries(Object.entries(values).filter(([, v]) => v !== null && v > 0)) as Partial<typeof values>;
      await api.goals.activate({ kind: 'nutrition_targets', ...body, rationale: 'Set during first-time setup' });
      notifyDataChanged();
      goals.reload();
      setEditing(false);
      toast.push({ title: 'Daily target set', tone: 'ok' });
    } catch (cause) {
      setError(cause);
    } finally {
      setBusy(false);
    }
  };

  const goalsLink = (
    <Link href="/goals" className="inline-flex min-h-9 items-center gap-1.5 text-[12.5px] font-semibold text-ink-2 transition-colors hover:text-ink">
      <IconGoals size={16} /> Body-weight and training goals <ArrowRight size={13} aria-hidden />
    </Link>
  );

  if (current && !editing) {
    return (
      <div>
        <dl className="grid grid-cols-4 gap-x-4 border-y border-line py-3.5">
          <TargetStat label="Energy" value={current.energy_kcal} unit="kcal" />
          <TargetStat label="Protein" value={current.protein_g} unit="g" />
          <TargetStat label="Carbs" value={current.carbohydrate_g} unit="g" />
          <TargetStat label="Fat" value={current.fat_g} unit="g" />
        </dl>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-x-4">
          <button type="button" className="btn btn-quiet btn-sm" onClick={() => setEditing(true)}>
            Change target
          </button>
          {goalsLink}
        </div>
      </div>
    );
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="grid grid-cols-2 gap-x-3 gap-y-3 sm:grid-cols-4">
        <Field label="Energy (kcal)">
          <input className="input input-num" inputMode="numeric" value={energy} onChange={(e) => setEnergy(e.target.value)} placeholder="2400" />
        </Field>
        <Field label="Protein (g)">
          <input className="input input-num" inputMode="numeric" value={protein} onChange={(e) => setProtein(e.target.value)} placeholder="150" />
        </Field>
        <Field label="Carbs (g)">
          <input className="input input-num" inputMode="numeric" value={carbs} onChange={(e) => setCarbs(e.target.value)} placeholder="—" />
        </Field>
        <Field label="Fat (g)">
          <input className="input input-num" inputMode="numeric" value={fat} onChange={(e) => setFat(e.target.value)} placeholder="—" />
        </Field>
      </div>
      <p className="mt-2 text-[11.5px] text-ink-3">Fill what you track. A blank field means no target for it, not zero.</p>
      {error ? (
        <div className="mt-3">
          <InlineError error={error} />
        </div>
      ) : null}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <span className="flex items-center gap-2">
          <button type="submit" className="btn btn-sm btn-ink" disabled={busy || !any}>
            {busy ? <Loader2 size={13} className="animate-spin" aria-hidden /> : null} Save target
          </button>
          {editing ? (
            <button type="button" className="btn btn-quiet btn-sm" onClick={() => setEditing(false)}>
              Cancel
            </button>
          ) : null}
        </span>
        {goalsLink}
      </div>
    </form>
  );
}

function TargetStat({ label, value, unit }: { label: string; value: number | null; unit: string }) {
  return (
    <div className="min-w-0">
      <dt className="eyebrow truncate !text-[10px]">{label}</dt>
      <dd className="mt-1 truncate text-[19px] font-medium leading-none tracking-[-0.03em] text-ink">
        <Num value={value} unit={unit} unknownTip="No target" />
      </dd>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── 3 · coach & model (optional)

function CoachStep() {
  const models = useApi('models', (signal) => api.models.list(signal));
  const chat = (models.data ?? []).filter((m) => m.purpose === 'chat');
  const active = chat.find((m) => m.is_default) ?? chat[0] ?? null;
  const link = 'group flex w-full items-center gap-3 py-3.5 text-left';

  return (
    <div>
      <p className="text-[13px] leading-snug text-ink-2">
        Logging by typing works right away: the built-in parser reads lines like <span className="font-medium text-ink">“150g chicken, 200g rice”</span> on this server. A model adds conversation, photos and
        voice.
      </p>
      <ul className="mt-3 divide-y divide-line border-y border-line">
        <li>
          <Link href="/settings#models" className={link}>
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-surface">
              <IconCoach size={19} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-[14px] font-semibold tracking-[-0.01em] text-ink">{active ? 'Model connected' : 'Connect a model'}</span>
              <span className="block truncate text-[12px] text-ink-3">{active ? active.display_name : 'Your own key or a local Ollama / LM Studio server.'}</span>
            </span>
            {active ? <span className="chip chip-ok shrink-0">Ready</span> : <ArrowRight size={15} className="shrink-0 text-ink-3 transition-colors group-hover:text-ink" aria-hidden />}
          </Link>
        </li>
        <li>
          <Link href="/settings#apps" className={link}>
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-surface">
              <IconSettings size={19} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-[14px] font-semibold tracking-[-0.01em] text-ink">Link an assistant app</span>
              <span className="block text-[12px] text-ink-3">Let Claude, ChatGPT or another MCP client read and log for you.</span>
            </span>
            <ArrowRight size={15} className="shrink-0 text-ink-3 transition-colors group-hover:text-ink" aria-hidden />
          </Link>
        </li>
      </ul>
    </div>
  );
}
