import { APP_NAME } from '../../../shared/brand.ts';
import { ref } from 'vue';
import { api } from '../api/client';

export type ThemeMode = 'light' | 'dark' | 'auto';

const THEME_STORAGE_KEY = 'meemo_theme';

export function getStoredTheme(): ThemeMode {
  if (typeof localStorage !== 'undefined') {
    const val = localStorage.getItem(THEME_STORAGE_KEY);
    if (val === 'light' || val === 'dark' || val === 'auto') {
      return val;
    }
  }
  return 'auto';
}

function applyThemeToDOM(theme: ThemeMode): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (theme === 'dark') {
    root.setAttribute('data-theme', 'dark');
    root.style.colorScheme = 'dark';
  } else if (theme === 'light') {
    root.setAttribute('data-theme', 'light');
    root.style.colorScheme = 'light';
  } else {
    root.removeAttribute('data-theme');
    root.style.colorScheme = '';
  }
}

export function setStoredTheme(theme: ThemeMode): void {
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  }
  applyThemeToDOM(theme);
}

interface AppSettings {
  title?: string;
  theme?: ThemeMode;
  wide?: boolean;
  backgroundImageDataUrl?: string;
}

// theme is intentionally absent: the device-local meemo_theme is the fallback, not 'auto'.
const defaultSettings: AppSettings = {
  title: APP_NAME,
  wide: false,
  backgroundImageDataUrl: '',
};

const settings = ref<AppSettings>({ ...defaultSettings, theme: getStoredTheme() });
const hasLoaded = ref(false);
let requestGeneration = 0;
let activeSettingsPromise: Promise<AppSettings> | null = null;

function applyToDOM(s: AppSettings) {
  if (typeof document !== 'undefined') {
    document.title = s.title || APP_NAME;
    const activeTheme = s.theme || getStoredTheme();
    applyThemeToDOM(activeTheme);
    if (s.backgroundImageDataUrl) {
      document.body.style.backgroundImage = `url("${s.backgroundImageDataUrl}")`;
      document.body.style.backgroundSize = 'cover';
      document.body.style.backgroundAttachment = 'fixed';
    } else {
      document.body.style.backgroundImage = '';
    }
  }
}

// Initial theme application
if (typeof document !== 'undefined') {
  applyThemeToDOM(getStoredTheme());
}

export function resetSettingsState(): void {
  requestGeneration++;
  activeSettingsPromise = null;
  settings.value = { ...defaultSettings, theme: getStoredTheme() };
  hasLoaded.value = false;
  applyToDOM(settings.value);
}

export function useSettings() {
  async function loadSettings(): Promise<AppSettings> {
    if (activeSettingsPromise) return activeSettingsPromise;
    const generation = ++requestGeneration;
    activeSettingsPromise = (async () => {
      try {
        const res = await api.settings.get();
        if (generation !== requestGeneration) return settings.value;
        const loaded = (res.settings || {}) as AppSettings;
        if (loaded.theme) {
          setStoredTheme(loaded.theme);
        }
        settings.value = {
          ...defaultSettings,
          theme: getStoredTheme(),
          ...loaded,
        };
        hasLoaded.value = true;
        applyToDOM(settings.value);
        return settings.value;
      } catch {
        // Keep the current device/session settings if the request fails.
        return settings.value;
      } finally {
        if (generation === requestGeneration) activeSettingsPromise = null;
      }
    })();
    return activeSettingsPromise;
  }

  async function saveSettings(updates: Partial<AppSettings>): Promise<{ success: boolean; error?: string }> {
    activeSettingsPromise = null;
    const generation = ++requestGeneration;
    if (updates.theme) {
      setStoredTheme(updates.theme);
    }
    const merged = {
      ...settings.value,
      ...updates,
    };

    try {
      await api.settings.save(merged as Record<string, unknown>);
      if (generation !== requestGeneration) return { success: false, error: 'Session changed' };
      settings.value = merged;
      hasLoaded.value = true;
      applyToDOM(settings.value);
      return { success: true };
    } catch (err: any) {
      if (generation !== requestGeneration) return { success: false, error: 'Session changed' };
      return { success: false, error: err.message || 'Failed to save settings' };
    }
  }

  return {
    settings,
    hasLoaded,
    loadSettings,
    saveSettings,
  };
}
