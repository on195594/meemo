import type { components, paths } from '../../../types/generated/api-types';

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

export type UserProfile = components['schemas']['UserProfile'];
export type PublicUserProfile = components['schemas']['PublicUserProfile'];
export type AttachmentDescriptor = components['schemas']['AttachmentDescriptor'];
export type Thing = components['schemas']['Thing'];
export type NoteColor = components['schemas']['NoteColor'];
export type Tag = components['schemas']['Tag'];
export type McpConnectionsResponse = components['schemas']['McpConnectionsResponse'];
export type McpConsentResponse = components['schemas']['McpConsentResponse'];

type JsonResponse<
  Operation extends { responses: object },
  Status extends keyof Operation['responses'],
> = Operation['responses'][Status] extends {
  content: { 'application/json': infer Body };
} ? Body : never;

type RegisterRequest = components['schemas']['RegisterRequest'];
type LoginRequest = components['schemas']['LoginRequest'];
type CreateThingRequest = components['schemas']['CreateThingRequest'];
type UpdateThingRequest = components['schemas']['UpdateThingRequest'];
type SaveSettingsRequest = components['schemas']['SaveSettingsRequest'];
type LoginResponse = JsonResponse<paths['/api/login']['post'], 200>;
type UploadFileResponse = JsonResponse<paths['/api/files']['post'], 201>;
type ImportResponse = JsonResponse<paths['/api/import']['post'], 200>;
type ListThingsQuery = paths['/api/things']['get']['parameters']['query'];
type ListPublicThingsQuery = paths['/api/public/{userId}/things']['get']['parameters']['query'];
type ProfileResponse = JsonResponse<paths['/api/profile']['get'], 200>;
type ListThingsResponse = JsonResponse<paths['/api/things']['get'], 200>;
type GetThingResponse = JsonResponse<paths['/api/things/{id}']['get'], 200>;
type CreateThingResponse = JsonResponse<paths['/api/things']['post'], 201>;
type UpdateThingResponse = JsonResponse<paths['/api/things/{id}']['put'], 201>;
type ListTagsResponse = JsonResponse<paths['/api/tags']['get'], 200>;
type GetSettingsResponse = JsonResponse<paths['/api/settings']['get'], 200>;
type ListPublicThingsResponse = JsonResponse<paths['/api/public/{userId}/things']['get'], 200>;
type GetPublicThingResponse = JsonResponse<paths['/api/public/{userId}/things/{thingId}']['get'], 200>;
type ListPublicUsersResponse = JsonResponse<paths['/api/users']['get'], 200>;
type GetPublicUserResponse = JsonResponse<paths['/api/users/{userId}']['get'], 200>;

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
    get: (id: string) => request<GetThingResponse>(`/api/things/${id}`),
    create: (data: CreateThingRequest) =>
      request<CreateThingResponse>('/api/things', {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    update: (id: string, data: UpdateThingRequest) =>
      request<UpdateThingResponse>(`/api/things/${id}`, {
        method: 'PUT',
        body: JSON.stringify(data),
      }),
    delete: (id: string, expectedRevision: number) =>
      request<{}>(`/api/things/${id}`, {
        method: 'DELETE',
        body: JSON.stringify({ expectedRevision }),
      }),
    restore: (id: string, expectedRevision: number) =>
      request<UpdateThingResponse>(`/api/things/${id}/restore`, {
        method: 'POST',
        body: JSON.stringify({ expectedRevision }),
      }),
    tags: () => request<ListTagsResponse>('/api/tags'),
  },

  files: {
    upload: (file: File, onProgress?: (percent: number) => void): Promise<UploadFileResponse> => {
      const requestGeneration = authGeneration;
      return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', '/api/files');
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
              resolve(JSON.parse(xhr.responseText));
            } catch {
              reject(new ApiError(xhr.status, 'parse_error', 'Failed to parse response'));
            }
          } else {
            let code = 'upload_failed';
            let message = xhr.statusText;
            try {
              const err = JSON.parse(xhr.responseText);
              if (err.code) code = err.code;
              if (err.message) message = err.message;
            } catch {}
            const apiError = new ApiError(xhr.status, code, message);
            if (xhr.status === 401 && requestGeneration === authGeneration) {
              notifyUnauthorized('/api/files', apiError);
            }
            reject(apiError);
          }
        };

        xhr.onerror = () => {
          reject(new ApiError(0, 'network_error', 'Upload network failed'));
        };

        const formData = new FormData();
        formData.append('file', file);
        xhr.send(formData);
      });
    },
  },

  transfer: {
    importArchive: (file: File, onProgress?: (percent: number) => void): Promise<ImportResponse> => {
      const requestGeneration = authGeneration;
      return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', '/api/import');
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
              resolve(JSON.parse(xhr.responseText));
            } catch {
              reject(new ApiError(xhr.status, 'parse_error', 'Failed to parse import response'));
            }
          } else {
            let code = 'import_failed';
            let message = xhr.statusText;
            try {
              const err = JSON.parse(xhr.responseText);
              if (err.code) code = err.code;
              if (err.message) message = err.message;
            } catch {}
            const apiError = new ApiError(xhr.status, code, message);
            if (xhr.status === 401 && requestGeneration === authGeneration) {
              notifyUnauthorized('/api/import', apiError);
            }
            reject(apiError);
          }
        };

        xhr.onerror = () => {
          reject(new ApiError(0, 'network_error', 'Import network failed'));
        };

        const formData = new FormData();
        formData.append('file', file);
        xhr.send(formData);
      });
    },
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
      return request<ListPublicThingsResponse>(`/api/public/${userId}/things${qs ? '?' + qs : ''}`);
    },
    getThing: (userId: string, thingId: string) =>
      request<GetPublicThingResponse>(`/api/public/${userId}/things/${thingId}`),
    users: () => request<ListPublicUsersResponse>('/api/users'),
    userProfile: (userId: string) =>
      request<GetPublicUserResponse>(`/api/users/${userId}`),
  },
};
