# Meemo

Meemo is a self-hosted manager for notes, ideas, links, bookmarks, and tasks backed by Express, Vue 3, MongoDB, and filesystem attachment storage.

## Features

- Paper Journal masonry/list card stream and expanded note editor with 12-color theming, checklists, hashtags, wikilinks, and auto-save
- Fast 4,000-char / 40-line list previews with MongoDB `$text` search and relevance scoring
- Attachments, archive, pinned notes, note duplication ("Make a copy"), public sharing/RSS, private links, and reversible Trash
- Portable `.tar` import/export containing JSON notes and attachment files
- Local username/password accounts (bcrypt + MongoDB sessions) and optional, default-disabled MCP + OAuth assistant access
- Installable PWA offline shell with session-fenced cache invalidation and Docker Compose deployment

## Quick start

Requirements: Docker with Docker Compose.

```sh
export SESSION_SECRET="$(openssl rand -hex 32)"
docker compose up --build -d
```

Open <http://localhost:3000>, register an account, and sign in. Use `docker compose logs -f` for logs and `docker compose down` to stop (`docker compose down -v` deletes both `meemo_data` and `mongodb_data` volumes).

For public hosting or reverse proxy setup, set `APP_ORIGIN="https://meemo.example.com"` and adapt [`docs/nginx-reverse-proxy.conf`](docs/nginx-reverse-proxy.conf) for TLS and gzip/brotli compression.

## Configuration

| Variable | Application default | Compose value | Purpose |
| --- | --- | --- | --- |
| `PORT` | `3000` (or `VITE_DEV_PORT`) | `3000` | Container HTTP port |
| `BIND_ADDRESS` | `0.0.0.0` | `0.0.0.0` | HTTP listen address |
| `MONGODB_URL` | `mongodb://127.0.0.1:27017/meemo` | `mongodb://mongodb:27017/meemo` | MongoDB connection URL |
| `APP_ORIGIN` | `http://localhost` (RSS); unset otherwise | `http://localhost:3000` | Public origin for RSS/wikilinks and HTTPS production `Secure` cookies |
| `ATTACHMENT_DIR` | `./storage` | `/app/data/storage` | Filesystem attachment directory |
| `SESSION_SECRET` | Random in dev; required in prod | Host `SESSION_SECRET` | Session signing secret |
| `REGISTRATION_MODE` | `open` in dev; `first-user` in prod | `first-user` | Account registration: `open`, `first-user`, or `disabled` |
| `TRUST_PROXY` | `loopback, uniquelocal` | App default | Express `trust proxy` setting |
| `CORS_ORIGIN` | Unset | Unset | Optional comma-separated credentialed CORS origins |
| `MAX_ATTACHMENT_SIZE` | `10485760` (10MB) | App default | Max attachment upload bytes |
| `MAX_IMPORT_SIZE` | `52428800` (50MB) | App default | Max import `.tar` archive bytes |
| `SHUTDOWN_TIMEOUT_MS` | `15000` | App default | Graceful HTTP shutdown timeout (ms) |
| `LOGIN_RATE_LIMIT_WINDOW_MS` | `60000` | App default | Login rate-limit window (ms) |
| `LOGIN_RATE_LIMIT_MAX` | `10` | App default | Max failed logins per IP per window |
| `REGISTER_RATE_LIMIT_MAX` | `60` | App default | Max registrations per IP per minute |
| `TRANSFER_RATE_LIMIT_MAX` | `60` | App default | Max import/export requests per IP per minute |
| `MEEMO_PORT` | — | `3000` | Host port mapped to container port `3000` |
| `MCP_ENABLED` | `false` | Not forwarded | Exact `'true'` enables MCP + OAuth assistant access |
| `MCP_PUBLIC_URL` | Unset | Not forwarded | Fixed HTTPS origin in MCP full/setup mode |
| `MCP_REDIRECT_URIS` | Unset | Not forwarded | Exact approved HTTPS callback URIs (comma-separated, no spaces) |
| `MCP_ALLOWED_ORIGINS` | Public origin only | Not forwarded | Optional comma-separated HTTPS browser origins |
| `MCP_BOOTSTRAP_UNTIL` | Unset | Not forwarded | Setup-only UTC deadline (`<= 30m`); requires `MCP_ENABLED=false` |
| `MCP_PROTOCOL_DEADLINE_MS` | `15000` | Not forwarded | Timeout (ms) for MCP/OAuth protocol requests |

