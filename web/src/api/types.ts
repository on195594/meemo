export type NoteColor =
  | 'default'
  | 'coral'
  | 'peach'
  | 'sand'
  | 'mint'
  | 'sage'
  | 'fog'
  | 'storm'
  | 'dusk'
  | 'blossom'
  | 'clay'
  | 'chalk';

export interface UserProfile {
  id: string;
  username: string;
  displayName: string;
  email: string;
}

export interface PublicUserProfile {
  id: string;
  username: string;
  displayName: string;
}

export interface PublicUserSummary {
  username: string;
  displayName: string;
}

export interface AttachmentDescriptor {
  identifier: string;
  fileName?: string;
  type?: 'image' | 'unknown';
  mime?: string;
  size?: number;
}

export interface ExternalContentItem {
  url: string;
  type: 'image' | 'unknown';
}

export interface AssistantWrite {
  action: 'create' | 'update' | 'delete';
  client: string;
  at: number;
  previous?: {
    content?: string;
    color?: NoteColor;
    archived?: boolean;
    sticky?: boolean;
  };
}

export interface Thing {
  _id: string;
  ownerId: string;
  content: string;
  richContent: string;
  createdAt: number;
  modifiedAt: number;
  revision: number;
  deletedAt?: number;
  tags: string[];
  externalContent?: ExternalContentItem[];
  attachments: AttachmentDescriptor[];
  public: boolean;
  shared: boolean;
  archived: boolean;
  sticky: boolean;
  color?: NoteColor;
  score?: number;
  assistant?: AssistantWrite;
}

export interface McpConnection {
  id: string;
  clientName: string;
  scope: string;
  createdAt: string;
  expiresAt: string;
}

export interface McpConnectionsResponse {
  enabled: boolean;
  resource: string;
  csrfToken: string;
  connections: McpConnection[];
}

export interface McpConsentResponse {
  clientName: string;
  username: string;
  scope: string;
  expiresIn: number;
  csrfToken: string;
}

export interface RegisterRequest {
  username: string;
  password: string;
  email: string;
  displayName: string;
}

export interface LoginRequest {
  username: string;
  password: string;
}

export interface CreateThingRequest {
  content: string;
  attachments?: (string | AttachmentDescriptor)[];
  color?: NoteColor;
}

export interface UpdateThingRequest {
  content: string;
  attachments?: (string | AttachmentDescriptor)[];
  public?: boolean;
  shared?: boolean;
  archived?: boolean;
  sticky?: boolean;
  color?: NoteColor;
  expectedRevision: number;
}

export interface SaveSettingsRequest {
  settings: Record<string, unknown>;
}

export interface ImportResult {
  imported: number;
  failed: number;
  total: number;
}

export type SearchMode = 'regex' | 'text';

export interface ListPublicThingsQuery {
  filter?: string;
  mode?: SearchMode;
  skip?: number;
  limit?: number;
}

export interface ListThingsQuery extends ListPublicThingsQuery {
  sticky?: boolean;
  archived?: boolean;
  deleted?: boolean;
}

export interface LoginResponse {
  user?: UserProfile;
}

export interface ProfileResponse {
  user: UserProfile;
}

export interface ListThingsResponse {
  things: Thing[];
}

export interface ThingResponse {
  thing: Thing;
}

export interface GetSettingsResponse {
  settings: Record<string, unknown>;
}

export interface ListPublicUsersResponse {
  users: PublicUserSummary[];
}

export interface GetPublicUserResponse {
  user: PublicUserProfile;
}
