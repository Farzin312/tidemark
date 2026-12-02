'use client';

import { ShieldCheck, Zap } from 'lucide-react';
import { useState } from 'react';
import { api, notifyDataChanged } from '../../lib/client/api';
import { playSound } from '../../lib/client/sound';
import { useSharedSettings } from '../../lib/client/units';
import { cx } from '../ui/kit';
import { useToast } from '../ui/Toast';

export const AUTO_LOG_PREF = 'agent.auto_execute_tier1' as const;
export const AUTO_LOG_HINT = 'Auto-log routine meals, sets & weigh-ins with Undo; goals & deletions always ask';

/**
 * One-tap Auto-log switch for the Coach headers (`/coach` and `CoachDrawer`). It flips the account preference
 * `agent.auto_execute_tier1` through the shell's shared settings read, so Settings → Coaching stays in step.
 * Tier-2 writes (goals, deletions) keep asking whatever this says.
 */
export function AutoLogToggle({ className, compact = false }: { className?: string; compact?: boolean }) {
  const settings = useSharedSettings();
  const toast = useToast();
  const [pending, setPending] = useState<boolean | null>(null);
  const saved = settings?.data?.preferences[AUTO_LOG_PREF] === true;
  const on = pending ?? saved;
  const ready = Boolean(settings?.data);

  const toggle = async () => {
    if (!settings || pending !== null) return;
    const next = !on;
    setPending(next);
    try {
      const view = await api.settings.patch({ preferences: { [AUTO_LOG_PREF]: next } });
      settings.setData(view);
      notifyDataChanged();
      playSound('tap');
      toast.push({
        title: next ? 'Auto-log on' : 'Coach will ask first',
        detail: next ? 'Routine meals, sets & weigh-ins log instantly with Undo. Goals & deletions still ask.' : 'Every Coach write now waits for your approval.',
        tone: 'ok',
        ttlMs: 3200,
      });
    } catch (error) {
      toast.fail('Auto-log was not changed', error);
    } finally {
      setPending(null);
    }
  };

  const Icon = on ? Zap : ShieldCheck;
  const label = on ? 'Auto-log on' : 'Ask first';
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={`Auto-log: ${on ? 'on' : 'off, Coach asks first'}. ${AUTO_LOG_HINT}`}
      title={AUTO_LOG_HINT}
      disabled={!ready || pending !== null}
      onClick={toggle}
      className={cx(
        'tactile inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-[12px] font-semibold transition-colors duration-150 disabled:cursor-wait',
        on ? 'border-accent/45 bg-accent-soft text-accent-ink' : 'border-line bg-surface text-ink-2 hover:border-line-strong',
        !ready && 'opacity-60',
        className,
      )}
    >
      <Icon size={13} strokeWidth={2.2} aria-hidden className="shrink-0" />
      <span className={cx(compact && 'hidden sm:inline')}>{label}</span>
      <span
        aria-hidden
        className={cx('relative ml-0.5 inline-flex h-[14px] w-[24px] shrink-0 items-center rounded-full border transition-colors', on ? 'border-accent bg-accent' : 'border-line-strong bg-sunken')}
      >
        <span className={cx('absolute h-[10px] w-[10px] rounded-full bg-elevated transition-transform duration-150', on ? 'translate-x-[11px]' : 'translate-x-[1px]')} />
      </span>
    </button>
  );
}
