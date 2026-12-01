'use client';

import type { McpClientDto, ModelConnectionDto, ModelConnectionUpsertDto } from '@cadence/contracts';
import { Activity, Globe, HardDrive, KeyRound, Loader2, Plus, Trash2 } from 'lucide-react';
import { useId, useState } from 'react';
import { api, notifyDataChanged, type ProbeResultDto } from '../../lib/client/api';
import { fmt, fmtRelative } from '../../lib/client/format';
import { useApi } from '../../lib/client/hooks';
import { useToast } from '../ui/Toast';
import { cx, Field, InlineError, LoadError, Segmented, Sheet, SkeletonRows } from '../ui/kit';
import { CopyButton } from './Account';

// ─────────────────────────────────────────────────────────────── bring your own model

type Label = ModelConnectionDto['provider_label'];

const PRESETS: { label: Label; name: string; kind: ModelConnectionDto['provider_kind']; base: string; model: string; local: boolean }[] = [
  { label: 'anthropic', name: 'Anthropic', kind: 'anthropic_messages', base: 'https://api.anthropic.com', model: '', local: false },
  { label: 'openai', name: 'OpenAI', kind: 'openai_compatible', base: 'https://api.openai.com/v1', model: '', local: false },
  { label: 'openrouter', name: 'OpenRouter', kind: 'openai_compatible', base: 'https://openrouter.ai/api/v1', model: '', local: false },
  { label: 'ollama', name: 'Ollama', kind: 'openai_compatible', base: 'http://localhost:11434/v1', model: '', local: true },
  { label: 'lm_studio', name: 'LM Studio', kind: 'openai_compatible', base: 'http://localhost:1234/v1', model: '', local: true },
  { label: 'vllm', name: 'vLLM', kind: 'openai_compatible', base: 'http://localhost:8000/v1', model: '', local: true },
  { label: 'custom', name: 'Custom', kind: 'openai_compatible', base: '', model: '', local: false },
];

const TIER: Record<NonNullable<ModelConnectionDto['compatibility_tier']>, { cls: string; note: string }> = {
  supported: { cls: 'chip-ok', note: 'Tool calling and structured output verified' },
  limited: { cls: 'chip-accent', note: 'Works, with some features unavailable' },
  experimental: { cls: 'chip-attn', note: 'Answered, but tool calling is unreliable' },
  untested: { cls: 'chip-dashed', note: 'Not probed yet' },
  unsupported: { cls: 'chip-err', note: 'Cannot drive the Coach' },
};

const PURPOSE: Record<ModelConnectionDto['purpose'], string> = { chat: 'Coach', stt: 'Speech to text', tts: 'Text to speech' };

