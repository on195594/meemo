# Architecture

Meemo is a browser-based notes manager served by Express and backed by MongoDB and filesystem attachment storage.

## Runtime flow

1. `app.ts` provides the `startServer` runtime entry point, managed by `src/lifecycle.ts` (`DatabaseManager`, `ShutdownManager`).
2. `src/http/app.ts` provides the injected `createApp` Express factory; `src/http/session.ts` and `src/http/uploads.ts` own session and upload middleware.
3. `src/http/router.ts` mounts domain routes under `src/http/routes/`; Zod schemas validate body, query, and path input before handlers run.
4. `src/http/responses.ts` maps failures to stable API error codes without exposing stack traces or filesystem paths.
5. `src/services/` implements authentication, notes, search, attachments, sharing, RSS rendering (`src/services/rss-renderer.ts`), health, import/export, and MCP auth/note behavior without depending on Express.
6. `src/database/` reads and writes unified MongoDB collections (`things` and `settings` partitioned by `ownerId`, plus `users`, `system_config`, and optional TTL-backed `mcp_*` collections; sessions use `connect-mongo`).
7. `src/storage/local-storage.ts` owns persistent attachment filesystem access, and `src/storage/mcp-bootstrap.ts` handles short-lived setup callback capture.
8. `src/database/users.ts` owns MongoDB `users` / `system_config` persistence and `src/users.ts` owns account logic and bcrypt password verification.
9. `npm run build` compiles `web/` with Vite into `web/dist/` and copies it to `public/`, serving the Vue 3 SPA.

`things` is the authoritative single source of truth for notes and tags (`/api/tags` aggregates `things.tags` by `ownerId` directly). Ordinary note mutations (`add`, `put`, `del`, `restore`) write atomically to `things` with optimistic revision CAS (`expectedRevision`).

The startup path binds `createRepos(db)` and an attachment root per application. Indexes, readiness, requests, OAuth and GC use those resources. The session store borrows `db.client` with an explicit `db.databaseName`; only the creator closes the pool, including when startup fails. Account and note rules belong in services; the HTTP layer only validates, delegates and formats responses. Settings have no extra workflow beyond their scoped repository.

## Note contracts

- `shared/note-colors.ts` and `shared/tags.ts` own the cross-runtime palette and tag grammar. They have no runtime dependencies. Markdown context belongs to `src/note-content.ts`; the browser renders and sanitizes separately.
- REST replaces editable fields (omitted color is preserved); MCP merges a restricted patch on a private note. `thing-service.ts` builds the allowed fields. Derive tags and external links from content and **final attachments** before the atomic write. An unchanged MCP body retains stored link types and tags; imports derive in bulk without HTTP or rich rendering.
- `search-service.ts` parses terms, tags, phrases and mode. Only `database/things.ts` builds Mongo filters and decides whether to project/sort by text score. List and assistant summary queries order by pinned first, then score if applicable, then modification time and ID descending. Full-text mode uses offset pagination; regular lists also support a cursor.

## Data and authentication

| Data | Storage |
| --- | --- |
| Notes, tags, settings, sessions | MongoDB (`things` with `things.tags`, `settings`, `sessions`) |
| Attachments | `ATTACHMENT_DIR` partitioned by stable `userId` |
| Accounts | MongoDB `users` collection |

Interactive login uses username/password authentication (bcrypt hashes) and creates a persistent rolling 30-day session cookie and MongoDB-backed session with a stable user ID (configurable via `SESSION_MAX_AGE_DAYS`). Optional MCP clients use separately consented, resource-bound OAuth tokens that cannot authenticate ordinary REST endpoints.

## Optional MCP assistant

`src/http/app.ts` mounts `src/http/mcp.ts` protocol routes before static/SPA/session handling (with static assets served before general request logging, and cookie-authenticated MCP connection APIs mounted after session middleware). Enabled mode uses the official MCP v2 SDK (`@modelcontextprotocol/server`, `@modelcontextprotocol/node`, `@modelcontextprotocol/express`) for stateless Streamable HTTP and Bearer resource verification paired with Express OAuth 2.1 authorization-code/PKCE handlers in `src/http/mcp-oauth.ts`. Configuration is fixed at startup and defaults off; reserved protocol/API paths return 404 when disabled.

