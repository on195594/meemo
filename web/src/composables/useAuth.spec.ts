import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import { useAuth, hasSessionHint } from './useAuth';
import { clearOfflineData } from '../utils/pwa';

vi.mock('../utils/pwa', () => ({ clearOfflineData: vi.fn(async () => {}) }));

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((yes) => { resolve = yes; });
  return { promise, resolve };
}

const alice = { id: 'synthetic-a', username: 'alice', displayName: 'Alice', email: 'alice@example.test' };
const bob = { id: 'synthetic-b', username: 'bob', displayName: 'Bob', email: 'bob@example.test' };

describe('auth offline cache coordination', () => {
  beforeEach(() => {
    useAuth()._resetState();
    localStorage.clear();
    vi.mocked(clearOfflineData).mockReset().mockResolvedValue();
    vi.spyOn(api.auth, 'profile').mockResolvedValue({ user: alice });
    vi.spyOn(api.auth, 'login').mockResolvedValue({ user: bob });
    vi.spyOn(api.auth, 'logout').mockResolvedValue({});
    vi.spyOn(api.public, 'users').mockResolvedValue({ users: [] });
  });
  afterEach(() => vi.restoreAllMocks());

  it('waits for old cache cleanup before sending login and before exposing the new user', async () => {
    const before = deferred();
    const after = deferred();
    const entered = deferred();
    vi.mocked(clearOfflineData).mockReturnValueOnce(before.promise).mockImplementationOnce(() => { entered.resolve(); return after.promise; });
    const auth = useAuth();
    const login = auth.login('bob', 'synthetic-password');
    expect(api.auth.login).not.toHaveBeenCalled();
    before.resolve();
    await entered.promise;
    expect(api.auth.login).toHaveBeenCalledOnce();
    expect(api.auth.profile).not.toHaveBeenCalled();
    expect(auth.user.value).toBeNull();
    after.resolve();
    expect(await login).toEqual({ success: true });
    expect(auth.user.value?.id).toBe(bob.id);
  });

  it('does not restore a different session when the login profile is missing', async () => {
    vi.mocked(api.auth.login).mockRestore();
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({}));
    const auth = useAuth();
    expect(await auth.login('bob', 'synthetic-password')).toMatchObject({ success: false });
    expect(api.auth.profile).not.toHaveBeenCalled();
    expect(auth.user.value).toBeNull();
    expect(hasSessionHint()).toBe(false);
  });

  it('finishes logout cleanup before a concurrent login can start', async () => {
    const clearing = deferred();
    const entered = deferred();
    const auth = useAuth();
    await auth.init();
    vi.mocked(clearOfflineData).mockImplementationOnce(() => { entered.resolve(); return clearing.promise; });
    const logout = auth.logout();
    const login = auth.login('bob', 'synthetic-password');
    await entered.promise;
    expect(api.auth.login).not.toHaveBeenCalled();
    clearing.resolve();
    await Promise.all([logout, login]);
    expect(auth.user.value?.id).toBe(bob.id);
    expect(auth.isAuthenticated.value).toBe(true);
    expect(localStorage.getItem('meemo_has_session')).toBe('1');
  });

  it('still logs out remotely and resets local auth if cache cleanup fails', async () => {
    const auth = useAuth();
    await auth.init();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(clearOfflineData).mockRejectedValue(new Error('Cache clear failed'));
    await auth.logout();
    expect(api.auth.logout).toHaveBeenCalledOnce();
    expect(auth.user.value).toBeNull();
    expect(localStorage.getItem('meemo_has_session')).toBeNull();
    expect(console.warn).toHaveBeenCalled();
  });

  it('does not publish a login when the cache clear cannot be acknowledged', async () => {
    vi.mocked(clearOfflineData).mockRejectedValueOnce(new Error('Cache clear failed'));
    expect(await useAuth().login('bob', 'synthetic-password')).toEqual({ success: false, error: 'Cache clear failed' });
    expect(api.auth.login).not.toHaveBeenCalled();
    expect(useAuth().user.value).toBeNull();
  });

  it('keeps logout pending on remote logout failure and prevents init from auto-restoring the session', async () => {
    const auth = useAuth();
    await auth.init();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(api.auth.logout).mockRejectedValue(new Error('offline'));

    await auth.logout();
    expect(auth.user.value).toBeNull();
    expect(auth.logoutPending.value).toBe(true);
    expect(localStorage.getItem('meemo_logout_pending')).toBe('1');
    expect(hasSessionHint()).toBe(false);

    // Simulate reload while still offline: must retry logout and never call profile().
    auth._resetState();
    vi.mocked(api.auth.profile).mockClear();
    vi.mocked(api.auth.logout).mockClear();
    await auth.init();
    expect(api.auth.logout).toHaveBeenCalledOnce();
    expect(api.auth.profile).not.toHaveBeenCalled();
    expect(auth.user.value).toBeNull();
    expect(auth.logoutPending.value).toBe(true);

    // Simulate reload once back online: retry succeeds and clears the pending flag.
    auth._resetState();
    vi.mocked(api.auth.profile).mockClear();
    vi.mocked(api.auth.logout).mockClear().mockResolvedValue({});
    await auth.init();
    expect(api.auth.logout).toHaveBeenCalledOnce();
    expect(api.auth.profile).not.toHaveBeenCalled();
    expect(auth.user.value).toBeNull();
    expect(auth.logoutPending.value).toBe(false);
    expect(localStorage.getItem('meemo_logout_pending')).toBeNull();
  });

  it('finishes pending logout retry before a concurrent login starts and clears pending flag on login', async () => {
    localStorage.setItem('meemo_logout_pending', '1');
    const pendingLogout = deferred();
    const entered = deferred();
    vi.mocked(api.auth.logout).mockImplementationOnce(() => {
      entered.resolve();
      return pendingLogout.promise.then(() => ({}));
    });

    const auth = useAuth();
    const initPromise = auth.init();
    await entered.promise;
    const loginPromise = auth.login('bob', 'synthetic-password');
    expect(api.auth.login).not.toHaveBeenCalled();

    pendingLogout.resolve();
    await Promise.all([initPromise, loginPromise]);
    expect(auth.user.value?.id).toBe(bob.id);
    expect(auth.logoutPending.value).toBe(false);
    expect(localStorage.getItem('meemo_logout_pending')).toBeNull();
  });
});
