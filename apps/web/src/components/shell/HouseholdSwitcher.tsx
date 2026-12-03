'use client';

import { Check, ChevronDown, Plus } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { api, notifyDataChanged, type HouseholdProfileDto, type HouseholdProfilesDto } from '../../lib/client/api';
import { humanizeError } from '../../lib/client/humanize';
import { outbox } from '../../lib/client/outbox';
import { clearCachedUnits } from '../../lib/client/units';
import { tideAvatarPath, TideThumbnail } from '../mascot/TideMascot';
import { useCoach } from '../coach/CoachProvider';
import { cx, NoticeBanner, Sheet } from '../ui/kit';
import { useToast } from '../ui/Toast';

export function ProfileAvatar({ profile }: { profile: HouseholdProfileDto }) {
  const girl = profile.mascot_gender === 'girl' || (profile.mascot_gender === 'auto' && profile.sex === 'female');
  return <TideThumbnail src={tideAvatarPath(girl ? 'girl' : 'boy')} size={28} className="size-7 shrink-0 rounded-full bg-accent-soft object-cover" />;
}

export function MemberSheet({ household, member, onClose }: {
  household: HouseholdProfilesDto; member?: HouseholdProfileDto; onClose: () => void;
}) {
  const [name, setName] = useState(member?.display_name ?? '');
  const [sex, setSex] = useState<HouseholdProfileDto['sex']>(member?.sex ?? 'unspecified');
  const [gender, setGender] = useState<HouseholdProfileDto['mascot_gender']>(member?.mascot_gender ?? 'auto');
  const [units, setUnits] = useState<'imperial' | 'metric'>('metric');
  const [share, setShare] = useState(household.share_models);
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const toast = useToast();
  const actingAsOwner = household.active_user_id === household.owner_id;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    setErrorMessage('');
    try {
      const fields = { display_name: name.trim(), sex, mascot_gender: gender };
      if (member) await api.profiles.update(member.id, fields);
      else await api.profiles.create({ ...fields, unit_system: units });
      toast.push({ title: member ? 'Profile updated' : 'Household member added', tone: 'ok' });
      if (!member && actingAsOwner && share !== household.share_models) {
        try { await api.settings.patch({ preferences: { 'household.share_models': share } }); }
        catch (error) { toast.fail('Member added. Model sharing could not be updated.', error); }
      }
      notifyDataChanged();
      onClose();
    } catch (error) {
      setErrorMessage(humanizeError(error));
    } finally { setBusy(false); }
  }

  return <Sheet open onClose={() => { if (!busy) onClose(); }} side="center" width={420} title={member ? 'Edit household profile' : 'Add household member'}>
    <form onSubmit={submit}>
      <fieldset disabled={busy} className="grid gap-4">
        <label><span className="label">Display name</span><input required maxLength={80} className="input w-full" value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label><span className="label">Sex for equations</span>
          <select className="input w-full" value={sex} onChange={(e) => setSex(e.target.value as typeof sex)}>
            <option value="unspecified">Unspecified</option><option value="female">Female</option><option value="male">Male</option>
          </select>
        </label>
        <label><span className="label">Tide companion</span>
          <select className="input w-full" value={gender} onChange={(e) => setGender(e.target.value as typeof gender)}>
            <option value="auto">Auto (profile)</option><option value="boy">Boy Tide</option><option value="girl">Girl Tide</option>
          </select>
        </label>
        {!member && <label><span className="label">Units</span><select className="input w-full" value={units} onChange={(e) => setUnits(e.target.value as typeof units)}>
          <option value="metric">Metric</option><option value="imperial">Imperial</option>
        </select></label>}
        {!member && actingAsOwner && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={share} onChange={(e) => setShare(e.target.checked)} />Share my AI models with household</label>}
        {errorMessage && <NoticeBanner tone="err">{errorMessage}</NoticeBanner>}
        <button type="submit" className="btn btn-primary" disabled={!name.trim()}>{busy ? 'Saving…' : member ? 'Save changes' : 'Add member'}</button>
      </fieldset>
    </form>
  </Sheet>;
}

const PROFILE_CACHE_KEYS = [
  'cadence.maxhr.v1', 'cadence.live-swaps.v1', 'cadence.rest.v1', 'cadence.bar.v2',
  'cadence.rest-preset.v1', 'cadence.rest-muted.v1', 'cadence.rest-auto.v1', 'cadence.wake-lock.v1', 'tidemark.onboarding.done',
] as const;

