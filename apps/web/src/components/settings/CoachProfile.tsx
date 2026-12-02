'use client';

import { ArrowRight, Check, Loader2, RotateCcw } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api, notifyDataChanged, type SettingsPatch } from '../../lib/client/api';
import { useToast } from '../ui/Toast';
import { Field, Segmented } from '../ui/kit';
import { coachProfilePatch, DIETARY_PREFERENCES, GOAL_FOCUS, NOTE_MAX, readCoachProfile, resetOnboardingFlag, toggleDiet, TRAINING_EQUIPMENT, type CoachProfile } from './coach-profile';

/** A choice group drawn as pills. `multi` makes each pill a checkbox instead of a radio. */
export function Pills<T extends string>({
  label,
  options,
  isOn,
  onPick,
  multi = false,
}: {
  label: string;
  options: readonly { value: T; label: string }[];
  isOn: (value: T) => boolean;
  onPick: (value: T) => void;
  multi?: boolean;
}) {
  return (
    <div role={multi ? 'group' : 'radiogroup'} aria-label={label} className="flex flex-wrap gap-1.5">
      {options.map((o) => (
        <button key={o.value} type="button" role={multi ? 'checkbox' : 'radio'} aria-checked={isOn(o.value)} data-on={isOn(o.value)} className="pill tactile sm:min-h-9" onClick={() => onPick(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

const SESSIONS = ['1', '2', '3', '4', '5', '6', '7'].map((n) => ({ value: n, label: n }));

/**
 * The answers the Coach is given alongside body stats: goal focus, training context and how you eat. The same
 * `coach_profile.*` preferences first-time setup writes; nothing here changes a goal.
 */
export function CoachProfilePanel({ preferences, busy, onSave }: { preferences: Record<string, unknown>; busy: boolean; onSave: (patch: SettingsPatch) => Promise<boolean> }) {
  const stored = readCoachProfile(preferences);
  const [edit, setEdit] = useState<Partial<CoachProfile>>({});
  const [justSaved, setJustSaved] = useState(false);
  const value: CoachProfile = { ...stored, ...edit };
  const set = (patch: Partial<CoachProfile>) => {
    setJustSaved(false);
    setEdit((e) => ({ ...e, ...patch }));
  };
  const patch = coachProfilePatch(stored, value);
  const dirty = Object.keys(patch).length > 0;
  const focus = GOAL_FOCUS.find((g) => g.value === value.goalFocus);

  useEffect(() => {
    if (!justSaved) return;
    const id = window.setTimeout(() => setJustSaved(false), 3200);
    return () => window.clearTimeout(id);
  }, [justSaved]);

  return (
    <form
      className="min-w-0"
      onSubmit={(e) => {
        e.preventDefault();
        if (!dirty || busy) return;
        // Once saved, the stored profile is the truth again; keeping the edits would only shadow it.
        void onSave({ preferences: patch }).then((ok) => {
          if (ok) {
            setEdit({});
            setJustSaved(true);
          }
        });
      }}
    >
      <span className="label">Goal focus</span>
      <Pills label="Goal focus" options={GOAL_FOCUS} isOn={(v) => v === value.goalFocus} onPick={(v) => set({ goalFocus: v })} />
      <p className="mt-1.5 text-[12px] leading-snug text-ink-3">{focus ? focus.blurb : 'Not set.'}</p>

      <div className="mt-5 border-t border-line pt-5">
        <span className="label">Where you train</span>
        <Pills label="Training environment" options={TRAINING_EQUIPMENT} isOn={(v) => v === value.trainingEquipment} onPick={(v) => set({ trainingEquipment: v })} />
      </div>

      <div className="mt-5 flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 border-t border-line pt-5">
        <div className="min-w-0">
          <p className="text-[13.5px] font-medium text-ink">Training sessions per week</p>
          <p className="mt-0.5 text-[12px] leading-snug text-ink-3">
            Context for the Coach. Your weekly training goal lives on{' '}
            <Link href="/goals" className="link-target font-semibold text-accent-ink underline-offset-2 hover:underline">
              Goals <ArrowRight size={12} aria-hidden />
            </Link>
          </p>
        </div>
        <div className="min-w-0 max-w-full">
          <Segmented label="Training sessions per week" size="sm" value={value.trainingDaysPerWeek !== null ? String(value.trainingDaysPerWeek) : null} onChange={(v) => set({ trainingDaysPerWeek: Number(v) })} options={SESSIONS} />
        </div>
      </div>

      <div className="mt-5 border-t border-line pt-5">
        <span className="label">How you eat</span>
        <Pills label="Dietary preferences" multi options={DIETARY_PREFERENCES} isOn={(v) => value.dietaryPreferences.includes(v)} onPick={(v) => set({ dietaryPreferences: toggleDiet(value.dietaryPreferences, v) })} />
      </div>

      <div className="mt-4 grid min-w-0 gap-4 sm:grid-cols-2">
        <Field label="Allergies, dislikes, foods to avoid" className="min-w-0">
          <textarea className="input !min-h-[76px] text-[13.5px]" maxLength={NOTE_MAX} placeholder="Optional" value={value.dietaryNotes} onChange={(e) => set({ dietaryNotes: e.target.value })} />
        </Field>
        <Field label="Injuries or anything to work around" className="min-w-0">
          <textarea className="input !min-h-[76px] text-[13.5px]" maxLength={NOTE_MAX} placeholder="Optional" value={value.injuriesOrNotes} onChange={(e) => set({ injuriesOrNotes: e.target.value })} />
        </Field>
      </div>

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
        <button type="submit" className="btn btn-primary tactile" disabled={!dirty || busy}>
          {busy ? <Loader2 size={14} className="animate-spin" /> : null} Save coaching context
        </button>
      </div>
    </form>
  );
}

/** The four Setup Studio steps on Today, each one tap away (`/?setup=1&step=N`). */
export const SETUP_STEPS = [
  { step: 0, label: '1. Body & units', hint: 'Units, day boundary, height & weight' },
  { step: 1, label: '2. Goals & targets', hint: 'Daily energy and macro targets' },
  { step: 2, label: '3. Routine & diet', hint: 'Training days, equipment, how you eat' },
  { step: 3, label: '4. AI & apps', hint: 'Coach model, Auto-log, ChatGPT or Claude' },
] as const;

/**
 * Guided Setup & Quick Jump. Each step button opens that step of the Setup Studio on Today straight away
 * without touching `onboarding_completed_at`. The quiet secondary action re-opens the whole first-run
 * checklist: it clears the server's completion time and this device's own flag. Nothing that was saved is
 * cleared; the guide opens pre-filled with it.
 */
export function RerunOnboarding() {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  const rerun = async () => {
    setBusy(true);
    try {
      await api.settings.patchProfile({ onboarding_completed_at: null });
    } catch (error) {
      toast.fail("The checklist wasn't re-opened", error);
      setBusy(false);
      return;
    }
    resetOnboardingFlag();
    notifyDataChanged();
    router.push('/');
  };

  return (
    <div className="min-w-0">
      <p className="max-w-[60ch] text-[13px] leading-snug text-ink-3">Jump straight to any setup step on Today. Each opens filled in with what you already saved and changes nothing until you save.</p>
      <ul className="mt-3 grid gap-2 sm:grid-cols-2" aria-label="Setup steps">
        {SETUP_STEPS.map((s) => (
          <li key={s.step}>
            <Link
              href={`/?setup=1&step=${s.step}`}
              className="tactile group flex min-h-11 w-full items-center gap-3 rounded-xl border border-line bg-elevated px-3.5 py-2.5 text-left transition-colors duration-150 hover:border-accent/50"
            >
              <span className="min-w-0 flex-1">
                <span className="block text-[13.5px] font-semibold tracking-[-0.01em] text-ink">{s.label}</span>
                <span className="mt-0.5 block text-[12px] leading-snug text-ink-3">{s.hint}</span>
              </span>
              <ArrowRight size={15} className="shrink-0 text-ink-3 transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-accent-ink" aria-hidden />
            </Link>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <button type="button" className="btn btn-quiet btn-sm -ml-2 shrink-0" disabled={busy} onClick={() => void rerun()}>
          {busy ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <RotateCcw size={14} aria-hidden />} Re-open first-run checklist
        </button>
        <span className="text-[12px] text-ink-3">Walks every step again from the start.</span>
      </div>
    </div>
  );
}
