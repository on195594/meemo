import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { api as Api, UnauthorizedHandler } from './client';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const errorBody = { code: 'session_expired', message: 'Session expired' };
const unauthorized = () => new Response(JSON.stringify(errorBody), { status: 401 });
const success = () => new Response('{}', { status: 200 });

class FakeXHR {
  static latest: FakeXHR;
  status = 401;
  statusText = 'Unauthorized';
  responseText = JSON.stringify(errorBody);
  withCredentials = false;
  upload: { onprogress?: (event: ProgressEvent) => void } = {};
  onload?: () => void;
  onerror?: () => void;
  open = vi.fn();
  send = vi.fn<(body: FormData) => void>();
  constructor() { FakeXHR.latest = this; }
}

describe('API unauthorized generation', () => {
  let api: typeof Api;
  let handler: ReturnType<typeof vi.fn<UnauthorizedHandler>>;
  let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;

  beforeEach(async () => {
    vi.resetModules();
    fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('XMLHttpRequest', FakeXHR);
    const client = await import('./client');
    api = client.api;
    handler = vi.fn();
    client.onUnauthorized(handler);
  });

  afterEach(() => vi.unstubAllGlobals());

  async function pendingUnauthorized(transport: string) {
    let finish: () => void;
    let request: Promise<unknown>;
    let path: string;
    if (transport === 'fetch network' || transport === 'fetch JSON') {
      path = '/api/profile';
      if (transport === 'fetch network') {
        const network = deferred<Response>();
        fetchMock.mockReturnValueOnce(network.promise);
        finish = () => network.resolve(unauthorized());
      } else {
        const body = deferred<typeof errorBody>();
        const response = unauthorized();
        vi.spyOn(response, 'json').mockReturnValueOnce(body.promise);
        fetchMock.mockResolvedValueOnce(response);
        finish = () => body.resolve(errorBody);
      }
      request = api.auth.profile();
    } else {
      path = transport === 'upload' ? '/api/files' : '/api/import';
      const file = new File(['archive'], 'archive.tar');
      request = transport === 'upload' ? api.files.upload(file) : api.transfer.importArchive(file);
      const xhr = FakeXHR.latest;
      finish = () => xhr.onload!();
    }
    const result = request.catch(error => error);
    await Promise.resolve(); // Let fetch reach a pending JSON body before changing auth.
    return { finish, result, path };
  }

  for (const transport of ['fetch network', 'fetch JSON', 'upload', 'import']) {
    it(`${transport}: current-generation 401 still notifies and rejects`, async () => {
      const pending = await pendingUnauthorized(transport);
      pending.finish();
      const error = await pending.result;
      expect(error).toMatchObject({ name: 'ApiError', status: 401, ...errorBody });
      expect(handler).toHaveBeenCalledExactlyOnceWith(pending.path, error);
    });

    for (const action of ['login', 'logout'] as const) {
      for (const boundary of ['start', 'success', 'HTTP failure', 'network failure']) {
        it(`${transport}: ignores stale 401 at ${action} ${boundary}`, async () => {
          let pending = boundary === 'start' ? await pendingUnauthorized(transport) : undefined;
          const authNetwork = deferred<Response>();
          fetchMock.mockReturnValueOnce(authNetwork.promise);
          const authRequest = action === 'login' ? api.auth.login('alice', 'password') : api.auth.logout();
          const authResult = authRequest.catch(error => error);
          pending ??= await pendingUnauthorized(transport);

          if (boundary !== 'start') {
            if (boundary === 'network failure') authNetwork.reject(new Error('offline'));
            else authNetwork.resolve(boundary === 'HTTP failure'
              ? new Response('{}', { status: 500 }) : success());
            await authResult;
          }
          pending.finish();
          expect(await pending.result).toMatchObject({ name: 'ApiError', status: 401, ...errorBody });
          expect(handler).not.toHaveBeenCalled();
          if (boundary === 'start') {
            authNetwork.resolve(success());
            await authResult;
          }

          // New requests must still expire the current session after the boundary.
          fetchMock.mockResolvedValueOnce(unauthorized());
          await expect(api.auth.profile()).rejects.toMatchObject({ status: 401 });
          expect(handler).toHaveBeenCalledTimes(1);
        });
      }
    }
  }

  it('does not notify for failed login or registration', async () => {
    fetchMock.mockImplementation(async () => unauthorized());
    await expect(api.auth.login('alice', 'wrong')).rejects.toMatchObject({ status: 401, ...errorBody });
    await expect(api.auth.register({ username: 'alice', password: 'wrong', email: '', displayName: 'Alice' }))
      .rejects.toMatchObject({ status: 401, ...errorBody });
    expect(handler).not.toHaveBeenCalled();
  });

  it('discards the unused boot list on the first changed filter', async () => {
    const win = window as Window & { __meemoPrefetch?: unknown };
    win.__meemoPrefetch = {
      '/api/things': { url: '/api/things?archived=false', response: Promise.resolve(Response.json({ things: ['stale'] })) },
    };
    fetchMock.mockImplementation(async () => Response.json({ things: [] }));
    expect(await api.things.list({ archived: true })).toEqual({ things: [] });
    expect(win.__meemoPrefetch).toBeUndefined();
    expect(await api.things.list({ archived: false })).toEqual({ things: [] });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('forwards cursor query parameter for api.things.list without forcing skip', async () => {
    fetchMock.mockImplementation(async () => Response.json({ things: [], nextCursor: null }));
    await api.things.list({ archived: false, limit: 15 });
    await api.things.list({ archived: false, cursor: '0:1700000000000:507f1f77bcf86cd799439011', limit: 15 });
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual([
      '/api/things?archived=false&limit=15',
      '/api/things?archived=false&cursor=0%3A1700000000000%3A507f1f77bcf86cd799439011&limit=15',
    ]);
  });

  it('preserves login/logout request options and successful response shapes', async () => {
    const loginBody = { user: { id: 'alice' } };
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(loginBody)))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    expect(await api.auth.login('alice', 'password')).toEqual(loginBody);
    expect(await api.auth.logout()).toEqual({});
    expect(fetchMock.mock.calls.map(([path, options]) => ({
      path, method: options?.method, credentials: options?.credentials,
      contentType: new Headers(options?.headers).get('Content-Type'), body: options?.body,
    }))).toEqual([
      { path: '/api/login', method: 'POST', credentials: 'same-origin', contentType: 'application/json', body: JSON.stringify({ username: 'alice', password: 'password' }) },
      { path: '/api/logout', method: 'POST', credentials: 'same-origin', contentType: 'application/json', body: undefined },
    ]);
  });

  it('consumes boot prefetch once for GET and discards unused prefetches across auth changes', async () => {
    const win = window as Window & { __meemoPrefetch?: unknown };
    win.__meemoPrefetch = {
      '/api/profile': { url: '/api/profile', response: Promise.resolve(Response.json({ user: { id: 'prefetched' } })) },
      '/api/settings': { url: '/api/settings', response: Promise.resolve(Response.json({ settings: { title: 'Stale' } })) },
    };

    expect(await api.auth.profile()).toEqual({ user: { id: 'prefetched' } });
    expect(fetchMock).not.toHaveBeenCalled();

    // Second call must hit fetch, not reuse the consumed response.
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ user: { id: 'fresh' } }), { status: 200 }));
    expect(await api.auth.profile()).toEqual({ user: { id: 'fresh' } });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Auth transition clears any remaining unused prefetches.
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await api.auth.logout();
    expect(win.__meemoPrefetch).toBeUndefined();

    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ settings: { title: 'Fresh' } }), { status: 200 }));
    expect(await api.settings.get()).toEqual({ settings: { title: 'Fresh' } });
  });
});


