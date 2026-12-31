# Architecture

Meemo is a modular monolith: one Express application serves the Vue 3 SPA, REST API and optional MCP/OAuth endpoints. MongoDB stores structured data, the filesystem stores attachments. Keep these boundaries unless measurements justify more infrastructure.

## Runtime and ownership

| Owner | Responsibility |
| --- | --- |
| [app.ts](../app.ts), [lifecycle.ts](../src/lifecycle.ts) | Start the HTTP listener after index setup, report readiness and drain on shutdown. Only the creator closes a MongoDB pool, including on startup failure. |
| [HTTP app](../src/http/app.ts), [router](../src/http/router.ts) | Bind repositories, storage and sessions per app. Mount protocol endpoints before static files, then parse requests, establish sessions and dispatch browser routes. Validate inputs with Zod; map failures to stable codes without leaking internals. |
| [Services](../src/services/) | Coordinate account, note, search, sharing, RSS, attachment, transfer and assistant workflows without Express. Settings go directly to the owner-scoped repository. |
| [Repositories](../src/database/index.ts) | Bind queries, indexes and readiness to one database. Separate `things` and `settings` by `ownerId`. Accounts use `users`; the first-registration claim lives in `system_config`. |
| [Storage](../src/storage/local-storage.ts) | Store attachments under stable user IDs. Use the same root and database for reads, writes and orphan cleanup. |

[Accounts](../src/users.ts) verify bcrypt passwords; login and profile return the same `{ user }` shape. [Sessions](../src/http/session.ts) use a rolling cookie and MongoDB `sessions`, borrowing the application's client with the explicit database name. Existing cookies follow the configured lifetime; the store throttles touches to at most one day or half the lifetime, whichever is shorter.

## Note contracts

- **Derivation.** [Shared rules](../shared/) own color keys and tag syntax without dependencies, Node or DOM APIs. [Note content](../src/note-content.ts) handles Markdown context. Derive tags and external links from the body and **final attachments** before writing. `/api/tags` aggregates stored tags by owner; reads do not repair old rows.
- **Writes.** [REST](../src/http/routes/things.ts) replaces editable fields, preserving omitted color. Update, delete and restore require `expectedRevision` (428 if absent). [MongoDB](../src/database/things.ts) checks owner, revision and trash state atomically. Conflicts and unsafe increments return 409 without modifying the note. Deletion removes public, shared and pinned status.
- **Search.** [Search service](../src/services/search-service.ts) parses terms, tags and phrases. The repository builds filters and orders pinned notes first, then text score when applicable, modification time and ID descending. The SPA passes the server's opaque `nextCursor` back as `cursor`. REST also accepts `skip`; a cursor cannot accompany a positive offset or `mode=text`. Public lists and full-text search use offsets.
- **Transfer.** [Import/export](../src/services/import-export-service.ts) packages JSON and attachments in a tar archive. Verify paths and the manifest before writing. Imports derive fields without HTML rendering and preserve historical link types only for matching URLs. On failure, roll back unmodified imports and remove copied files only after checking live references. Keep referenced files, stop file cleanup if the lookup fails, and report incomplete rollback alongside the original error.
- **Changes.** When a field changes, check REST, persistence, transfer, assistant tools and the [Vue client and DTOs](../web/src/api/) together. Never introduce a separate write path for derived tags or silent data migrations.

## Access boundaries

- `/api/register`, `/api/login`, `/api/logout` and `/api/profile` manage accounts and sessions. Notes, tags, settings, uploads and transfer require owner access. `/api/health/live` reports process status; `/api/health/ready` also checks the database, storage and shutdown state.
- `/api/users`, `/api/public/*` and `/api/rss/*` serve discovery and public views. `/shared/:thingId` uses the shared-note endpoint; `/note/:thingId` requires owner authentication. [File downloads](../src/http/routes/files.ts) check the note and attachment reference; private files require revalidation and cannot be cached publicly.
- [MCP](../src/http/mcp.ts) is off by default. Protocol requests use resource-bound OAuth tokens, not browser sessions; consent and connection management use authenticated browser routes. Setup mode captures candidate callbacks but cannot grant access. [Assistant writes](../src/services/mcp-note-service.ts) patch only private notes. Metadata edits preserve stored tags and link types. Owner edits and restore clear the single-level assistant trace. See [Gemini assistant](GEMINI_ASSISTANT.md) for scopes, budgets and recovery.

## Frontend state

- The URL owns filters. [Composables](../web/src/composables/) own auth, notes and settings. Request generations discard stale responses on account or filter changes. The notes cursor distinguishes a first-page retry from an exhausted list.
- [Edit and merge rules](../web/src/domain/noteMutation.ts) use the edit baseline, not the current list. Preserve Markdown indentation and trailing newlines. Queue checklist clicks as task changes against the displayed snapshot; only successful writes in that sequence advance the baseline. On conflict, retry once after a three-way merge unless both sides changed the same field or an assistant intervened.
- The dialog retains the last server snapshot across filtered edits, coalesces saves and pauses after non-retryable errors or three failed retries. Drafts are scoped by user ID and cleared on explicit logout. Duplicating a draft creates a private, unpinned, unarchived copy without saving or closing the original.
- The UI sanitizes rendered Markdown and bounds card previews to 4,000 UTF-16 code units or 40 lines. [Masonry](../web/src/utils/masonry.ts) uses measured heights with an estimate until layout is known. See [design](../DESIGN.md).

## Delivery and offline reads

Vite builds `web/dist/` and the [build script](../scripts/build-frontend.ts) publishes it to `public/`. The [container](../Dockerfile) includes shared TypeScript in both build and runtime stages and runs Node as a non-root user. Express revalidates HTML and the service worker, caches hashed assets as immutable for a year and other root assets for one day.

The [service worker](../web/public/sw.js) prefers the network for navigation and eligible same-origin API reads, falling back to the cached shell or data. Hashed assets are cache-first. Writes, login, logout, registration, files, transfer, health and assistant protocols bypass data caching. Offline reading does not queue writes.

Login waits for acknowledged cache cleanup; logout still proceeds if cleanup fails. Session transitions and current-session 401s invalidate pending reads. Failed deletion leaves a persistent invalidation marker so old data cannot reappear. To retire the worker, publish a replacement that deletes `meemo-*` caches and unregisters itself.
