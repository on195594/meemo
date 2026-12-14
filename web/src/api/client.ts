import type {
  AttachmentDescriptor,
  CreateThingRequest,
  GetPublicUserResponse,
  GetSettingsResponse,
  ImportResult,
  ListPublicThingsQuery,
  ListPublicUsersResponse,
  ListThingsQuery,
  ListThingsResponse,
  LoginRequest,
  LoginResponse,
  McpConnectionsResponse,
  McpConsentResponse,
  NoteColor,
  ProfileResponse,
  PublicUserProfile,
  RegisterRequest,
  SaveSettingsRequest,
  Thing,
  ThingResponse,
  UpdateThingRequest,
  UserProfile,
} from './types';

interface ApiErrorDetails {
  status: string;
  code: string;
  message: string;
}

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export type {
  AttachmentDescriptor,
  McpConnectionsResponse,
  McpConsentResponse,
  NoteColor,
  PublicUserProfile,
  RegisterRequest,
  Thing,
  UserProfile,
};

export type UnauthorizedHandler = (path: string, error: ApiError) => void;
const unauthorizedHandlers = new Set<UnauthorizedHandler>();
let authGeneration = 0;

type PrefetchWindow = Window & {
  __meemoPrefetch?: Record<string, { url: string; response: Promise<Response> }>;
};

function clearPrefetch(): void {
  if (typeof window !== 'undefined') {
    delete (window as PrefetchWindow).__meemoPrefetch;
  }
}

function consumePrefetch(path: string, options: RequestInit, requestGeneration: number): Promise<Response> | null {
  if (typeof window === 'undefined' || requestGeneration !== 0) return null;
  if (options.method && options.method !== 'GET') return null;
  const map = (window as PrefetchWindow).__meemoPrefetch;
  const endpoint = path.split('?')[0];
  const entry = map?.[endpoint];
  if (!map || !entry) return null;
  // The first GET claims this slot, even if navigation changed the query since boot.
  delete map[endpoint];
  if (Object.keys(map).length === 0) clearPrefetch();
  return entry.url === path && !options.signal ? entry.response : null;
}

export function onUnauthorized(handler: UnauthorizedHandler): () => void {
  unauthorizedHandlers.add(handler);
  return () => {
    unauthorizedHandlers.delete(handler);
  };
}

function notifyUnauthorized(path: string, error: ApiError): void {
  clearPrefetch();
  for (const handler of unauthorizedHandlers) {
    try {
      handler(path, error);
    } catch (e) {
      console.error('Unauthorized handler threw an error:', e);
    }
  }
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const requestGeneration = authGeneration;
  const prefetched = consumePrefetch(path, options, requestGeneration);
  let response: Response;
  if (prefetched) {
    response = await prefetched;
  } else {
    const headers = new Headers(options.headers || {});
    if (!headers.has('Content-Type') && !(options.body instanceof FormData)) {
      headers.set('Content-Type', 'application/json');
    }

    response = await fetch(path, {
      ...options,
      headers,
      credentials: 'same-origin',
    });
  }

  if (!response.ok) {
    let errorCode = 'request_failed';
    let errorMessage = response.statusText;
    try {
      const errorJson = (await response.json()) as ApiErrorDetails;
      if (errorJson.code) errorCode = errorJson.code;
      if (errorJson.message) errorMessage = errorJson.message;
    } catch {
      // Body not JSON, fallback to statusText
    }
    const apiError = new ApiError(response.status, errorCode, errorMessage);
    if (response.status === 401 && requestGeneration === authGeneration && !path.startsWith('/api/login') && !path.startsWith('/api/register')) {
      notifyUnauthorized(path, apiError);
    }
    throw apiError;
  }

  if (response.status === 204 || response.headers.get('content-length') === '0') {
    return {} as T;
  }

  return (await response.json()) as T;
}

