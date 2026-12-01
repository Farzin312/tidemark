'use client';

import { useSyncExternalStore } from 'react';

/**
 * "Add to Home Screen" state. Chromium fires `beforeinstallprompt` once, early in a page load, so the listener
 * is attached when this module first loads (Today's setup guide and Settings both import it) and the event is
 * kept until someone asks to install. Safari never fires it: iOS installs through the Share sheet instead.
 */
interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export type InstallPlatform = 'ios' | 'android' | 'desktop';
export type InstallOutcome = 'accepted' | 'dismissed' | 'unavailable';

let deferred: BeforeInstallPromptEvent | null = null;
let installed = false;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (event) => {
    // Keep the browser's own mini-infobar away; the prompt is shown from our Install button instead.
    event.preventDefault();
    deferred = event as BeforeInstallPromptEvent;
    emit();
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    installed = true;
    emit();
  });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function isStandalone(): boolean {
  const iosStandalone = (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return iosStandalone || window.matchMedia('(display-mode: standalone)').matches;
}

function platform(): InstallPlatform {
  const ua = navigator.userAgent;
  // iPadOS reports itself as a Mac; the touch points give it away.
  if (/iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'ios';
  return /Android/.test(ua) ? 'android' : 'desktop';
}

/** A primitive snapshot (`"<canInstall><installed><standalone>:<platform>"`) so React can compare it by value. */
function snapshot(): string {
  return `${deferred ? 1 : 0}${installed ? 1 : 0}${isStandalone() ? 1 : 0}:${platform()}`;
}

const SERVER_SNAPSHOT = '000:desktop';

async function install(): Promise<InstallOutcome> {
  const event = deferred;
  if (!event) return 'unavailable';
  // A captured prompt can be shown once.
  deferred = null;
  emit();
  try {
    await event.prompt();
    return (await event.userChoice).outcome;
  } catch {
    return 'unavailable';
  }
}

export interface InstallState {
  /** The browser offered a native install prompt that has not been used yet. */
  canInstall: boolean;
  /** Installed during this visit, or already running as the installed app. */
  installed: boolean;
  platform: InstallPlatform;
  install: () => Promise<InstallOutcome>;
}

export function useInstallPrompt(): InstallState {
  const snap = useSyncExternalStore(subscribe, snapshot, () => SERVER_SNAPSHOT);
  const [flags = '000', where = 'desktop'] = snap.split(':');
  return {
    canInstall: flags[0] === '1',
    installed: flags[1] === '1' || flags[2] === '1',
    platform: where === 'ios' || where === 'android' ? where : 'desktop',
    install,
  };
}