See `.env.example` for non-secret keys. Node does not load `.env` automatically; pass environment variables explicitly (`docker-compose.yml` does not forward MCP keys).

## Gemini assistant (optional)

Meemo supports optional, default-disabled MCP v2 + OAuth 2.1 access managed under **Settings → Manage assistant connections**. See [Gemini assistant](docs/GEMINI_ASSISTANT.md) for tools, [safe callback discovery](docs/GEMINI_ASSISTANT.md#discover-the-actual-gemini-callbacks-safely), [deliberate enablement](docs/GEMINI_ASSISTANT.md#enable-deliberately), budgets, and recovery.

## Development

Requirements: Node.js 24.2+ (native TypeScript and `import.meta.main`), npm, and Docker.

```sh
npm ci
npm --prefix web ci
npm run build
./localdevelopment
```

- `npm run build` compiles `web/` into `web/dist/` and copies into `public/` (`npm run build:web` updates only `web/dist/`).
- `npm run typecheck` checks the whole backend, scripts and tests without emitting JavaScript. `npm run test:unit` runs pure Mocha tests without Docker or MongoDB. Run `npm test` for the full suite in a disposable `mongo:8` container, and `npm --prefix web test` for Vitest. See [targeted checks and test isolation](CONTRIBUTING.md#validation).
- To run Node against an external MongoDB instance, set `MONGODB_URL` and use `npm start` (`node app.ts`). To inspect attachment orphans, use `node scripts/gc-attachments.ts --dry-run` with the matching `MONGODB_URL` and `ATTACHMENT_DIR`. This does not remove files.

## Production deployment

Production uses an independently operated shared MongoDB instance and updates only the `meemo` container via `./deploy.sh` from a clean committed checkout when deployment is authorized. See [Deployment and releases](docs/RELEASE_CHECKLIST.md) for rollout/rollback rules and [Backup and restore](docs/BACKUP_RESTORE.md) for host directory boundaries and recovery.

## Project structure

| Path | Contents |
| --- | --- |
| `app.ts`, `src/lifecycle.ts` | Runtime startup (`startServer`), MongoDB pool lifecycle, graceful shutdown |
| `shared/`, `src/note-content.ts` | Shared colors/tag syntax; server-only Markdown scanning, derivation and rich content |
| `src/http/` | Express app, sessions, uploads, REST routes, Zod validation, optional MCP v2 + OAuth 2.1 handlers |
| `src/services/` | Domain logic (auth, notes, search, attachments, sharing, RSS, health, import/export, MCP) |
| `src/database/` | MongoDB persistence (`things`, `settings`, `users`, `mcp_*`) |
| `src/storage/` | Filesystem attachments and temporary MCP setup callback storage |
| `src/users.ts` | User account operations and bcrypt hashing |
| `scripts/` | Frontend build, orphan attachment GC, Compose integration verification |
| `src/test/` | Mocha backend tests |
| `web/` | Vue 3 + Vite + TypeScript frontend (`web/src/api/types.ts` for HTTP DTOs) and Vitest tests |
| `docs/` | [Documentation index](docs/README.md), architecture, and runbooks |
| `public/`, `web/dist/` | Generated build artifacts (do not hand-edit or commit) |

## Docs & license

- [Documentation index](docs/README.md) · [Architecture](docs/ARCHITECTURE.md) · [Design system](DESIGN.md) · [Contribution guide](CONTRIBUTING.md)
- [Gemini assistant](docs/GEMINI_ASSISTANT.md) · [Backup and restore](docs/BACKUP_RESTORE.md) · [Release checklist](docs/RELEASE_CHECKLIST.md) · [Security policy](SECURITY.md)

Meemo is licensed under the [MIT License](LICENSE).