export const api = {
  auth: {
    login: async (username: LoginRequest['username'], password: LoginRequest['password']) => {
      authGeneration++;
      clearPrefetch();
      try {
        return await request<LoginResponse>('/api/login', {
          method: 'POST',
          body: JSON.stringify({ username, password }),
        });
      } finally {
        authGeneration++;
      }
    },
    logout: async () => {
      authGeneration++;
      clearPrefetch();
      try {
        return await request<{}>('/api/logout', {
          method: 'POST',
        });
      } finally {
        authGeneration++;
      }
    },
    register: (data: RegisterRequest) =>
      request<{}>('/api/register', {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    profile: () => request<ProfileResponse>('/api/profile'),
  },

  mcp: {
    connections: () => request<McpConnectionsResponse>('/api/mcp/connections'),
    consent: (id: string) => request<McpConsentResponse>(`/api/mcp/consent?request=${encodeURIComponent(id)}`),
    decide: (id: string, allow: boolean, csrfToken: string) => request<{ redirectUrl: string }>('/api/mcp/consent', {
      method: 'POST', headers: { 'X-CSRF-Token': csrfToken }, body: JSON.stringify({ request: id, allow }),
    }),
    revoke: (id: string, csrfToken: string) => request<void>(`/api/mcp/connections/${encodeURIComponent(id)}`, {
      method: 'DELETE', headers: { 'X-CSRF-Token': csrfToken },
    }),
  },

  things: {
    list: (params?: ListThingsQuery, signal?: AbortSignal) => {
      const query = new URLSearchParams();
      if (params?.filter) query.set('filter', params.filter);
      if (params?.mode) query.set('mode', params.mode);
      if (params?.sticky !== undefined) query.set('sticky', String(params.sticky));
      if (params?.archived !== undefined) query.set('archived', String(params.archived));
      if (params?.deleted !== undefined) query.set('deleted', String(params.deleted));
      if (params?.skip !== undefined) query.set('skip', String(params.skip));
      if (params?.limit !== undefined) query.set('limit', String(params.limit));
      const qs = query.toString();
      return request<ListThingsResponse>(`/api/things${qs ? '?' + qs : ''}`, { signal });
    },
    get: (id: string) => request<ThingResponse>(`/api/things/${id}`),
    create: (data: CreateThingRequest) =>
      request<ThingResponse>('/api/things', {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    update: (id: string, data: UpdateThingRequest) =>
      request<ThingResponse>(`/api/things/${id}`, {
        method: 'PUT',
        body: JSON.stringify(data),
      }),
    delete: (id: string, expectedRevision: number) =>
      request<{}>(`/api/things/${id}`, {
        method: 'DELETE',
        body: JSON.stringify({ expectedRevision }),
      }),
    restore: (id: string, expectedRevision: number) =>
      request<ThingResponse>(`/api/things/${id}/restore`, {
        method: 'POST',
        body: JSON.stringify({ expectedRevision }),
      }),
  },

  files: {
    upload: (file: File, onProgress?: (percent: number) => void): Promise<AttachmentDescriptor> =>
      uploadMultipart<AttachmentDescriptor>('/api/files', file, 'upload_failed', 'Upload network failed', onProgress),
  },

  transfer: {
    importArchive: (file: File, onProgress?: (percent: number) => void): Promise<ImportResult> =>
      uploadMultipart<ImportResult>('/api/import', file, 'import_failed', 'Import network failed', onProgress),
  },

  settings: {
    get: () => request<GetSettingsResponse>('/api/settings'),
    save: (settings: SaveSettingsRequest['settings']) =>
      request<{}>('/api/settings', {
        method: 'POST',
        body: JSON.stringify({ settings }),
      }),
  },

  public: {
    listThings: (userId: string, params?: ListPublicThingsQuery) => {
      const query = new URLSearchParams();
      if (params?.filter) query.set('filter', params.filter);
      if (params?.mode) query.set('mode', params.mode);
      if (params?.skip !== undefined) query.set('skip', String(params.skip));
      if (params?.limit !== undefined) query.set('limit', String(params.limit));
      const qs = query.toString();
      return request<ListThingsResponse>(`/api/public/${userId}/things${qs ? '?' + qs : ''}`);
    },
    getThing: (userId: string, thingId: string) =>
      request<ThingResponse>(`/api/public/${userId}/things/${thingId}`),
    users: () => request<ListPublicUsersResponse>('/api/users'),
    userProfile: (userId: string) =>
      request<GetPublicUserResponse>(`/api/users/${userId}`),
  },
};

function uploadMultipart<T>(
  path: string,
  file: File,
  defaultCode: string,
  defaultNetworkMessage: string,
  onProgress?: (percent: number) => void,
): Promise<T> {
  const requestGeneration = authGeneration;
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', path);
    xhr.withCredentials = true;

    if (onProgress && xhr.upload) {
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) {
          onProgress(Math.round((event.loaded / event.total) * 100));
        }
      };
    }

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText) as T);
        } catch {
          reject(new ApiError(xhr.status, 'parse_error', 'Failed to parse response'));
        }
      } else {
        let code = defaultCode;
        let message = xhr.statusText;
        try {
          const err = JSON.parse(xhr.responseText);
          if (err.code) code = err.code;
          if (err.message) message = err.message;
        } catch {}
        const apiError = new ApiError(xhr.status, code, message);
        if (xhr.status === 401 && requestGeneration === authGeneration) {
          notifyUnauthorized(path, apiError);
        }
        reject(apiError);
      }
    };

    xhr.onerror = () => {
      reject(new ApiError(0, 'network_error', defaultNetworkMessage));
    };

    const formData = new FormData();
    formData.append('file', file);
    xhr.send(formData);
  });
}
