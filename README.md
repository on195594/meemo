# emo

A self-hosted notes app with a Vue 3 interface, Express, MongoDB and filesystem attachments.

- Write Markdown, checklists, hashtags and wikilinks with auto-save. Browse colored cards in a grid or list, pin, duplicate, archive and restore from Trash.
- Search by text or tag, share individual notes or a public RSS feed, and export or import notes and files as a `.tar` archive.
- Install the PWA for cached offline reading. Optional [Gemini assistant access](docs/GEMINI_ASSISTANT.md) is disabled by default.

## Quick start

For a standalone instance with Docker Compose:

```sh
export SESSION_SECRET="$(openssl rand -hex 32)"
docker compose up --build -d
```

Open <http://localhost:3000> and register the first account. Keep the secret stable across restarts; see [`.env.example`](.env.example). Use `docker compose logs -f` for logs and `docker compose down` to stop. **Adding `-v` deletes both the database and attachment volumes.**

Before public use, secure registration, set `APP_ORIGIN` to the public HTTPS origin and configure a trusted [reverse proxy](docs/nginx-reverse-proxy.conf).

## Configuration

Upgrading from Meemo? Keep the original Compose project name (`docker compose -p <original-project> ...`) to reuse the database and attachment volumes. The standalone app service is now `emo`. Database names, `MEEMO_*` settings, browser storage keys and archive format are unchanged.

The [standalone Compose file](docker-compose.yml) sets production mode, internal port `3000`, MongoDB at `mongodb://mongodb:27017/meemo` and storage at `/app/data/storage`. It reads these host variables from the environment or `.env`:

| Variable | Compose default | Purpose |
| --- | --- | --- |
| `SESSION_SECRET` | Required | Session signing secret; direct development runs generate a temporary secret if unset |
| `SESSION_MAX_AGE_DAYS` | `30` | Rolling session lifetime, integer 1–365 |
| `REGISTRATION_MODE` | `first-user` | `open`, `first-user` or `disabled`; development defaults to `open` |
| `APP_ORIGIN` | `http://localhost:3000` | RSS links and production HTTPS cookie security |
| `MEEMO_PORT` | `3000` | Published host port; adjust `APP_ORIGIN` separately |

Node does not load `.env` automatically. Pass the following directly to the process or explicitly add them to the container environment. Listing them in the host `.env` alone does not forward them.

| Runtime variable | Default |
| --- | --- |
| `MONGODB_URL`, `ATTACHMENT_DIR` | `mongodb://127.0.0.1:27017/meemo`, repository `storage/` |
| `BIND_ADDRESS`, `PORT` | `0.0.0.0`, `3000` (`VITE_DEV_PORT` takes precedence) |
| `TRUST_PROXY`, `CORS_ORIGIN` | Loopback and unique-local proxies; no credentialed cross-origin access unless origins are listed, comma-separated |
| `MAX_ATTACHMENT_SIZE`, `MAX_IMPORT_SIZE` | 10 MiB and 50 MiB respectively, in bytes |
| `SHUTDOWN_TIMEOUT_MS` | `15000` |
| `LOGIN_RATE_LIMIT_MAX`, `LOGIN_RATE_LIMIT_WINDOW_MS` | 10 failed logins per IP in 60,000 ms |
| `REGISTER_RATE_LIMIT_MAX`, `TRANSFER_RATE_LIMIT_MAX` | 60 registrations and 60 transfers per IP per minute |

## Gemini assistant (optional)

Follow [callback discovery](docs/GEMINI_ASSISTANT.md#discover-the-actual-gemini-callbacks-safely) before [enabling MCP and OAuth](docs/GEMINI_ASSISTANT.md#enable-deliberately). Manage grants under **Settings → Manage assistant connections**.

## Development

Use Node.js 24.2+ (native TypeScript and `import.meta.main`), npm and Docker.

```sh
npm ci
npm --prefix web ci
npm run build
./localdevelopment
```

`./localdevelopment` uses a local `mongo-server-meemo` container. To use your own MongoDB, set `MONGODB_URL` and run `npm start` instead. `npm run build:web` updates only `web/dist/`; `npm run build` also publishes the bundle to `public/`. See [validation and test isolation](CONTRIBUTING.md#validation).

To inspect orphan attachments without deleting them, run `node scripts/gc-attachments.ts --dry-run` with a matching `MONGODB_URL` and `ATTACHMENT_DIR`.

## Production deployment

The managed host uses a separate Compose project and shared MongoDB. Follow the [release checklist](docs/RELEASE_CHECKLIST.md), not the standalone quick start. See [backup and restore](docs/BACKUP_RESTORE.md) before data operations.

## Project history

emo is independently maintained by [on195594](https://github.com/on195594). It builds on [Meemo](https://github.com/jakoblo/meemo) under the [MIT license](LICENSE). Earlier pull requests and release notes remain in the [original repository](https://github.com/on195594/meemo).

[Documentation](docs/README.md) · [Architecture](docs/ARCHITECTURE.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [MIT License](LICENSE)