export function ModelsPanel() {
  const toast = useToast();
  const models = useApi('models', (signal) => api.models.list(signal));
  const [adding, setAdding] = useState(false);
  const [probing, setProbing] = useState<string | null>(null);
  const [probes, setProbes] = useState<Record<string, ProbeResultDto | { failed: string }>>({});
  const [removing, setRemoving] = useState<string | null>(null);

  const probe = async (m: ModelConnectionDto) => {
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

  const remove = async (m: ModelConnectionDto) => {
    setRemoving(m.id);
    try {
      await api.models.remove(m.id);
      models.reload();
      notifyDataChanged();
      toast.push({ title: `${m.display_name} removed`, detail: 'Stored key deleted', tone: 'ok' });
    } catch (error) {
      toast.fail('The connection was not removed', error);
    } finally {
      setRemoving(null);
    }
  };

  return (
    <div>
      {models.initial ? (
        <SkeletonRows rows={2} />
      ) : models.data === null ? (
        <LoadError error={models.error} what="your model connections" onRetry={models.reload} compact />
      ) : models.data.length === 0 ? (
        <p className="text-[13px] leading-snug text-ink-3">No AI model connected. Local grammar still works; connect a model for chat and planning.</p>
      ) : (
        <ul className="divide-y divide-line border-y border-line">
          {models.data.map((m) => {
            const tier = m.compatibility_tier ?? 'untested';
            const result = probes[m.id];
            return (
              <li key={m.id} className="py-3.5">
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
                  <p className="min-w-0 text-[14.5px] font-semibold text-ink">{m.display_name}</p>
                  <span className="chip">{PURPOSE[m.purpose]}</span>
                  {m.is_default ? <span className="chip chip-accent">default</span> : null}
                  <span className={cx('chip', TIER[tier].cls)} data-tip={TIER[tier].note}>
                    {tier}
                  </span>
                  {m.status !== 'active' ? <span className="chip chip-err">{m.status}</span> : null}
                  <span className="ml-auto flex gap-1.5">
                    <button type="button" className="btn btn-sm tactile" disabled={probing !== null} onClick={() => void probe(m)}>
                      {probing === m.id ? <Loader2 size={13} className="animate-spin" /> : <Activity size={13} />} Probe
                    </button>
                    <button type="button" className="btn btn-quiet btn-icon btn-sm" aria-label={`Remove ${m.display_name}`} disabled={removing === m.id} onClick={() => void remove(m)}>
                      {removing === m.id ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
                    </button>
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

      <button type="button" className="btn tactile mt-4" onClick={() => setAdding(true)}>
        <Plus size={14} /> Connect a model
      </button>
      {/* The builder opens in a sheet; remounting on open gives it a clean form every time. */}
      {adding ? (
        <AddModel
          onDone={(created) => {
            setAdding(false);
            if (created) {
              models.reload();
              notifyDataChanged();
            }
          }}
        />
      ) : null}
    </div>
  );
}

function AddModel({ onDone }: { onDone: (created: boolean) => void }) {
  const formId = useId();
  const toast = useToast();
  const [preset, setPreset] = useState<Label>('anthropic');
  const [purpose, setPurpose] = useState<ModelConnectionDto['purpose']>('chat');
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
    const input: ModelConnectionUpsertDto = {
      display_name: name.trim() || `${chosen.name} · ${model.trim()}`.slice(0, 80),
      purpose,
      provider_kind: chosen.kind,
      provider_label: chosen.label,
      base_url: base.trim(),
      model_id: model.trim(),
      ...(key.trim() ? { api_key: key.trim() } : {}),
      is_default: makeDefault,
    };
    try {
      const created = await api.models.create(input);
      setKey('');
      toast.push({ title: `${created.display_name} connected`, detail: 'Run Probe to verify', tone: 'ok' });
      onDone(true);
    } catch (cause) {
      setError(cause);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open
      onClose={() => onDone(false)}
      eyebrow="AI models"
      title="Connect a model"
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => onDone(false)}>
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
        <span className="label">Provider</span>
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
            <input className="input num text-[13px]" spellCheck={false} autoComplete="off" placeholder={chosen?.label === 'ollama' ? 'llama3.1:8b' : 'model id'} value={model} onChange={(e) => setModel(e.target.value)} />
          </Field>
          <Field label="API key" hint="Write-only, encrypted at rest.">
            <input className="input num text-[13px]" type="password" autoComplete="off" spellCheck={false} placeholder={chosen?.local ? 'optional' : 'paste key'} value={key} onChange={(e) => setKey(e.target.value)} />
          </Field>
          <Field label="Label · optional">
            <input className="input" maxLength={80} placeholder={chosen ? `${chosen.name} · ${model || 'model'}` : ''} value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
        </div>

        <div className="mt-5 flex flex-wrap items-end gap-x-5 gap-y-3">
          <div>
            <span className="label">Purpose</span>
            <Segmented
              label="Purpose"
              size="sm"
              value={purpose}
              onChange={setPurpose}
              options={[
                { value: 'chat', label: 'Coach' },
                { value: 'stt', label: 'STT' },
                { value: 'tts', label: 'TTS' },
              ]}
            />
          </div>
          <label className="flex min-h-9 items-center gap-2 text-[13px] text-ink-2">
            <input type="checkbox" className="h-4 w-4 accent-[var(--accent)]" checked={makeDefault} onChange={(e) => setMakeDefault(e.target.checked)} /> Default for this purpose
          </label>
        </div>

        {!chosen?.local && purpose === 'chat' ? (
          <p className="mt-3 text-[12px] text-ink-3">Prompts and diary context are sent to this provider.</p>
        ) : null}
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

export function McpPanel({ publicUrl }: { publicUrl: string }) {
  const toast = useToast();
  const clients = useApi('mcp-clients', (signal) => api.mcp.clients(signal));
  const [revoking, setRevoking] = useState<string | null>(null);
  const base = publicUrl.replace(/\/+$/, '');
  const endpoint = `${base}/api/mcp`;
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
      <div className="grid gap-5 lg:grid-cols-2">
        <div className="min-w-0">
          <p className="eyebrow">Server URL</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <code className="num min-w-0 flex-1 break-all rounded-lg bg-surface px-3 py-2 text-[12.5px] text-ink">{endpoint}</code>
            <CopyButton text={endpoint} />
          </div>
          <p className="mt-2.5 text-[12.5px] leading-snug text-ink-3">Add this URL in any MCP client to sign in via OAuth and choose scopes.</p>
        </div>
        <div className="min-w-0">
          <div className="flex items-center justify-between gap-2">
            <p className="eyebrow">Config snippet</p>
            <CopyButton text={snippet} />
          </div>
          <pre className="num scroll-quiet mt-2 overflow-x-auto rounded-xl bg-surface px-3.5 py-3 text-[12px] leading-relaxed text-ink">{snippet}</pre>
        </div>
      </div>

      <div className="mt-6">
        <p className="eyebrow mb-2.5">Authorized clients</p>
        {clients.initial ? (
          <SkeletonRows rows={2} />
        ) : clients.data === null ? (
          <LoadError error={clients.error} what="connected apps" onRetry={clients.reload} compact />
        ) : clients.data.length === 0 ? (
          <p className="border-t border-line pt-4 text-[12.5px] text-ink-3">No apps connected.</p>
        ) : (
          <ul className="divide-y divide-line border-y border-line">
            {clients.data.map((c) => (
              <li key={c.id} className="py-3">
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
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
                  {c.redirect_hosts.length > 0 ? <span className="num">{c.redirect_hosts.join(', ')} · </span> : null}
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
    </div>
  );
}