A mutually exclusive setup window (`MCP_BOOTSTRAP_UNTIL`, max 30 minutes) publishes discovery and a rejection-only registration receiver via `src/storage/mcp-bootstrap.ts`, capturing bounded Google callback URLs in private temporary storage for manual review before whitelist configuration.

`src/services/mcp-auth-service.ts` and `src/database/mcp.ts` manage grant/user/resource binding and five TTL-backed `mcp_*` collections (`clients`, `requests`, `codes`, `grants`, `tokens`), storing opaque credentials as SHA-256 hashes. `src/http/mcp-tools.ts` exposes 8 scoped read/write tools backed by `src/services/mcp-note-service.ts` and `thing-service.ts`, rejecting writes to public/shared notes and recording a single-level transient `assistant` trace cleared on the owner's next REST write or restore. See [Gemini assistant](GEMINI_ASSISTANT.md) for the tool list, configuration, scopes, protocol budgets, and recovery.

## Frontend state ownership

- The route query is the source of truth for search, tag, archive, and trash filters.
- Auth, notes, and settings use explicit composable stores (`useAuth`, `useNotes`, `useSettings`); request generations discard stale out-of-order responses across user/session transitions.
- `web/src/domain/noteMutation.ts` builds full updates and merges against the edit baseline, not the current list. Metadata edits and undo preserve indentation and trailing newlines; whitespace checks do not rewrite stored content.
- `NoteDetailModal` retains its last server snapshot and revision across filtered edits, deduplicates in-flight auto-saves, pauses auto-save on non-retryable errors or after 3 failed retries, and saves on hide/close. On `revision_conflict`, `useNotes.updateNote` re-reads and retries a field-level three-way merge unless both sides modified the same field or the competing write came from an assistant.
- Note duplication ("Make a copy") creates an independent unpinned, unarchived, private copy in Notes (duplicating the dialog draft without saving/closing the original; locked while pending).
- `web/src/utils/image.ts` downscales JPEG/PNG/WebP uploads in the browser to a 2048px long edge (converting PNG/WebP to WebP unless already `<= 2048px` and `<= 1,000,000` bytes, or smaller unchanged).
- `ActionMenu.vue` and `usePopoverPosition.ts` provide WAI-ARIA menus and viewport-clamped popovers for card/dialog actions, account menus, and color pickers.
- Unsaved composer/dialog drafts mirror to `localStorage` (`meemo_draft:*`, scoped by user ID) via a 300ms throttle (`createDraftScheduler`) and clear on explicit logout.

## Offline shell (service worker)

Production builds register `web/public/sw.js` and a web app manifest so the app starts from cached assets and supports offline note viewing:

- **Strategies**: Navigations are network-first (2.5s timeout → cached `index.html`); hashed `/assets/` are cache-first; same-origin `GET /api/*` reads are network-first with cached `meemo-data-v2` fallback. Writes, auth, `/api/files`, export/import, health, OAuth, `/assistant`, and MCP APIs bypass caching.
- **Session & cache fencing**: The worker tracks generations (`dataGeneration`, `authChanges`) and serializes `meemo-data-v2` operations so current-session 401s or login/logout transitions drop stale offline reads/writes; failed deletion persists an invalidation tombstone in `meemo-shell-v1`.
- **Client handling**: Login/logout await acknowledged worker cleanup (blocking login on failed cleanup, never blocking logout); client request generations suppress late 401s on XHR uploads/imports.
- **Rollback**: Publish a `sw.js` that deletes `meemo-*` caches and calls `self.registration.unregister()`.

## HTTP surface

Ordinary routes are registered by `src/http/router.ts` from `src/http/app.ts`; optional `/mcp`, `/oauth/*`, `/.well-known/*`, and `/api/mcp/*` are mounted by `src/http/mcp.ts` (`/assistant/*` are SPA views):