describe.each(['upload', 'import'] as const)('XHR %s transport', (transport) => {
  let api: typeof Api;
  let handler: ReturnType<typeof vi.fn<UnauthorizedHandler>>;
  const path = transport === 'upload' ? '/api/files' : '/api/import';
  beforeEach(async () => {
    vi.resetModules();
    vi.stubGlobal('XMLHttpRequest', FakeXHR);
    const client = await import('./client');
    api = client.api;
    handler = vi.fn();
    client.onUnauthorized(handler);
  });
  afterEach(() => vi.unstubAllGlobals());
  function request(file: File, progress?: (percent: number) => void) {
    return transport === 'upload' ? api.files.upload(file, progress) : api.transfer.importArchive(file, progress);
  }

  it('posts multipart data with credentials, reports computable progress and parses 200 JSON', async () => {
    const file = new File(['payload'], 'archive.tar');
    const progress = vi.fn();
    const pending = request(file, progress);
    const xhr = FakeXHR.latest;
    expect(xhr.open).toHaveBeenCalledExactlyOnceWith('POST', path);
    expect(xhr.withCredentials).toBe(true);
    expect(xhr.send.mock.calls[0][0].get('file')).toBe(file);
    xhr.upload.onprogress!(new ProgressEvent('progress', { lengthComputable: false, loaded: 1, total: 3 }));
    expect(progress).not.toHaveBeenCalled();
    xhr.upload.onprogress!(new ProgressEvent('progress', { lengthComputable: true, loaded: 1, total: 3 }));
    xhr.upload.onprogress!(new ProgressEvent('progress', { lengthComputable: true, loaded: 3, total: 3 }));
    expect(progress.mock.calls).toEqual([[33], [100]]);
    const body = transport === 'upload' ? { identifier: 'file-1', fileName: 'archive.tar' } : { total: 3, imported: 2, failed: 1 };
    xhr.status = 200;
    xhr.responseText = JSON.stringify(body);
    xhr.onload!();
    await expect(pending).resolves.toEqual(body);
    expect(handler).not.toHaveBeenCalled();
  });

  it.each(['parse_error', 'network_error'])('rejects %s without notifying', async (failure) => {
    const pending = request(new File(['payload'], 'archive.tar'));
    const xhr = FakeXHR.latest;
    const expected = { status: failure === 'parse_error' ? 200 : 0, code: failure };
    const rejection = expect(pending).rejects.toMatchObject({ name: 'ApiError', ...expected });
    if (failure === 'network_error') xhr.onerror!();
    else {
      xhr.status = 200;
      xhr.responseText = '{';
      xhr.onload!();
    }
    await rejection;
    expect(handler).not.toHaveBeenCalled();
  });
});
