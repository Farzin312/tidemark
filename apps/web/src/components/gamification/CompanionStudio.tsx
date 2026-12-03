'use client';

import type { GamificationLevelDto, MascotPreferenceKey, MascotUnlocksSummaryDto } from '@cadence/contracts';
import { MASCOT_UNLOCKS, type MascotStage, type MascotUnlockItem } from '@cadence/domain';
import { Check, LockKeyhole, Minus } from 'lucide-react';
import { useId, useState } from 'react';
import { api, notifyDataChanged } from '../../lib/client/api';
import { useApi } from '../../lib/client/hooks';
import { humanizeError } from '../../lib/client/humanize';
import { playSound } from '../../lib/client/sound';
import { useSharedSettings } from '../../lib/client/units';
import { AccessoryArt, AuraArt, tideAppearance, tideAvatarPath, tideCostumeThumbPath, TideMascot, TideThumbnail, type TideCostume, type TidePose } from '../mascot/TideMascot';
import { cx } from '../ui/kit';

const POSES: readonly [TidePose, string][] = [
  ['standing', 'Stand'], ['training', 'Train'], ['running', 'Run'], ['fueling', 'Fuel'], ['coaching', 'Coach'], ['celebrating', 'Cheer'], ['flex', 'Flex'],
];
const GROUPS = [
  ['kit', 'Kit colorway'], ['accessory', 'Accessory emblem'], ['aura', 'Aura frame'],
] as const;
const GENDERS = [['auto', 'Auto (profile)'], ['boy', 'Boy Tide'], ['girl', 'Girl Tide']] as const;

function GearIcon({ item }: { item: MascotUnlockItem }) {
  if (item.kind === 'kit') return <svg className={`tide-kit-${item.value} size-6 shrink-0`} viewBox="0 0 24 24" aria-hidden>
    <path d="m2 7 10-5 10 5-10 5Z M2 10l10 5 10-5v5l-10 6-10-6Z" fill="var(--tide-trim)"
      stroke={item.value === 'obsidian' ? 'var(--ink-3)' : 'var(--line-strong)'} strokeWidth={item.value === 'obsidian' ? 1.25 : 0.75} />
  </svg>;
  if (item.kind === 'accessory') return <AccessoryArt accessory={item.value} className="size-6 shrink-0" />;
  if (item.value === 'none') return <Minus size={24} aria-hidden />;
  return <AuraArt aura={item.value} className="size-7 shrink-0" />;
}