- `/api/register`, `/api/login`, `/api/logout`, `/api/profile`: account creation (returning profile on login), session auth, and profile lookup.
- `/api/things`, `/api/things/:id/restore`, `/api/files`, `/api/tags`, `/api/settings`: authenticated API with revision CAS and reversible trash (`GET /api/things` supports keyset `cursor` pagination returning `nextCursor`, retaining `skip` for backwards compatibility). Owner-only files send `Cache-Control: private, no-cache`; public/shared files send `public, max-age=0`.
- `/api/import`, `/api/export`: `.tar` archive transfer with size limits, rollback, and path-traversal checks.
- `/api/public/*`, `/api/rss/*`, `/public/*`, `/shared/*`, `/note/:thingId`: public feeds, RSS, shared views, and private note links.
- `/api/health/live`, `/api/health/ready`: liveness and readiness probes.

HTTP DTO types for the Vue client live in `web/src/api/types.ts`. When changing an endpoint, update its route handler, `web/src/api/types.ts`, `web/src/api/client.ts`, and backend/frontend tests.

## Performance and caching

- **MongoDB ESR & text indexes (`src/database/things.ts`)**: Compound indexes `{ ownerId: 1, modifiedAt: -1 }`, `{ ownerId: 1, deletedAt: 1, archived: 1, sticky: -1, modifiedAt: -1, _id: -1 }`, `{ ownerId: 1, deletedAt: 1, tags: 1, archived: 1, sticky: -1, modifiedAt: -1, _id: -1 }`, sparse `{ 'attachments.identifier': 1 }`, and weighted text index `owner_text_content_tags` (`{ ownerId: 1, content: 'text', tags: 'text' }`). `connect-mongo` shares `DatabaseManager`'s pool with `touchAfter` capped at one day or half the TTL, whichever is smaller.
- **Backend fast paths & streaming**: `src/note-content.ts` derives links and tags without HTML rendering. Assistant writes skip rich rendering. Adds avoid a read-after-write, imports use `insertManyFull`, projections limit file and export reads, and upload type checks read 12 bytes.
- **Reverse proxy offload**: [`nginx-reverse-proxy.conf`](nginx-reverse-proxy.conf) handles TLS and Gzip/Brotli compression; Express serves `/assets/` with `max-age=31536000, immutable` and HTML/`sw.js` with `no-cache`.
- **Frontend memoization**: `web/src/utils/markdown.ts` caches rendered HTML in a 500-entry LRU map (`<= 16,384` UTF-16 code units). `NoteCard.vue` caps list previews at 4,000 code units / 40 lines; `NotesView.vue` keeps cards mounted across column changes using `layoutMasonry` (`web/src/utils/masonry.ts`) and `ResizeObserver`; first-party views and dialogs are statically bundled for offline/post-deploy reliability while `vue`/`vue-router` and `markdown-it`/`dompurify` split into `vendor-core` and `vendor-markdown`.

## Architectural guardrails & change checklist

- **Complexity budget**: Keep Meemo a clean modular monolith. Do not introduce microservices, Redis, Kafka, Elasticsearch, vector databases, Pinia, or extra test runners without measured necessity.
- **Single source of truth**: Avoid dual-write projections or permanent internal compatibility shims.
- **Thing-field change checklist**: When adding or altering a persisted Thing field, inspect `src/database/things.ts`, `src/http/routes/things.ts`, `src/services/import-export-service.ts`, `src/services/mcp-note-service.ts` / `src/http/mcp-tools.ts`, and `web/src/`.

## Build and deployment

`Dockerfile` runs a multi-stage Alpine build (`web-builder` + `builder`) and copies `shared/` alongside `web/` for Vite and alongside `src/` for Node. The final image runs `node app.ts` via `start.sh` as user `1000:1000`, without development dependencies. See [Deployment and releases](RELEASE_CHECKLIST.md) and [Backup and restore](BACKUP_RESTORE.md).
