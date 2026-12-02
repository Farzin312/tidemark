'use client';

import { useSyncExternalStore } from 'react';

/** Device-local appearance preferences. The shell switch is the reversible IA experiment from 05 §2.2.3. */
export type Theme = 'light' | 'dark';
export type Shell = 'atelier' | 'chronicle';

export interface Prefs {
  theme: Theme;
  shell: Shell;
}

const KEY = 'cadence.prefs.v1';
const DEFAULTS: Prefs = { theme: 'light', shell: 'atelier' };
const THEME_COLOR: Record<Theme, string> = { light: '#F7FAFA', dark: '#0B1315' };
let current: Prefs = DEFAULTS;
let loaded = false;
const listeners = new Set<() => void>();

function read(): Prefs {
  try {
    const raw = window.localStorage.getItem(KEY);
    const parsed = raw ? (JSON.parse(raw) as Partial<Prefs>) : {};
    const systemDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches === true;
    return {
      theme: parsed.theme === 'dark' || parsed.theme === 'light' ? parsed.theme : systemDark ? 'dark' : 'light',
      shell: parsed.shell === 'chronicle' ? 'chronicle' : 'atelier',
    };
  } catch {
    return DEFAULTS;
  }
}

function apply(prefs: Prefs): void {
  const root = document.documentElement;
  root.dataset.theme = prefs.theme;
  root.dataset.shell = prefs.shell;
  // The layout emits one media-qualified tag per colour scheme; pin them all to the chosen theme.
  const color = prefs.theme === 'dark' ? THEME_COLOR.dark : THEME_COLOR.light;
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) meta.setAttribute('content', color);
}

function getSnapshot(): Prefs {
  if (!loaded) {
    loaded = true;
    current = read();
  }
  return current;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== KEY) return;
    current = read();
    apply(current);
    listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

export function setPrefs(patch: Partial<Prefs>): void {
  current = { ...getSnapshot(), ...patch };
  try {
    window.localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    /* blocked storage: the choice still applies for this session */
  }
  apply(current);
  for (const listener of listeners) listener();
}

export function usePrefs(): Prefs {
  return useSyncExternalStore(subscribe, getSnapshot, () => DEFAULTS);
}

/**
 * Inlined in <head> so the first paint already has the right theme and shell (no flash). It also pins every
 * `<meta name="theme-color">` to the saved theme, so the browser chrome never disagrees with the page.
 */
export const PREFS_BOOT_SCRIPT = `(function(){try{var p=JSON.parse(localStorage.getItem('${KEY}')||'{}');var d=document.documentElement;var t=p.theme==='dark'||p.theme==='light'?p.theme:(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');d.dataset.theme=t;d.dataset.shell=p.shell==='chronicle'?'chronicle':'atelier';var c=t==='dark'?'${THEME_COLOR.dark}':'${THEME_COLOR.light}';var f=function(){var m=document.querySelectorAll('meta[name="theme-color"]');for(var i=0;i<m.length;i++){m[i].setAttribute('content',c);}};f();document.addEventListener('DOMContentLoaded',f);}catch(e){document.documentElement.dataset.theme='light';}})();`;
