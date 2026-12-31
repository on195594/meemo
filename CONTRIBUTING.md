# Contributing

Contributions are released under the project's MIT License.

Start with [development setup](README.md#development) and the [architecture](docs/ARCHITECTURE.md). Update the relevant [documentation](docs/README.md) when a contract or operation changes. Report vulnerabilities via [SECURITY.md](SECURITY.md), never in public issues.

## Change guidelines

- Follow `.editorconfig`. Use strict TypeScript, native ESM, explicit `.ts` on relative Node imports, `import type`, erasable syntax and Promise-first `async`/`await`. No runtime transpiler. Leave the service worker and shell entry points native.
- Keep pure rules free of Vue and I/O. Reuse the existing platform and libraries rather than adding a second implementation.
- Exercise server behavior in `src/test/` (Mocha) and UI behavior in `web/src/` (Vitest). Prefer behavior over source-string and file-list checks. Preserve auth, security, accessibility and recovery coverage.
- Never commit generated assets (`public/`, `web/dist/`), dependencies, secrets, local accounts, attachments or databases.

## Changes and pull requests

For single-maintainer work, commit focused changes directly on `master` after relevant checks pass (Conventional Commits like `fix:`, `feat:`, `docs:` preferred). External contributors should fork, branch, and open a PR summarizing the change and verification run.

CI validates PRs and pushes to `master` (including multi-arch container builds without publishing); see [Published RC releases](docs/RELEASE_CHECKLIST.md#published-rc-releases) for the manual RC release workflow.

## Validation

Run only the checks relevant to what changed:

| Change | Checks |
| --- | --- |
| Documentation or metadata | `git diff --check` and relative Markdown links |
| Server or scripts | `npm run typecheck`, `npm run test:unit`, then `npm run build` and `npm test` or `npm test -- src/test/<file>-test.ts` |
| Frontend | `npm --prefix web run typecheck`, `npm --prefix web test` (or append `-- src/path/to/file.spec.ts`), `npm run build` |
| `shared/` or HTTP contracts | Run both server and frontend checks |
| Dockerfile / container | `docker build .`; Compose smoke check when runtime spans services |
| `deploy.sh` only | `bash -n deploy.sh` and `npx --no-install mocha src/test/deploy-test.ts` |

The test runner creates a private attachment directory and a fresh database per run. Leave `MEEMO_TEST_MONGODB_URL` unset for the default disposable `mongo:8` container. Pure `npm run test:unit` tests need no database or Docker. Only on a dedicated disposable MongoDB server, set `MEEMO_TEST_MONGODB_URL=mongodb://127.0.0.1:27017/meemo_test` (optional namespace suffix: underscore and 1–12 lowercase letters/digits). The runner appends a random ID and verifies the actual database selected by the driver before cleanup. It does not use the application URL. Do not invoke database suites directly.

`npm run verify:integration` requires Docker Compose 2.24.4+ (port override), curl and Python 3. It builds a unique image and uses fresh project volumes and a loopback-only port, then removes those resources. Do not run it against a production configuration.

Routine host deployment uses [Deployment and releases](docs/RELEASE_CHECKLIST.md#routine-host-deployment) and updates only the Meemo container.
