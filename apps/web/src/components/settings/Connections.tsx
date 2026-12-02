'use client';

import type { McpClientDto } from '@cadence/contracts';
import { Activity, AlertTriangle, Check, Globe, HardDrive, KeyRound, Loader2, Pencil, Plus, ShieldCheck, Trash2, Users } from 'lucide-react';
import { useEffect, useId, useState, useSyncExternalStore } from 'react';
import { api, notifyDataChanged, type ConsentStatusDto, type ConsentType, type ModelConnection, type ModelConnectionInput, type ModelPurpose, type ProbeResultDto } from '../../lib/client/api';
import { fmt, fmtRelative } from '../../lib/client/format';
import { useApi } from '../../lib/client/hooks';
import { useSharedSettings } from '../../lib/client/units';
import { CONSENT_COPY } from '../../lib/client/vision';
import { useSession } from '../shell/ShellFrame';
import { IconMcpPlug } from '../ui/CadenceIcons';
import { useToast } from '../ui/Toast';
import { cx, Field, InlineError, LoadError, Segmented, Sheet, SkeletonRows } from '../ui/kit';
import { CopyButton } from './Account';

// ─────────────────────────────────────────────────────────────── bring your own model

type Label = ModelConnection['provider_label'];

const PRESETS: { label: Label; name: string; kind: ModelConnection['provider_kind']; base: string; model: string; local: boolean }[] = [
  { label: 'anthropic', name: 'Anthropic', kind: 'anthropic_messages', base: 'https://api.anthropic.com', model: '', local: false },
  { label: 'openai', name: 'OpenAI', kind: 'openai_compatible', base: 'https://api.openai.com/v1', model: '', local: false },
  { label: 'openrouter', name: 'OpenRouter', kind: 'openai_compatible', base: 'https://openrouter.ai/api/v1', model: '', local: false },
  { label: 'ollama', name: 'Ollama', kind: 'openai_compatible', base: 'http://localhost:11434/v1', model: '', local: true },
  { label: 'lm_studio', name: 'LM Studio', kind: 'openai_compatible', base: 'http://localhost:1234/v1', model: '', local: true },
  { label: 'vllm', name: 'vLLM', kind: 'openai_compatible', base: 'http://localhost:8000/v1', model: '', local: true },
  { label: 'custom', name: 'Custom', kind: 'openai_compatible', base: '', model: '', local: false },
];

const TIER: Record<NonNullable<ModelConnection['compatibility_tier']>, { cls: string; note: string }> = {
  supported: { cls: 'chip-ok', note: 'Tool calling and structured output verified' },
  limited: { cls: 'chip-accent', note: 'Works, with some features unavailable' },
  experimental: { cls: 'chip-attn', note: 'Answered, but tool calling is unreliable' },
  untested: { cls: 'chip-dashed', note: 'Not probed yet' },
  unsupported: { cls: 'chip-err', note: 'Cannot drive the Coach' },
};

/** The four jobs a connection can do. One is listed at a time. */
const PURPOSES: { value: ModelPurpose; label: string; blurb: string; empty: string }[] = [
  {
    value: 'chat',
    label: 'Chat',
    blurb: 'Optional. Drives conversational coaching, planning and tool calls.',
    empty: 'No chat model connected — and none is required. Manual logging and all local calculators work without one; connect a model only if you want conversational coaching.',
  },
  {
    value: 'vision',
    label: 'Vision',
    blurb: 'Optional. Drafts entries from meal, label, scale and workout photos.',
    empty: 'No dedicated vision model connected. Manual food, scale and workout logging work without one.',
  },
  {
    value: 'stt',
    label: 'Voice STT',
    blurb: 'Optional. Transcribes voice recordings.',
    empty: 'No speech-to-text model connected. Typing works everywhere, and dictation falls back to this browser where supported.',
  },
  {
    value: 'tts',
    label: 'TTS',
    blurb: 'Optional. Reads Coach replies aloud.',
    empty: 'No text-to-speech model connected. Coach replies always render as text.',
  },
];

function canSee(model: ModelConnection): boolean {
  return model.capabilities?.vision === true;
}

/** Owners and admins may add and manage instance-wide connections; members only ever read them. */
function useCanShareModels(): boolean {
  const role = useSession().user?.role;
  return role === 'owner' || role === 'admin';
}

