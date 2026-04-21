'use client';

import { useCallback, useEffect, useState } from 'react';
import { KEYS, loadString, saveString } from '@/lib/storage';
import type { Theme } from '@/lib/types';

/**
 * Theme state synced with the `data-theme` attribute on <html>.
 * The root layout's inline bootstrap already sets the initial attribute
 * before React mounts, so this hook just mirrors the attribute into React
 * state and writes back on toggle.
 */
export function useTheme() {
  const [theme, setThemeState] = useState<Theme>('dark');

  useEffect(() => {
    const current = (document.documentElement.getAttribute('data-theme') as Theme | null) ?? 'dark';
    setThemeState(current);
  }, []);

  const setTheme = useCallback((next: Theme) => {
    document.documentElement.setAttribute('data-theme', next);
    saveString(KEYS.THEME, next);
    setThemeState(next);
  }, []);

  const toggle = useCallback(() => {
    const cur = (document.documentElement.getAttribute('data-theme') as Theme | null) ?? 'dark';
    setTheme(cur === 'light' ? 'dark' : 'light');
  }, [setTheme]);

  // Late-load fallback (in case bootstrap script failed)
  useEffect(() => {
    const saved = loadString(KEYS.THEME, '');
    if (saved === 'light' || saved === 'dark') setTheme(saved);
  }, [setTheme]);

  return { theme, setTheme, toggle };
}