// These older readers still use device-wide keys. Save their values before changing the session.
function prepareProfileCache(currentId: string, nextId: string) {
  let storage: Storage;
  try { storage = window.localStorage; } catch { return () => {}; }
  const cacheKey = (id: string) => `cadence.household.cache.${id}`;
  const outgoing = Object.fromEntries(PROFILE_CACHE_KEYS.map((key) => [key, storage.getItem(key)]));
  storage.setItem(cacheKey(currentId), JSON.stringify(outgoing));
  const incoming = JSON.parse(storage.getItem(cacheKey(nextId)) ?? '{}') as Record<string, unknown> | null;
  return () => {
    for (const key of PROFILE_CACHE_KEYS) storage.removeItem(key);
    storage.setItem('cadence.household.active', nextId);
    for (const key of PROFILE_CACHE_KEYS) {
      const value = incoming?.[key];
      if (typeof value === 'string') storage.setItem(key, value);
    }
  };
}

export function HouseholdSwitcher({ household, resetTide, mobile }: {
  household: HouseholdProfilesDto; resetTide: () => void; mobile?: boolean;
}) {
  const active = household.profiles.find((p) => p.id === household.active_user_id);
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [switching, setSwitching] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const coach = useCoach();
  const toast = useToast();
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  async function switchTo(id: string) {
    const box = outbox.getSnapshot();
    if (switching) return;
    if (!box.ready || box.syncing || box.entries.length) {
      toast.push({ tone: 'attn', title: 'Finish syncing before switching profiles', detail: 'Review any pending changes in Settings → Data & Export.' });
      return;
    }
    setSwitching(true);
    let restoreCache: () => void;
    try {
      restoreCache = prepareProfileCache(household.active_user_id, id);
      // Refresh the shared IndexedDB queue, including pending changes made in another tab.
      const sync = await outbox.replay();
      if (sync.remaining || outbox.getSnapshot().syncing) {
        toast.push({ tone: 'attn', title: 'Pending changes still need to sync' });
        setSwitching(false);
        return;
      }
      await api.profiles.switch(id);
    } catch (error) {
      toast.fail('Could not switch profiles', error);
      setSwitching(false);
      return;
    }
    try {
      coach.clear();
      clearCachedUnits();
      resetTide();
      restoreCache();
    } finally { window.location.reload(); }
  }

  if (!active || !household.can_switch) return null;
  return <div ref={root} className="relative" onKeyDown={(event) => {
    if (open && event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
    }
  }}>
    <button ref={trigger} type="button" aria-expanded={open} aria-controls={menuId} onClick={() => setOpen(!open)}
      className="tactile flex w-full items-center gap-2 rounded-xl border border-line px-2 py-1.5 text-left hover:bg-surface">
      <ProfileAvatar profile={active} /><span className="min-w-0 flex-1 truncate text-sm font-semibold">{active.display_name || 'My profile'}</span><ChevronDown size={15} />
    </button>
    {open && <div id={menuId} className={cx('rounded-xl border border-line-strong bg-elevated p-1 shadow-[var(--shadow-lip)]', mobile ? 'mt-1' : 'absolute bottom-full left-0 z-50 mb-2 w-60')}>
      <ul className="max-h-64 overflow-y-auto">{household.profiles.map((profile) => <li key={profile.id}>
        <button type="button" disabled={switching || active.id === profile.id} onClick={() => void switchTo(profile.id)}
          className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm hover:bg-surface">
          <ProfileAvatar profile={profile} /><span className="min-w-0 flex-1 truncate">{profile.display_name || 'Household profile'}</span>
          {active.id === profile.id && <Check size={16} aria-label="Active profile" className="text-accent-ink" />}
        </button>
      </li>)}</ul>
      <button type="button" className="flex w-full items-center gap-2 border-t border-line px-2 py-2 text-sm font-semibold text-accent-ink" onClick={() => { setOpen(false); setAdding(true); }}>
        <Plus size={15} />Add household member
      </button>
    </div>}
    {adding && <MemberSheet household={household} onClose={() => { setAdding(false); trigger.current?.focus(); }} />}
  </div>;
}
