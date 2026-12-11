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
  wideNavbar?: boolean;
  publicBackground?: boolean;
  keepPositionAfterEdit?: boolean;
  backgroundImageDataUrl?: string;
}

// theme is intentionally absent: the device-local meemo_theme is the fallback, not 'auto'.
const defaultSettings: AppSettings = {
  title: 'Meemo',
  wide: false,
  wideNavbar: false,
  publicBackground: false,
  keepPositionAfterEdit: false,
  backgroundImageDataUrl: '',
};

const settings = ref<AppSettings>({ ...defaultSettings, theme: getStoredTheme() });
const isLoading = ref(false);
const hasLoaded = ref(false);
const error = ref<string | null>(null);
let requestGeneration = 0;
let activeSettingsPromise: Promise<AppSettings> | null = null;

function applyToDOM(s: AppSettings) {
  if (typeof document !== 'undefined') {
    document.title = s.title || 'Meemo';
    const activeTheme = s.theme || getStoredTheme();
    applyThemeToDOM(activeTheme);
    if (s.backgroundImageDataUrl) {
      document.body.style.backgroundImage = `url("${s.backgroundImageDataUrl}")`;
      document.body.style.backgroundSize = 'cover';
      document.body.style.backgroundAttachment = 'fixed';
      document.body.classList.add('has-custom-bg');
    } else {
      document.body.style.backgroundImage = '';
      document.body.classList.remove('has-custom-bg');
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
  isLoading.value = false;
  hasLoaded.value = false;
  error.value = null;
  applyToDOM(settings.value);
}

export function useSettings() {
  async function loadSettings(): Promise<AppSettings> {
    if (activeSettingsPromise) return activeSettingsPromise;
    const generation = ++requestGeneration;
    isLoading.value = true;
    error.value = null;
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
      } catch (err: any) {
        if (generation !== requestGeneration) return settings.value;
        if (err.status !== 401) {
          error.value = err.message || 'Failed to load settings';
        }
        return settings.value;
      } finally {
        if (generation === requestGeneration) isLoading.value = false;
        activeSettingsPromise = null;
      }
    })();
    return activeSettingsPromise;
  }

  async function saveSettings(updates: Partial<AppSettings>): Promise<{ success: boolean; error?: string }> {
    activeSettingsPromise = null;
    const generation = ++requestGeneration;
    isLoading.value = true;
    error.value = null;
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
      const msg = err.message || 'Failed to save settings';
      error.value = msg;
      return { success: false, error: msg };
    } finally {
      if (generation === requestGeneration) isLoading.value = false;
    }
  }

  return {
    settings,
    isLoading,
    hasLoaded,
    error,
    loadSettings,
    saveSettings,
  };
}