export function CompanionStudio({ level, stage, unlocks, compact = false }: {
  level: GamificationLevelDto; stage: MascotStage; unlocks: MascotUnlocksSummaryDto; compact?: boolean;
}) {
  const shared = useSharedSettings();
  const own = useApi(shared ? null : 'settings', (signal) => api.settings.get(signal));
  const settings = shared ?? own;
  const [pending, setPending] = useState<Record<string, string | null> | null>(null);
  const [preview, setPreview] = useState<MascotUnlockItem | null>(null);
  const [pose, setPose] = useState<TidePose>('standing');
  const [draftTitle, setDraftTitle] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const titleId = useId();
  const saved = tideAppearance(settings.data, pending ?? undefined);
  const outfit = preview ? tideAppearance(settings.data, { [`mascot.${preview.kind}`]: preview.value }) : saved;

  async function save(key: MascotPreferenceKey, value: string | null, label: string) {
    if (pending) return;
    const patch = { [key]: value };
    setPending(patch);
    setPreview(null);
    setMessage('');
    playSound('tap');
    try {
      const next = await api.settings.patch({ preferences: patch });
      settings.setData(next);
      if (key === 'mascot.title') setDraftTitle(null);
      notifyDataChanged();
      setMessage(label);
    } catch (err) {
      setMessage(humanizeError(err));
    } finally {
      setPending(null);
    }
  }

  function selectItem(item: MascotUnlockItem) {
    if (item.kind === 'costume') setPose('standing');
    if (unlocks.unlocked_ids.includes(item.id)) {
      void save(`mascot.${item.kind}`, item.value, `${item.label} equipped.`);
    } else {
      playSound('tap');
      setPreview(item);
    }
  }

  function equippedLabel(kind: MascotUnlockItem['kind']) {
    if (saved[kind] === 'none') return 'None';
    return MASCOT_UNLOCKS.find((item) => item.kind === kind && item.value === saved[kind])?.label ?? saved[kind];
  }
  const profileSex = settings.data?.profile?.sex_for_energy_equations;
  const title = draftTitle ?? saved.title;
  return <section id={compact ? undefined : 'studio'} className={cx('@container/studio min-w-0 scroll-mt-20', compact ? 'mt-5 border-t border-line pt-5' : 'band')} aria-label="Companion Studio">
    <h2 className="display mb-4 text-xl text-ink">Companion Studio</h2>
    <div className="grid gap-5 @min-[40rem]/studio:grid-cols-[minmax(18rem,0.72fr)_minmax(0,1.6fr)]">
      <div className="min-w-0 self-start rounded-2xl border border-line bg-accent-soft px-4 pb-4 pt-6 text-center">
        <TideMascot stage={stage} pose={pose} interactive size={compact ? 128 : 176}
          gender={saved.gender} costume={outfit.costume} kit={outfit.kit} aura={outfit.aura} accessory={outfit.accessory} />
        <p className="display mt-2 break-words text-lg text-ink">{saved.title || level.rank_title}</p>
        <span className="chip chip-accent mt-2">{unlocks.unlocked_count} / {unlocks.total_count} unlocked</span>
        {unlocks.next_unlock && <p className="mt-1 text-xs text-ink-2">Next: {unlocks.next_unlock.label} · {unlocks.next_unlock.unlock_hint}</p>}
        <fieldset className="mt-4 min-w-0 border-t border-accent/25 pt-2">
          <legend className="px-2 text-xs font-semibold text-ink-2">Pose preview</legend>
          <div className="flex flex-wrap justify-center gap-1">
            {POSES.map(([value, label]) => <button key={value} type="button" className="pill tactile !min-h-8 justify-center px-1 text-[12px] @min-[18rem]/studio:px-2.5" data-tone="accent"
              data-on={pose === value} aria-pressed={pose === value} onClick={() => setPose(value)}>{label}</button>)}
          </div>
        </fieldset>
        <div role="status" className="mt-3 flex h-[4.75rem] min-h-[4.75rem] flex-col justify-center gap-1 rounded-xl border border-line bg-elevated px-3 py-2 text-left text-sm">
          {preview ? <>
            <div className="flex items-center justify-between gap-2">
              <span className="truncate font-semibold text-ink" title={preview.label}>Try-on: {preview.label}</span>
              <button type="button" className="btn btn-sm shrink-0" onClick={() => setPreview(null)}>End preview</button>
            </div>
            <span className="text-xs text-ink-2">Unlock: {preview.unlock_hint}</span>
          </> : <>
            <span className="truncate font-semibold text-ink">Equipped · {equippedLabel('costume')}</span>
            <span className="text-xs text-ink-2">{equippedLabel('kit')} · {equippedLabel(saved.accessory === 'none' ? 'aura' : 'accessory')}</span>
          </>}
        </div>
      </div>
      <fieldset className="min-w-0 space-y-4" disabled={!!pending || !settings.data}>
        <legend className="sr-only">Customize Tide</legend>
        <fieldset>
          <legend className="display mb-2 text-lg font-semibold">Costume wardrobe</legend>
          <div className="grid grid-cols-2 gap-2 @min-[42rem]/studio:grid-cols-3">
            {MASCOT_UNLOCKS.filter((item) => item.kind === 'costume').map((item) => {
              const locked = !unlocks.unlocked_ids.includes(item.id);
              const equipped = item.value === saved.costume;
              return <button key={item.id} type="button" onClick={() => selectItem(item)} aria-pressed={equipped}
                className={cx('tactile grid min-w-0 content-start gap-1 rounded-xl border p-2.5 text-left', equipped || preview?.id === item.id ? 'border-accent bg-accent-soft' : 'border-line bg-elevated hover:border-accent')}>
                <span className="flex w-full items-start justify-between">
                  <TideThumbnail src={tideCostumeThumbPath(item.value as TideCostume, saved.gender)} size={52} className="size-[52px] object-contain" />
                  {locked ? <LockKeyhole size={14} aria-label="Locked, try on" /> : equipped ? <Check size={16} aria-label="Equipped" className="text-accent-ink" /> : null}
                </span>
                <span className="text-sm font-semibold">{item.label}</span>
                <span className="text-xs text-ink-2">{item.unlock_hint}</span>
              </button>;
            })}
          </div>
        </fieldset>
        <fieldset>
          <legend className="label">Identity</legend>
          <div className="flex flex-wrap gap-1.5">
            {GENDERS.map(([value, label]) => <button key={value} type="button" className="pill tactile" data-tone="accent"
              data-on={saved.identity === value} aria-pressed={saved.identity === value}
              onClick={() => void save('mascot.gender', value, 'Identity saved.')}>{value !== 'auto' && <TideThumbnail src={tideAvatarPath(value)} size={24} className="size-6 rounded-full object-cover" />}{label}</button>)}
          </div>
          {saved.identity === 'auto' && <p className="mt-1.5 text-xs text-ink-2">{profileSex === 'male' || profileSex === 'female'
            ? `Following profile: ${profileSex} · ${saved.gender === 'girl' ? 'Girl' : 'Boy'} Tide` : 'Auto uses Boy Tide until a profile is set.'}</p>}
        </fieldset>
        {GROUPS.map(([kind, heading]) => <fieldset key={kind}>
          <legend className="label">{heading}</legend>
          <div className="grid grid-cols-2 gap-1.5 @min-[32rem]/studio:grid-cols-3">
            {MASCOT_UNLOCKS.filter((item) => item.kind === kind).map((item) => {
              const locked = !unlocks.unlocked_ids.includes(item.id);
              const active = saved[kind] === item.value;
              return <button key={item.id} type="button" aria-pressed={active} title={locked ? `Preview ${item.label}. ${item.unlock_hint}.` : item.description}
                className={cx('tactile flex min-h-12 min-w-0 items-center gap-1.5 rounded-lg border px-2 py-1.5 text-left',
                  active ? 'border-accent bg-accent-soft text-accent-ink' : 'border-line bg-elevated text-ink-2 hover:border-accent')}
                onClick={() => selectItem(item)}>
                <GearIcon item={item} />
                <span className="min-w-0 text-xs font-semibold">{item.value === 'none' ? 'None' : item.label.replace(/ Kit$/, '')}
                  <span className="mt-0.5 flex items-center gap-1 text-xs font-normal">{locked && <LockKeyhole size={11} aria-hidden />}{item.unlock_hint}</span>
                </span>
                {active && <Check size={12} aria-hidden className="ml-auto shrink-0" />}
              </button>;
            })}
          </div>
        </fieldset>)}
        <fieldset>
          <legend className="label">Earned titles</legend>
          <div className="flex flex-wrap gap-1.5">{unlocks.earned_titles.map((earned) => <button key={earned} type="button" className="pill tactile"
            data-on={saved.title === earned} aria-pressed={saved.title === earned} onClick={() => void save('mascot.title', earned, 'Title saved.')}>{earned}</button>)}</div>
        </fieldset>
        <form onSubmit={(event) => { event.preventDefault(); void save('mascot.title', title.trim() || null, 'Title saved.'); }}>
          <label htmlFor={titleId} className="label">Custom title</label>
          <div className="flex flex-wrap items-center gap-2">
            <input id={titleId} className="input min-w-0 flex-[1_1_10rem]" placeholder={level.rank_title} maxLength={32}
              value={title} onChange={(event) => setDraftTitle(event.target.value)} />
            <button className="btn btn-sm" type="submit" disabled={title.trim() === saved.title}>Save</button>
            <button className="btn btn-sm" type="button" disabled={!title && !saved.title}
              onClick={() => { if (saved.title) void save('mascot.title', null, 'Title cleared.'); else setDraftTitle(null); }}>Clear</button>
          </div>
        </form>
      </fieldset>
    </div>
    <p role="status" className="mt-2 text-xs text-ink-2 empty:hidden">{pending ? 'Saving…' : message}</p>
    {settings.error && !settings.data ? <button className="btn btn-sm" type="button" onClick={settings.reload}>Retry companion settings</button> : null}
  </section>;
}
