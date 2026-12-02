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

/**
 * Re-opens first-time setup on Today: clears the server's completion time and this device's own flag. Nothing
 * that was saved is cleared; the guide opens pre-filled with it.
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
      toast.fail("The guide wasn't re-opened", error);
      setBusy(false);
      return;
    }
    resetOnboardingFlag();
    notifyDataChanged();
    router.push('/');
  };

  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5">
      <p className="min-w-0 max-w-[58ch] text-[12.5px] leading-snug text-ink-3">Walk through body stats, daily targets, coaching context and apps again on Today. It opens filled in with what you already saved, and changes nothing until you save a step.</p>
      <button type="button" className="btn tactile shrink-0" disabled={busy} onClick={() => void rerun()}>
        {busy ? <Loader2 size={14} className="animate-spin" /> : <RotateCcw size={14} />} Re-run onboarding guide
      </button>
    </div>
  );
}
