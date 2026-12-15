import { ref, computed } from 'vue';
import {
  api,
  type RegisterRequest,
  type UserProfile,
  onUnauthorized,
  ApiError,
} from '../api/client';
import { resetNotesState } from './useNotes';
import { resetSettingsState } from './useSettings';
import { clearDrafts } from '../utils/drafts';
import { clearOfflineData } from '../utils/pwa';

// Module-level singleton state so all components and views share the same auth context
const user = ref<UserProfile | null>(null);
const isLoading = ref(false);
const authError = ref<string | null>(null);
const sessionExpired = ref(false);
const logoutPending = ref(false);
const isFirstUser = ref(false);
const initialized = ref(false);
const SESSION_STORAGE_KEY = 'meemo_has_session';
const LOGOUT_PENDING_KEY = 'meemo_logout_pending';
let authChanges: Promise<unknown> = Promise.resolve();

function changeAuth<T>(action: () => Promise<T>): Promise<T> {
  const result = authChanges.then(action);
  authChanges = result.catch(() => {});
  return result;
}

function hasLogoutPending(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(LOGOUT_PENDING_KEY) === '1';
  } catch {
    return logoutPending.value;
  }
}

function setLogoutPending(pending: boolean): void {
  logoutPending.value = pending;
  try {
    if (typeof localStorage !== 'undefined') {
      if (pending) {
        localStorage.setItem(LOGOUT_PENDING_KEY, '1');
      } else {
        localStorage.removeItem(LOGOUT_PENDING_KEY);
      }
    }
  } catch {
    // Ignore storage errors; in-memory ref still tracks pending state
  }
}

export function hasSessionHint(): boolean {
  if (hasLogoutPending()) return false;
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(SESSION_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function resetUserScopedState(): void {
  resetNotesState();
  resetSettingsState();
}

function setUser(nextUser: UserProfile | null): void {
  // Reset when clearing auth or switching accounts; keep same-session boot prefetches on null -> user.
  if (!nextUser || (user.value && user.value.id !== nextUser.id)) {
    resetUserScopedState();
  }
  user.value = nextUser;
}

function setSessionMarker(active: boolean) {
  if (typeof localStorage !== 'undefined') {
    if (active) {
      localStorage.setItem(SESSION_STORAGE_KEY, '1');
    } else {
      localStorage.removeItem(SESSION_STORAGE_KEY);
    }
  }
}

// Register 401 unauthorized listener to handle expired or invalid sessions
onUnauthorized((path: string) => {
  setSessionMarker(false);
  resetUserScopedState();
  if (user.value) {
    user.value = null;
    sessionExpired.value = true;
  } else if (path !== '/api/profile') {
    sessionExpired.value = true;
  }
});

export function useAuth() {
  const isAuthenticated = computed(() => !!user.value);

  async function checkFirstUser(): Promise<boolean> {
    try {
      const res = await api.public.users();
      isFirstUser.value = !res.users || res.users.length === 0;
    } catch {
      isFirstUser.value = false;
    }
    return isFirstUser.value;
  }

  async function init(force = false): Promise<void> {
    if (initialized.value && !force) return;

    isLoading.value = true;
    authError.value = null;
    try {
      if (hasLogoutPending()) {
        await changeAuth(async () => {
          if (!hasLogoutPending()) return;
          logoutPending.value = true;
          let remoteLoggedOut = false;
          try {
            await clearOfflineData().catch(() => {});
            await api.auth.logout();
            remoteLoggedOut = true;
          } catch (err) {
            console.warn('Pending logout retry failed:', err);
          } finally {
            await clearOfflineData().catch(() => {});
            if (remoteLoggedOut) setLogoutPending(false);
            setUser(null);
            setSessionMarker(false);
            await checkFirstUser();
          }
        });
        return;
      }

      const res = await api.auth.profile();
      setUser(res.user);
      sessionExpired.value = false;
      isFirstUser.value = false;
      setSessionMarker(true);
    } catch (err: any) {
      setUser(null);
      setSessionMarker(false);
      if (err instanceof ApiError && err.status === 401) {
        await checkFirstUser();
      } else {
        authError.value = err.message || 'Failed to authenticate';
      }
    } finally {
      isLoading.value = false;
      initialized.value = true;
    }
  }

  async function login(username: string, password: string): Promise<{ success: boolean; error?: string }> {
    return changeAuth(async () => {
      isLoading.value = true;
      authError.value = null;
      try {
        await clearOfflineData();
        const loginRes = await api.auth.login(username.trim().toLowerCase(), password);
        await clearOfflineData();
        const userProfile = loginRes?.user || (await api.auth.profile()).user;
        if (!user.value) resetUserScopedState();
        setUser(userProfile);
        sessionExpired.value = false;
        isFirstUser.value = false;
        setSessionMarker(true);
        setLogoutPending(false);
        return { success: true };
      } catch (err: any) {
        const msg = err.message || 'Invalid username or password';
        authError.value = msg;
        return { success: false, error: msg };
      } finally {
        isLoading.value = false;
      }
    });
  }

  async function register(payload: RegisterRequest): Promise<{ success: boolean; error?: string }> {
    isLoading.value = true;
    authError.value = null;
    try {
      await api.auth.register({
        username: payload.username.trim().toLowerCase(),
        email: payload.email.trim(),
        displayName: payload.displayName.trim(),
        password: payload.password,
      });

      // Automatically log in following successful registration
      const loginRes = await login(payload.username, payload.password);
      if (loginRes.success) {
        isFirstUser.value = false;
        return { success: true };
      }
      return loginRes;
    } catch (err: any) {
      const msg = err.message || 'Registration failed';
      authError.value = msg;
      return { success: false, error: msg };
    } finally {
      isLoading.value = false;
    }
  }

  async function logout(): Promise<void> {
    return changeAuth(async () => {
      isLoading.value = true;
      setSessionMarker(false);
      setLogoutPending(true);
      clearDrafts();
      resetUserScopedState();
      const clearCache = () => clearOfflineData().catch((err) => console.warn('Offline cache cleanup failed:', err));
      let remoteLoggedOut = false;
      try {
        await clearCache();
        await api.auth.logout();
        remoteLoggedOut = true;
      } catch (err) {
        // Keep pending-logout marker so restart retries remote logout instead of restoring the cookie
        console.warn('Logout warning:', err);
      } finally {
        await clearCache();
        if (remoteLoggedOut) setLogoutPending(false);
        user.value = null;
        sessionExpired.value = false;
        authError.value = null;
        isLoading.value = false;
        await checkFirstUser();
      }
    });
  }

  function clearError(): void {
    authError.value = null;
  }

  function dismissSessionExpired(): void {
    sessionExpired.value = false;
  }

  // Testing helper to reset internal state
  function _resetState(): void {
    resetUserScopedState();
    user.value = null;
    isLoading.value = false;
    authError.value = null;
    sessionExpired.value = false;
    logoutPending.value = false;
    isFirstUser.value = false;
    initialized.value = false;
  }

  return {
    // Reactive state
    user,
    isLoading,
    authError,
    sessionExpired,
    logoutPending,
    isFirstUser,

    // Computed
    isAuthenticated,

    // Actions
    init,
    checkFirstUser,
    login,
    register,
    logout,
    clearError,
    dismissSessionExpired,
    _resetState,
  };
}
