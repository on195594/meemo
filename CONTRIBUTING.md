# Contributing

Contributions are released under the project's MIT License.

## Setup

See [Development](README.md#development) for setup requirements and commands, and the [documentation index](docs/README.md) for current contracts and runbooks.

## Change guidelines

- Keep HTTP concerns in `src/http/`, business logic in `src/services/`, persistence in `src/database/`, and filesystem storage in `src/storage/` (`connect-mongo` session config lives in `src/http/session.ts`).
- Use strict TypeScript and native ESM, `.ts` extensions on relative Node imports, `import type` for type-only imports, erasable syntax and Promise-first `async`/`await`. No runtime transpiler. Keep `shared/` independent of packages, I/O, Node and DOM APIs. Follow `.editorconfig`.
- Never commit generated build output (`public/`, `web/dist/`), `node_modules/`, secrets, local accounts, attachments, or database files.
- Test server/script behavior in `src/test/` (Mocha) and Vue components/composables/routes in `web/src/` (Vitest); keep build/typecheck checks free of source-string/file-inventory duplication and preserve auth, security, accessibility, and recovery invariants when refactoring tests.
- Update relevant docs (`README.md`, `docs/ARCHITECTURE.md`, `docs/BACKUP_RESTORE.md`, `docs/RELEASE_CHECKLIST.md`) when behavior, contracts, or operations change.
- Report vulnerabilities via [SECURITY.md](SECURITY.md), never in public issues.

## Changes and pull requests

For single-maintainer work, commit focused changes directly on `master` after relevant checks pass (Conventional Commits like `fix:`, `feat:`, `docs:` preferred). External contributors should fork, branch, and open a PR summarizing the change and verification run.

CI validates PRs and pushes to `master` (including multi-arch container builds without publishing); see [Published RC releases](docs/RELEASE_CHECKLIST.md#published-rc-releases) for the manual RC release workflow.

## Validation

Run only the checks relevant to what changed:

| Change | Checks |
| --- | --- |
| Documentation or metadata | `git diff --check` and relative Markdown links |
| Server or scripts | `npm run typecheck`, `npm run test:unit`, then `npm run build` and `npm test` or `npm test -- src/test/<file>-test.ts` |
| Frontend | `npm --prefix web run typecheck`, `npm --prefix web test`, `npm run build` |
| Dockerfile / container | `docker build .`; Compose smoke check when runtime spans services |
| `deploy.sh` only | `bash -n deploy.sh` and `npx --no-install mocha src/test/deploy-test.ts` |

The test runner creates a private attachment directory and a fresh database per run. By default it owns a temporary `mongo:8` container. Only on a dedicated disposable MongoDB server, set `MEEMO_TEST_MONGODB_URL=mongodb://127.0.0.1:27017/meemo_test` (optional namespace suffix: underscore and 1–12 lowercase letters/digits). The runner appends a random ID and verifies the actual database selected by the driver before cleanup. It does not use the application URL. Do not invoke database suites directly.

`npm run verify:integration` requires Docker Compose 2.24.4+ (port override), curl and Python 3. It builds a unique image and uses fresh project volumes and a loopback-only port, then removes those resources. Do not run it against a production configuration.

Routine host deployment uses [Deployment and releases](docs/RELEASE_CHECKLIST.md#routine-host-deployment) and updates only the Meemo container.
