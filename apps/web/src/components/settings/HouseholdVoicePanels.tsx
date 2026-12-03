'use client';

import { useId, useState } from 'react';
import { api, notifyDataChanged, type HouseholdProfileDto, type VoiceCapabilitiesDto } from '../../lib/client/api';
import { useApi } from '../../lib/client/hooks';
import { MemberSheet, ProfileAvatar } from '../shell/HouseholdSwitcher';
import { ConfirmDialog, LoadError, NoticeBanner, SkeletonRows } from '../ui/kit';
import { useToast } from '../ui/Toast';
import { Switch } from './Connections';

function PreferenceSwitch({ label, description, checked, disabled, onChange }: {
  label: string; description?: string; checked: boolean; disabled?: boolean; onChange: (value: boolean) => void;
}) {
  const id = useId();
  return <div className="flex items-center justify-between gap-3 py-3">
    <div><p id={id} className="text-sm font-semibold">{label}</p>
      {description && <p id={id + '-hint'} className="mt-0.5 text-xs text-ink-2">{description}</p>}
    </div>
    <Switch on={checked} disabled={disabled} labelledBy={id} describedBy={description ? id + '-hint' : undefined} onChange={onChange} />
  </div>;
}

export function HouseholdProfilesPanel() {
  const profiles = useApi('settings:household', api.profiles.list);
  const [editing, setEditing] = useState<HouseholdProfileDto | 'new' | null>(null);
  const [removing, setRemoving] = useState<HouseholdProfileDto | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const household = profiles.data;
  if (!household?.can_switch) return null;
  const ownerActive = household.active_user_id === household.owner_id;
  async function setSharing(enabled: boolean) {
    setBusy(true);
    try {
      await api.settings.patch({ preferences: { 'household.share_models': enabled } });
      profiles.setData((prev) => prev && { ...prev, share_models: enabled });
      notifyDataChanged();
    } catch (error) { toast.fail('Could not update model sharing', error); }
    finally { setBusy(false); }
  }
  async function remove() {
    if (!removing) return;
    setBusy(true);
    try {
      await api.profiles.remove(removing.id);
      setRemoving(null);
      notifyDataChanged();
      toast.push({ title: 'Profile unlinked', tone: 'ok' });
    } catch (error) { toast.fail('Could not unlink profile', error); }
    finally { setBusy(false); }
  }
  return <section id="household" className="band" aria-label="Household profiles">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="display text-xl">Household Profiles</h3>
      <button type="button" className="btn btn-sm" onClick={() => setEditing('new')}>Add member</button>
    </div>
    <ul className="mt-3 divide-y divide-line">
      {household.profiles.map((profile) => <li key={profile.id} className="flex flex-wrap items-center gap-2 py-2">
        <ProfileAvatar profile={profile} />
        <div className="min-w-0 flex-1">
          <p className="break-words text-sm font-semibold">{profile.display_name || 'Household profile'}</p>
          <p className="text-xs text-ink-2">{profile.is_owner ? 'Owner' : 'Member'}{profile.is_active && ' · Active'}</p>
        </div>
        {!profile.is_owner && <>
          <button type="button" className="btn btn-sm" onClick={() => setEditing(profile)}>Edit</button>
          <button type="button" disabled={profile.is_active} title={profile.is_active ? 'Switch profiles to unlink this member' : undefined}
            className="btn btn-sm btn-quiet" onClick={() => setRemoving(profile)}>Unlink</button>
        </>}
      </li>)}
    </ul>
    <PreferenceSwitch label="Share my AI models with household profiles" checked={household.share_models} disabled={busy || !ownerActive}
      description={ownerActive ? 'Each person keeps separate logs, goals and Coach history. Linked profiles can use your connected AI keys and their usage is billed to your provider account.' : 'Switch to the owner profile to change model sharing.'}
      onChange={(next) => void setSharing(next)} />
    {editing && <MemberSheet household={household} member={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}
    <ConfirmDialog open={!!removing} title={`Unlink ${removing?.display_name || 'this member'}?`}
      description="Their profile will leave this household. Members without a separate sign-in will lose access." confirmLabel="Unlink profile"
      tone="danger" busy={busy} onCancel={() => setRemoving(null)} onConfirm={() => void remove()} />
  </section>;
}

const VOICES = ['alloy', 'nova', 'shimmer', 'echo', 'onyx', 'fable'];
const AUDIO_SUPPORT = { browser_only: 'Browser voice', dedicated: 'Connected audio model', openai_reusable: 'OpenAI key available' };
type VoicePreferences = VoiceCapabilitiesDto['preferences'];

export function VoicePanel() {
  const capabilities = useApi('settings:voice', api.voice.capabilities);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const data = capabilities.data;

  async function save<K extends keyof VoicePreferences>(key: K, value: VoicePreferences[K]) {
    setBusy(true);
    try {
      await api.settings.patch({ preferences: { ['voice.' + key]: value } });
      capabilities.setData((prev) => prev && { ...prev, preferences: { ...prev.preferences, [key]: value } });
      notifyDataChanged();
    } catch (error) { toast.fail('Could not save voice preference', error); }
    finally { setBusy(false); }
  }

  if (!data) return capabilities.initial ? <SkeletonRows /> : <LoadError what="voice capabilities" error={capabilities.error} onRetry={capabilities.reload} />;
  const prefs = data.preferences;
  const reusable = data.tts_support === 'openai_reusable' || data.stt_support === 'openai_reusable';
  const canSpeak = data.tts_support === 'dedicated' || (data.tts_support === 'openai_reusable' && prefs.reuse_openai_audio);
  return <div className="space-y-3">
    <p className="text-sm leading-relaxed text-ink-2">{data.provider_note}</p>
    <dl className="flex flex-wrap gap-x-6 gap-y-2 text-xs">
      <div><dt className="text-ink-2">Transcription</dt><dd className="font-semibold">{AUDIO_SUPPORT[data.stt_support]}</dd></div>
      <div><dt className="text-ink-2">Spoken replies</dt><dd className="font-semibold">{AUDIO_SUPPORT[data.tts_support]}</dd></div>
    </dl>
    <NoticeBanner tone="attn" title="Usage warning">Cloud transcription and spoken replies use extra provider API credits. Browser voice costs $0 for audio. Connected chat models still bill for each conversation turn.</NoticeBanner>
    <fieldset disabled={busy} className="min-w-0 divide-y divide-line">
      <PreferenceSwitch label="Enable Live Voice Call" checked={prefs.call_enabled} onChange={(next) => void save('call_enabled', next)} />
      {reusable && <PreferenceSwitch label="Reuse OpenAI API key for Whisper/TTS" checked={prefs.reuse_openai_audio}
        onChange={(next) => void save('reuse_openai_audio', next)} />}
      <fieldset className="py-2">
        <legend className="label">Spoken replies</legend>
        {([['browser', 'Free Browser Voice ($0)'], ['provider', 'Provider Cloud TTS (extra usage)']] as const).map(([value, label]) =>
          <label key={value} className="flex min-h-10 items-center gap-2 text-sm">
            <input type="radio" name="voice-output" checked={prefs.tts_mode === value} disabled={value === 'provider' && !canSpeak}
              onChange={() => void save('tts_mode', value)} />{label}
          </label>)}
        {prefs.tts_mode === 'off' && <p className="text-xs text-ink-2">Spoken replies are off. Select a voice mode to enable them.</p>}
      </fieldset>
      <label className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm font-semibold">
        Provider voice
        <select className="input capitalize" value={prefs.voice_name} onChange={(e) => void save('voice_name', e.target.value)}>
          {VOICES.map((voice) => <option key={voice} value={voice}>{voice}</option>)}
        </select>
      </label>
      <PreferenceSwitch label="Auto-listen after replies" checked={prefs.auto_listen} onChange={(next) => void save('auto_listen', next)} />
    </fieldset>
  </div>;
}