export function ModelsPanel() {
  const toast = useToast();
  const canShare = useCanShareModels();
  const models = useApi('models', (signal) => api.models.list(signal));
  const sharedSettings = useSharedSettings();
  const ownSettings = useApi(sharedSettings ? null : 'settings', (signal) => api.settings.get(signal));
  const settings = sharedSettings ?? ownSettings;
  const [purpose, setPurpose] = useState<ModelPurpose>('chat');
  const [adding, setAdding] = useState(false);
  const [probing, setProbing] = useState<string | null>(null);
  const [probes, setProbes] = useState<Record<string, ProbeResultDto | { failed: string }>>({});
  const [working, setWorking] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);

  const probe = async (m: ModelConnection) => {
    setProbing(m.id);
    try {
      const res = await api.models.probe(m.id);
      setProbes((p) => ({ ...p, [m.id]: res }));
      models.reload();
      notifyDataChanged();
    } catch (error) {
      setProbes((p) => ({ ...p, [m.id]: { failed: error instanceof Error ? error.message : 'Probe failed' } }));
    } finally {
      setProbing(null);
    }
  };

  /** One write at a time per row; the list is re-read afterwards so defaults stay truthful. */
  const act = async (m: ModelConnection, run: () => Promise<unknown>, done: string, failed: string, detail?: string) => {
    setWorking(m.id);
    try {
      await run();
      models.reload();
      settings.reload();
      notifyDataChanged();
      toast.push({ title: done, ...(detail ? { detail } : {}), tone: 'ok' });
      return true;
    } catch (error) {
      toast.fail(failed, error);
      return false;
    } finally {
      setWorking(null);
    }
  };

  const all = models.data ?? [];
  const listed = all.filter((m) => m.purpose === purpose);
  const meta = PURPOSES.find((p) => p.value === purpose) ?? PURPOSES[0]!;
  const chatDefault = all.find((m) => m.purpose === 'chat' && m.is_default) ?? all.find((m) => m.purpose === 'chat') ?? null;
  // The server's own answer for "which connection reads photos"; the flag on the row is the fallback.
  const visionDefaultId = settings.data?.defaultVisionConnectionId ?? listed.find((m) => m.purpose === 'vision' && m.is_default)?.id ?? null;
  const isDefault = (m: ModelConnection) => (m.purpose === 'vision' && visionDefaultId ? m.id === visionDefaultId : m.is_default);

  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5">
        <div className="min-w-0 max-w-full">
          <Segmented
            label="Model purpose"
            size="sm"
            value={purpose}
            onChange={setPurpose}
            options={PURPOSES.map((p) => {
              const count = all.filter((m) => m.purpose === p.value).length;
              return {
                value: p.value,
                label: (
                  <>
                    {p.label}
                    {count > 0 ? <span className="num ml-1 text-ink-3">{count}</span> : null}
                  </>
                ),
              };
            })}
          />
        </div>
        <button type="button" className="btn btn-sm tactile shrink-0" onClick={() => setAdding(true)}>
          <Plus size={14} /> Connect a model
        </button>
      </div>
      <p className="mt-2.5 text-[12.5px] leading-snug text-ink-3">{meta.blurb}</p>

      <div className="mt-3">
        {models.initial ? (
          <SkeletonRows rows={2} />
        ) : models.data === null ? (
          <LoadError error={models.error} what="your model connections" onRetry={models.reload} compact />
        ) : listed.length === 0 ? (
          <p className="border-t border-line pt-3.5 text-[13px] leading-snug text-ink-3">{meta.empty}</p>
        ) : (
          <ul className="divide-y divide-line border-y border-line">
            {listed.map((m) => {
              const tier = m.compatibility_tier ?? 'untested';
              const result = probes[m.id];
              const shared = m.scope === 'instance';
              // A shared connection is read-only for members: no probe, no rename, no default, no delete.
              const own = !shared || canShare;
              const busy = working === m.id;
              const newName = renaming?.id === m.id ? renaming.name.trim() : '';
              return (
                <li key={m.id} className="py-3.5">
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
                    <p className="min-w-0 text-[14.5px] font-semibold text-ink">{m.display_name}</p>
                    {isDefault(m) ? <span className="chip chip-accent">default</span> : null}
                    <span className={cx('chip', TIER[tier].cls)} data-tip={TIER[tier].note}>
                      {tier}
                    </span>
                    {m.purpose === 'chat' && canSee(m) ? (
                      <span className="chip" data-tip="Can read photos when no vision model is set">
                        sees images
                      </span>
                    ) : null}
                    {shared ? (
                      <span className={cx('chip', canShare ? 'chip-accent' : 'chip-dashed')} data-tip={canShare ? 'Every account on this instance can use it. Nobody else sees the key.' : 'Provided for everyone by an owner or admin. Read-only for you.'}>
                        <Users size={11} aria-hidden /> {canShare ? 'Shared with everyone' : 'Shared by admin'}
                      </span>
                    ) : null}
                    {m.status !== 'active' ? <span className="chip chip-err">{m.status}</span> : null}
                    <span className="ml-auto flex flex-wrap gap-1.5">
                      {own && !isDefault(m) ? (
                        <button
                          type="button"
                          className="btn btn-quiet btn-sm"
                          disabled={busy}
                          onClick={() =>
                            void act(
                              m,
                              // A shared row's default is the instance's; a personal vision default lives in settings.
                              () => (m.purpose === 'vision' && !shared ? api.settings.patch({ defaultVisionConnectionId: m.id }) : api.models.update(m.id, { is_default: true })),
                              `${m.display_name} is the default`,
                              'The default was not changed',
                              meta.label,
                            )
                          }
                        >
                          {m.purpose === 'vision' ? 'Use for photos' : 'Make default'}
                        </button>
                      ) : null}
                      {own ? (
                        <button type="button" className="btn btn-sm tactile" disabled={probing !== null} onClick={() => void probe(m)}>
                          {probing === m.id ? <Loader2 size={13} className="animate-spin" /> : <Activity size={13} />} Probe
                        </button>
                      ) : null}
                      {own ? (
                        <button
                          type="button"
                          className="btn btn-quiet btn-icon btn-sm"
                          aria-label={`Rename ${m.display_name}`}
                          aria-expanded={renaming?.id === m.id}
                          disabled={busy}
                          onClick={() => setRenaming((r) => (r?.id === m.id ? null : { id: m.id, name: m.display_name }))}
                        >
                          <Pencil size={13} />
                        </button>
                      ) : null}
                      {own ? (
                        <button
                          type="button"
                          className="btn btn-quiet btn-icon btn-sm"
                          aria-label={`Remove ${m.display_name}`}
                          disabled={busy}
                          onClick={() => void act(m, () => api.models.remove(m.id), `${m.display_name} removed`, 'The connection was not removed', 'Stored key deleted')}
                        >
                          {busy ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
                        </button>
                      ) : null}
                    </span>
                  </div>
                  <p className="num mt-1 break-all text-[12px] text-ink-2">
                    {m.model_id} <span className="text-ink-3">· {m.base_url}</span>
                  </p>
                  <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-ink-3">
                    <span className="inline-flex items-center gap-1">
                      {m.data_egress === 'local_network' ? <HardDrive size={12} aria-hidden /> : <Globe size={12} aria-hidden />}
                      {m.data_egress === 'local_network' ? 'Local network' : 'Third-party API'}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <KeyRound size={12} aria-hidden />
                      {m.has_secret ? <span className="num">••••{m.secret_last4 ?? ''}</span> : 'no key'}
                    </span>
                    <span>{m.last_verified_at ? `verified ${fmtRelative(m.last_verified_at)}` : 'unverified'}</span>
                    {m.last_error_code ? <span className="text-err">error {m.last_error_code}</span> : null}
                  </p>
                  {renaming?.id === m.id ? (
                    <form
                      className="animate-enter mt-2.5 flex flex-wrap items-center gap-2 border-l-2 border-line-strong pl-3"
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (!newName || newName === m.display_name || busy) return;
                        void act(m, () => api.models.update(m.id, { display_name: newName }), 'Connection renamed', 'The name was not changed', newName).then((ok) => {
                          if (ok) setRenaming(null);
                        });
                      }}
                    >
                      <input className="input input-sm min-w-0 flex-1 basis-[200px]" maxLength={80} autoFocus aria-label={`New name for ${m.display_name}`} value={renaming.name} onChange={(e) => setRenaming({ id: m.id, name: e.target.value })} />
                      <button type="submit" className="btn btn-sm tactile" disabled={!newName || newName === m.display_name || busy}>
                        Save name
                      </button>
                      <button type="button" className="btn btn-quiet btn-sm" onClick={() => setRenaming(null)}>
                        Cancel
                      </button>
                    </form>
                  ) : null}
                  {result ? (
                    'failed' in result ? (
                      <p className="animate-enter mt-2.5 border-l-2 border-err pl-3 text-[12.5px] text-err" role="status">
                        Probe failed — {result.failed}
                      </p>
                    ) : (
                      <p className="animate-enter mt-2.5 border-l-2 border-line-strong pl-3 text-[12.5px] leading-snug text-ink-2" role="status">
                        <span className={cx('chip mr-2', TIER[result.compatibility_tier ?? 'untested'].cls)}>{result.compatibility_tier ?? 'untested'}</span>
                        {result.message ?? TIER[result.compatibility_tier ?? 'untested'].note}
                        {result.latency_ms != null ? <span className="num text-ink-3"> · {fmt(result.latency_ms)} ms</span> : null}
                        {result.cost_basis === 'local_zero' ? <span className="text-ink-3"> · local</span> : result.usd_micros != null ? <span className="num text-ink-3"> · ${(result.usd_micros / 1_000_000).toFixed(4)}</span> : null}
                      </p>
                    )
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* With no dedicated vision model, photos fall back to the default chat model — if it can see. */}
      {purpose === 'vision' && models.data !== null && listed.length === 0 ? (
        chatDefault ? (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5 border-l-2 border-line-strong pl-3.5">
            <div className="min-w-0">
              <p id="chat-vision-label" className="text-[13.5px] font-medium text-ink">
                Use {chatDefault.display_name} for photos
              </p>
              <p id="chat-vision-desc" className="mt-0.5 max-w-[54ch] text-[12px] leading-snug text-ink-3">
                {canSee(chatDefault) ? 'Photos are read by your default chat model.' : 'Turn on only if this model accepts images. Probing detects it for most providers.'}
              </p>
            </div>
            <Switch
              on={canSee(chatDefault)}
              disabled={working === chatDefault.id || (chatDefault.scope === 'instance' && !canShare)}
              labelledBy="chat-vision-label"
              describedBy="chat-vision-desc"
              onChange={(next) =>
                void act(
                  chatDefault,
                  // Turning it off clears the manual override, so the probe's own answer applies again.
                  () => api.models.update(chatDefault.id, { capabilities_overrides: { vision: next ? true : null } }),
                  next ? 'Photos use the chat model' : 'Manual image support cleared',
                  'That was not saved',
                )
              }
            />
          </div>
        ) : (
          <p className="mt-2 text-[12.5px] leading-snug text-ink-3">Connect a vision model, or a chat model that accepts images.</p>
        )
      ) : null}

      {/* The builder opens in a sheet; remounting on open gives it a clean form every time. */}
      {adding ? (
        <AddModel
          initialPurpose={purpose}
          canShare={canShare}
          onDone={(created) => {
            setAdding(false);
            if (created) {
              setPurpose(created);
              models.reload();
              settings.reload();
              notifyDataChanged();
            }
          }}
        />
      ) : null}
    </div>
  );
}

/** The app's one switch shape: visual 44×26 pill inside a WCAG 44×44 touch target on mobile. */
export function Switch({ on, disabled, labelledBy, describedBy, onChange }: { on: boolean; disabled?: boolean; labelledBy: string; describedBy?: string; onChange: (next: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full disabled:cursor-not-allowed sm:min-h-[32px]"
    >
      <span
        className={cx(
          'relative inline-flex h-[26px] w-[44px] items-center rounded-full border transition-colors duration-200 ease-out',
          disabled ? 'border-line bg-surface' : on ? 'border-accent bg-accent' : 'border-line-strong bg-sunken',
        )}
      >
        <span className="pointer-events-none block h-[20px] w-[20px] rounded-full bg-elevated shadow-sm transition-transform duration-200 ease-out" style={{ transform: on ? 'translateX(20px)' : 'translateX(2px)' }} />
      </span>
    </button>
  );
}

// ─────────────────────────────────────────────────────────────── remote AI permissions

const PERMISSIONS: ConsentType[] = ['external_ai_transmission', 'remote_vision', 'remote_stt', 'tts'];

/**
 * What may leave this instance for a third-party model, one switch per kind of data. Local models never need
 * these. A switch is the global decision; a decision made for one connection is listed under it and wins.
 */
export function AiPermissionsPanel() {
  const toast = useToast();
  const consents = useApi('consents', (signal) => api.consents.list(signal));
  const models = useApi('models', (signal) => api.models.list(signal));
  const [saving, setSaving] = useState<string | null>(null);
  const [savedKey, setSavedKey] = useState<string | null>(null);

  useEffect(() => {
    if (!savedKey) return;
    const id = window.setTimeout(() => setSavedKey(null), 2600);
    return () => window.clearTimeout(id);
  }, [savedKey]);

  const set = async (key: string, type: ConsentType, granted: boolean, connectionId: string | null) => {
    setSaving(key);
    try {
      const next = await api.consents.update({
        consent_type: type,
        decision: granted ? 'granted' : 'revoked',
        ...(connectionId ? { subject_type: 'model_connection' as const, subject_id: connectionId } : {}),
      });
      if (next) consents.setData(next);
      else consents.reload();
      setSavedKey(key);
      toast.push({ title: granted ? `${CONSENT_COPY[type].title} allowed` : `${CONSENT_COPY[type].title} blocked`, tone: 'ok', ttlMs: 2200 });
    } catch (error) {
      toast.fail('That permission was not saved', error);
    } finally {
      setSaving(null);
    }
  };

  if (consents.initial) return <SkeletonRows rows={3} />;
  if (consents.data === null) return <LoadError error={consents.error} what="your AI permissions" onRetry={consents.reload} compact />;

  const rows: ConsentStatusDto[] = consents.data;
  const nameOf = (id: string | null) => (models.data ?? []).find((m) => m.id === id)?.display_name ?? 'a removed connection';

  return (
    <dl className="min-w-0 divide-y divide-line border-y border-line">
      {PERMISSIONS.map((type) => {
        const global = rows.find((r) => r.consent_type === type && r.subject_type === 'none');
        const scoped = rows.filter((r) => r.consent_type === type && r.subject_type === 'model_connection');
        const on = global?.decision === 'granted';
        const copy = CONSENT_COPY[type];
        return (
          <div key={type} className="py-3.5">
            <div className="flex items-center justify-between gap-4">
              <dt className="min-w-0">
                <span className="flex flex-wrap items-center gap-2">
                  <span id={`perm-${type}`} className="text-[13.5px] font-medium text-ink">
                    {copy.title}
                  </span>
                  {saving === type ? (
                    <span className="inline-flex items-center gap-1 text-[11.5px] text-ink-3">
                      <Loader2 size={11} className="animate-spin" aria-hidden /> Saving…
                    </span>
                  ) : savedKey === type ? (
                    <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-ok">
                      <Check size={11} aria-hidden /> Saved
                    </span>
                  ) : null}
                </span>
                <span id={`perm-${type}-desc`} className="mt-0.5 block max-w-[58ch] text-[12px] leading-snug text-ink-3">
                  {copy.body}
                </span>
              </dt>
              <dd className="shrink-0">
                <Switch on={on} disabled={saving === type} labelledBy={`perm-${type}`} describedBy={`perm-${type}-desc`} onChange={(next) => void set(type, type, next, null)} />
              </dd>
            </div>
            {scoped.length > 0 ? (
              <ul className="mt-2.5 space-y-1.5 border-l-2 border-line-strong pl-3.5">
                {scoped.map((r) => {
                  const key = `${type}:${r.subject_id ?? ''}`;
                  const allowed = r.decision === 'granted';
                  return (
                    <li key={key} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[12.5px] text-ink-2">
                      <span className="min-w-0">
                        <span className={cx('chip mr-2', allowed ? 'chip-ok' : 'chip-dashed')}>{allowed ? 'allowed' : 'blocked'}</span>
                        for <span className="font-medium text-ink">{nameOf(r.subject_id)}</span>
                        {r.updated_at ? <span className="text-ink-3"> · {fmtRelative(r.updated_at)}</span> : null}
                      </span>
                      <button type="button" className="btn btn-quiet btn-sm" disabled={saving === key || !r.subject_id} onClick={() => void set(key, type, !allowed, r.subject_id)}>
                        {allowed ? 'Block' : 'Allow'}
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </div>
        );
      })}
    </dl>
  );
}

type Scope = 'user' | 'instance';

/**
 * One-click starting points for an owner or admin. The model ids are common defaults, left editable: Probe
 * tells you whether the key can use them.
 */
const QUICK_FILLS: { id: string; label: string; purpose: ModelPurpose; scope: Scope; model: string; name: string; note: string }[] = [
  { id: 'shared-chat', label: 'Shared OpenAI Chat + Vision', purpose: 'chat', scope: 'instance', model: 'gpt-4o-mini', name: 'OpenAI · shared chat + vision', note: 'One key for everyone: the Coach, and meal photos through the same model.' },
  { id: 'personal-stt', label: 'Personal OpenAI Voice STT', purpose: 'stt', scope: 'user', model: 'whisper-1', name: 'OpenAI · voice', note: 'Your own key, used only to transcribe your voice notes.' },
];

const AVAILABILITY: { value: Scope; title: string; note: string }[] = [
  { value: 'instance', title: 'Shared with all invited users (instance-wide)', note: 'Everyone can use it and nobody else sees the key. Usage is billed to this key.' },
  { value: 'user', title: 'Only my account (personal)', note: 'Used for your Coach only. Other accounts never see it.' },
];

function AddModel({ initialPurpose, canShare, onDone }: { initialPurpose: ModelPurpose; canShare: boolean; onDone: (created: ModelPurpose | null) => void }) {
  const formId = useId();
  const toast = useToast();
  const [preset, setPreset] = useState<Label>('anthropic');
  const [purpose, setPurpose] = useState<ModelPurpose>(initialPurpose);
  const [scope, setScope] = useState<Scope>('user');
  const [quick, setQuick] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [base, setBase] = useState(PRESETS[0]?.base ?? '');
  const [model, setModel] = useState('');
  const [key, setKey] = useState('');
  const [makeDefault, setMakeDefault] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const chosen = PRESETS.find((p) => p.label === preset) ?? PRESETS[0];
  const baseOk = /^https?:\/\/\S+$/.test(base.trim());
  const ready = baseOk && model.trim() !== '';

  const save = async () => {
    if (!chosen) return;
    setBusy(true);
    setError(null);
    const input: ModelConnectionInput = {
      display_name: name.trim() || `${chosen.name} · ${model.trim()}`.slice(0, 80),
      purpose,
      provider_kind: chosen.kind,
      provider_label: chosen.label,
      base_url: base.trim(),
      model_id: model.trim(),
      ...(key.trim() ? { api_key: key.trim() } : {}),
      is_default: makeDefault,
      ...(canShare && scope === 'instance' ? { scope } : {}),
    };
    try {
      const created = await api.models.create(input);
      setKey('');
      toast.push({ title: `${created.display_name} connected`, detail: input.scope === 'instance' ? 'Shared with everyone · run Probe to verify' : 'Run Probe to verify', tone: 'ok' });
      onDone(purpose);
    } catch (cause) {
      setError(cause);
    } finally {
      setBusy(false);
    }
  };

  const applyQuick = (id: string) => {
    const fill = QUICK_FILLS.find((q) => q.id === id);
    const openai = PRESETS.find((p) => p.label === 'openai');
    if (!fill || !openai) return;
    setQuick(id);
    setPreset(openai.label);
    setBase(openai.base);
    setPurpose(fill.purpose);
    setScope(fill.scope);
    setModel(fill.model);
    setName(fill.name);
    setMakeDefault(true);
  };
  const quickNote = QUICK_FILLS.find((q) => q.id === quick)?.note;

  const egress: Record<ModelPurpose, string> = {
    chat: 'Prompts and diary context are sent to this provider.',
    vision: 'Photos you analyse are sent to this provider, resized and stripped of metadata.',
    stt: 'Voice recordings are sent to this provider to be transcribed.',
    tts: 'Coach replies are sent to this provider to be read aloud.',
  };

  return (
    <Sheet
      open
      onClose={() => onDone(null)}
      eyebrow="AI models"
      title="Connect a model"
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => onDone(null)}>
            Cancel
          </button>
          <button type="submit" form={formId} className="btn btn-primary tactile" disabled={!ready || busy}>
            {busy ? <Loader2 size={14} className="animate-spin" /> : null} Connect
          </button>
        </div>
      }
    >
      <form
        id={formId}
        onSubmit={(e) => {
          e.preventDefault();
          if (ready && !busy) void save();
        }}
      >
        {canShare ? (
          <div className="mb-5 border-b border-line pb-5">
            <span className="label">Quick fill</span>
            <div className="flex flex-wrap gap-1.5">
              {QUICK_FILLS.map((q) => (
                <button key={q.id} type="button" aria-pressed={quick === q.id} data-on={quick === q.id} className="pill tactile" onClick={() => applyQuick(q.id)}>
                  {q.scope === 'instance' ? <Users size={12} aria-hidden /> : null} {q.label}
                </button>
              ))}
            </div>
            <p className="mt-1.5 text-[11.5px] leading-snug text-ink-3">{quickNote ? `${quickNote} Paste the API key below; the model ID stays editable.` : 'Fills the form for OpenAI. You only add the API key.'}</p>
          </div>
        ) : null}

        <span className="label">Purpose</span>
        <Segmented label="Purpose" size="sm" value={purpose} onChange={setPurpose} options={PURPOSES.map((p) => ({ value: p.value, label: p.label, tip: p.blurb }))} />

        <span className="label mt-5">Provider</span>
        <div role="radiogroup" aria-label="Provider" className="flex flex-wrap gap-1.5">
          {PRESETS.map((p) => (
            <button
              key={p.label}
              type="button"
              role="radio"
              aria-checked={preset === p.label}
              data-on={preset === p.label}
              className="pill tactile"
              onClick={() => {
                setPreset(p.label);
                setBase(p.base);
              }}
            >
              {p.local ? <HardDrive size={12} aria-hidden /> : null} {p.name}
            </button>
          ))}
        </div>

        <div className="mt-5 grid gap-4 sm:grid-cols-2">
          <Field label="Base URL" hint={chosen?.local ? 'Local network.' : undefined}>
            <input className="input num text-[13px]" spellCheck={false} autoComplete="off" placeholder="https://…" value={base} onChange={(e) => setBase(e.target.value)} aria-invalid={base !== '' && !baseOk} />
          </Field>
          <Field label="Model ID">
            <input className="input num text-[13px]" spellCheck={false} autoComplete="off" placeholder={chosen?.label === 'ollama' ? (purpose === 'vision' ? 'llava:13b' : 'llama3.1:8b') : 'model id'} value={model} onChange={(e) => setModel(e.target.value)} />
          </Field>
          <Field label="API key" hint="Write-only, encrypted at rest.">
            <input className="input num text-[13px]" type="password" autoComplete="off" spellCheck={false} placeholder={chosen?.local ? 'optional' : 'paste key'} value={key} onChange={(e) => setKey(e.target.value)} />
          </Field>
          <Field label="Label · optional">
            <input className="input" maxLength={80} placeholder={chosen ? `${chosen.name} · ${model || 'model'}` : ''} value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
        </div>

        {canShare ? (
          <div className="mt-5">
            <span className="label">Availability</span>
            <div role="radiogroup" aria-label="Availability" className="divide-y divide-line border-y border-line">
              {AVAILABILITY.map((option) => {
                const on = scope === option.value;
                return (
                  <button key={option.value} type="button" role="radio" aria-checked={on} className="flex min-h-11 w-full items-start gap-3 py-3 text-left" onClick={() => setScope(option.value)}>
                    <span className={cx('mt-0.5 grid h-[18px] w-[18px] shrink-0 place-items-center rounded-[5px] border transition-colors', on ? 'border-accent bg-accent text-on-accent' : 'border-line-strong bg-elevated')} aria-hidden>
                      {on ? <Check size={12} strokeWidth={3} /> : null}
                    </span>
                    <span className="min-w-0">
                      <span className="block text-[13.5px] font-medium text-ink">{option.title}</span>
                      <span className="mt-0.5 block text-[12px] leading-snug text-ink-3">{option.note}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}

        <label className="mt-4 flex min-h-9 items-center gap-2 text-[13px] text-ink-2">
          <input type="checkbox" className="h-4 w-4 accent-[var(--accent)]" checked={makeDefault} onChange={(e) => setMakeDefault(e.target.checked)} /> {scope === 'instance' && canShare ? 'Default for everyone for this purpose' : 'Default for this purpose'}
        </label>

        {!chosen?.local ? <p className="mt-2 text-[12px] leading-snug text-ink-3">{egress[purpose]} You are asked once before the first one is sent.</p> : null}
        {error ? (
          <div className="mt-3">
            <InlineError error={error} />
          </div>
        ) : null}
      </form>
    </Sheet>
  );
}

// ─────────────────────────────────────────────────────────────── MCP

const noSubscription = () => () => undefined;

/** The address this page is open at, read after hydration so server and first client render agree. */
function useLiveOrigin(): string {
  return useSyncExternalStore(
    noSubscription,
    () => window.location.origin,
    () => '',
  );
}

const trimSlash = (url: string) => url.replace(/\/+$/, '');

function isPublicHttps(origin: string): boolean {
  try {
    const url = new URL(origin);
    return url.protocol === 'https:' && !/^(localhost|127\.|10\.|192\.168\.|\[?::1)|\.local$/.test(url.hostname);
  } catch {
    return false;
  }
}

const CHATGPT_STEPS: { title: string; body: string }[] = [
  { title: 'Turn on Developer mode', body: 'In ChatGPT (Plus or Pro), open Settings → Apps & Connectors → Advanced settings and switch on Developer mode.' },
  { title: 'Create the app', body: 'Choose Create, name it Tidemark, paste the server URL above and leave authentication on OAuth.' },
  { title: 'Sign in as yourself', body: "ChatGPT opens Tidemark's sign-in. Each person signs in with their own Tidemark account and approves the scopes, so ChatGPT only ever reaches that person's data." },
  { title: 'Use it in a chat', body: 'Add Tidemark from the tools menu, then talk, send a meal photo or ask for an analysis. Voice, image vision and analytics run on your ChatGPT plan: no API key here, $0 API cost.' },
];

/**
 * How to reach this instance from ChatGPT or Claude: the live server URL, what protects it, and the four steps
 * in ChatGPT's Developer mode. Every person links their own account; nothing here shares data between users.
 */
export function McpConnect({ publicUrl, multiUser }: { publicUrl: string; multiUser: boolean }) {
  const live = useLiveOrigin();
  const configured = trimSlash(publicUrl);
  const canonicalOrigin = configured && isPublicHttps(configured) ? configured : trimSlash(live || publicUrl);
  const endpoint = `${canonicalOrigin}/api/mcp`;
  const liveOrigin = trimSlash(live);
  const elsewhere = configured !== '' && liveOrigin !== '' && configured !== liveOrigin;
  const publicReady = isPublicHttps(canonicalOrigin);

  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-[12.5px] font-medium text-ink-2">
        <span className="inline-flex items-center gap-1.5">
          {publicReady ? <ShieldCheck size={15} className="shrink-0 text-ok" aria-hidden /> : <AlertTriangle size={15} className="shrink-0 text-attn" aria-hidden />}
          OAuth 2.1 · {multiUser ? 'Invite-only RLS isolated' : 'Single-user instance'}
        </span>
        <span className={cx('chip', publicReady ? 'chip-ok' : 'chip-attn')}>{publicReady ? 'Public HTTPS' : 'Local address'}</span>
      </div>

      <div className="mt-4 rounded-xl border border-line bg-surface p-3.5 sm:p-4">
        <p className="eyebrow flex items-center gap-1.5">
          <IconMcpPlug size={14} />
          Canonical MCP server URL
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <code className="num min-w-0 flex-1 break-all rounded-lg border border-line bg-elevated px-3 py-2.5 text-[12.5px] text-ink">{endpoint}</code>
          <CopyButton text={endpoint} label="Copy URL" />
        </div>
      </div>
      {!publicReady ? (
        <p className="mt-2 border-l-2 border-line-strong pl-3 text-[12px] leading-snug text-ink-3">
          ChatGPT and Claude connect from the internet and require a public <code className="num text-ink-2">https://</code> address. This address only works for MCP clients on your own machine or network.
        </p>
      ) : elsewhere ? (
        <p className="mt-2 border-l-2 border-line-strong pl-3 text-[12px] leading-snug text-ink-3">
          You are viewing this page on <span className="num break-all text-ink-2">{liveOrigin}</span>, while this instance&apos;s canonical public address is <span className="num break-all text-ink-2">{configured}</span>. Always paste the canonical URL above into ChatGPT or Claude so OAuth sign-in matches.
        </p>
      ) : null}

      <div className="mt-6 grid gap-x-10 gap-y-6 border-t border-line pt-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <div className="min-w-0">
          <p className="eyebrow">ChatGPT · Developer mode</p>
          <ol className="mt-3 space-y-3.5">
            {CHATGPT_STEPS.map((step, i) => (
              <li key={step.title} className="flex gap-3">
                <span className="num grid h-6 w-6 shrink-0 place-items-center rounded-md border border-line bg-elevated text-[12px] font-semibold text-accent-ink" aria-hidden>
                  {i + 1}
                </span>
                <span className="min-w-0">
                  <span className="block text-[13.5px] font-medium text-ink">{step.title}</span>
                  <span className="mt-0.5 block max-w-[60ch] text-[12.5px] leading-snug text-ink-3">{step.body}</span>
                </span>
              </li>
            ))}
          </ol>
        </div>
        <div className="min-w-0 border-t border-line pt-5 lg:border-l lg:border-t-0 lg:pl-8 lg:pt-0">
          <p className="eyebrow">Claude</p>
          <p className="mt-3 text-[12.5px] leading-snug text-ink-3">Settings → Connectors → Add custom connector. Paste the same URL, then sign in with your own Tidemark account.</p>
          <p className="eyebrow mt-5">What a linked app can do</p>
          <p className="mt-3 text-[12.5px] leading-snug text-ink-3">Read and log within the scopes you approve, for your account only. Goal changes and deletions still come back here for your approval. Revoke any app below.</p>
        </div>
      </div>
    </div>
  );
}

export function McpPanel({ publicUrl }: { publicUrl: string }) {
  const toast = useToast();
  const clients = useApi('mcp-clients', (signal) => api.mcp.clients(signal));
  const [revoking, setRevoking] = useState<string | null>(null);
  const live = useLiveOrigin();
  const configured = trimSlash(publicUrl);
  const canonicalOrigin = configured && isPublicHttps(configured) ? configured : trimSlash(live || publicUrl);
  const endpoint = `${canonicalOrigin}/api/mcp`;
  const snippet = JSON.stringify({ mcpServers: { tidemark: { type: 'http', url: endpoint } } }, null, 2);

  const revoke = async (c: McpClientDto) => {
    setRevoking(c.id);
    try {
      await api.mcp.revoke(c.id);
      clients.reload();
      toast.push({ title: `Revoked “${c.client_name}”`, detail: 'Tokens invalidated', tone: 'ok' });
    } catch (error) {
      toast.fail('Access was not revoked', error);
    } finally {
      setRevoking(null);
    }
  };

  return (
    <div>
      <div>
        <p className="eyebrow mb-2.5">Authorized clients</p>
        {clients.initial ? (
          <SkeletonRows rows={2} />
        ) : clients.data === null ? (
          <LoadError error={clients.error} what="connected apps" onRetry={clients.reload} compact />
        ) : clients.data.length === 0 ? (
          <p className="border-t border-line pt-4 text-[12.5px] text-ink-3">No apps connected.</p>
        ) : (
          <ul className="space-y-2.5">
            {clients.data.map((c) => (
              <li key={c.id} className="rounded-xl border border-line bg-surface px-3.5 py-3">
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
                  {c.status === 'active' ? <ShieldCheck size={15} className="shrink-0 text-ok" aria-label="Active" /> : <AlertTriangle size={15} className="shrink-0 text-attn" aria-label={c.status.replace(/_/g, ' ')} />}
                  <p className="text-[14px] font-semibold text-ink">“{c.client_name}”</p>
                  <span className="chip chip-dashed" data-tip="Self-reported by the client">
                    self-reported
                  </span>
                  {c.status !== 'active' ? <span className="chip">{c.status.replace(/_/g, ' ')}</span> : null}
                  <button type="button" className="btn btn-quiet btn-sm ml-auto" disabled={revoking === c.id} onClick={() => void revoke(c)}>
                    {revoking === c.id ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />} Revoke
                  </button>
                </div>
                <p className="mt-1 text-[11.5px] text-ink-3">
                  {c.redirect_hosts.length > 0 ? <span className="num break-all">{c.redirect_hosts.join(', ')} · </span> : null}
                  <span className="num">{c.active_token_count}</span> token{c.active_token_count === 1 ? '' : 's'} · {c.last_used_at ? `used ${fmtRelative(c.last_used_at)}` : 'never used'}
                </p>
                {c.granted_scopes.length > 0 ? (
                  <p className="mt-1.5 flex flex-wrap gap-1">
                    {c.granted_scopes.map((s) => (
                      <span key={s} className="chip num !text-[10.5px]">
                        {s}
                      </span>
                    ))}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>

      <details className="mt-6 border-t border-line pt-4">
        <summary className="eyebrow link-target flex w-full cursor-pointer list-none items-center justify-between">
          <span>Config snippet for other MCP clients</span>
          <span className="text-[11.5px] font-medium normal-case tracking-normal text-ink-3">Show</span>
        </summary>
        <div className="mt-3 flex min-w-0 flex-col gap-2 sm:flex-row sm:items-start">
          <pre className="num scroll-quiet w-full min-w-0 flex-1 overflow-x-auto rounded-xl bg-surface px-3.5 py-3 text-[12px] leading-relaxed text-ink">{snippet}</pre>
          <CopyButton text={snippet} className="self-start shrink-0" />
        </div>
      </details>
    </div>
  );
}
