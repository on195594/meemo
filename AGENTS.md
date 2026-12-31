# AGENTS.md

Instructions for coding agents working in Meemo.

## Project Overview

Meemo currently uses Node.js/Express, Vue 3 + TypeScript, MongoDB, filesystem attachments, and Docker. The [refactoring plan](docs/REFACTOR_PLAN.md) describes the target, not the running system. A request to review or update the plan is not a request to implement it.

## Source Map (current checkout; update paths in the cutover)

- `app.js` & `src/lifecycle.js`: Process lifecycle, MongoDB/HTTP startup, and graceful shutdown.
- `src/http/`: Express routing, input validation, auth middleware, API handlers, and optional MCP v2 protocol/OAuth/tool endpoints.
- `src/services/`: Domain logic (notes, search, attachments, sharing, import/export, settings, health, auth, and MCP auth/note services).
- `src/database/`: MongoDB persistence (`things`, `settings`, `users`, `mcp_*`).
- `src/storage/`: Filesystem attachments and short-lived MCP bootstrap callback storage.
- `src/users.js`: User accounts and bcrypt password handling.
- `web/`: Vue 3 + TypeScript frontend (`public/` and `web/dist/` are generated build output; do not hand-edit).
- `web/src/api/`: HTTP types and client. During refactoring, use `web/src/domain/` for pure client decisions and `shared/` only for rules with real consumers on both sides.
- `src/test/` & `web/src/`: Backend and frontend test suites.
- `docs/`: Architecture, assistant, and operational runbooks (see [docs/README.md](docs/README.md)).

## Core Rules

1. **Investigate first**: Inspect relevant callers and tests before modifying code.
2. **Layer separation**: Keep HTTP concerns in `src/http/`, application workflows in `src/services/`, persistence in `src/database/` and files in `src/storage/`. Pure rules do not import those I/O layers.
3. **One owner per rule**: Reuse the platform and existing libraries (Vue 3, Vue Router, Zod, markdown-it, DOMPurify, focus-trap). Keep business decisions independent of Vue and I/O. Do not rebuild framework features or add speculative layers. Migrate internal callers together; preserve external behavior.
4. **Language**: Follow the current runtime for unrelated fixes. The refactor replaces the Node entry point, all server code, tests and Node scripts together with strict TypeScript and native ESM. No mixed JS/TS backend, legacy launchers or parallel source trees. Use Promise-first `async`/`await` for async work and follow `.editorconfig`.
5. **Security & State**: Never weaken auth or validation. Never commit secrets, hashes, or local data. Preserve unrelated user changes.
6. **Delivery**: Use focused Conventional Commits. For ordinary tasks, verify the requested behavior, commit and push directly to `master`; no PR required. For the refactor, use the workflow below.

## Long-running refactor: one cutover

- **Scope**: When asked to implement the [plan](docs/REFACTOR_PLAN.md), follow its dependencies and acceptance criteria through the requested scope. A full run retains MongoDB and includes the planned tooling, tests, CI, documentation and final integration checks. Do not add a second backend or a generic persistence framework. Checkpoints track work, not releases. Continue to full acceptance without routine approvals. If asked for only a subset, respect that scope and keep incomplete implementation off `master`.
- **Progress**: Use focused checks while editing, then verify the complete candidate from a clean checkout. Fix failures at their source and rerun. If blocked, continue independent work; never mark missing evidence as a pass. Report a blocker when no safe work remains or a user decision is required.
- **Git**: Use an isolated branch or worktree based on clean `master`. Local checkpoint commits are for recovery only. After full acceptance squash the complete change into one Conventional Commit on `master`, verify its tree matches the tested candidate, then push. If the base moved, integrate it on the branch and revalidate first. Never force-push.
- **Resume**: Maintain one local, untracked `.pi/tasks/meemo-refactor.md` when implementation begins. Overwrite at milestones, before interruption and during long jobs: scope, branch/HEAD, completed checks and evidence, pending changes, jobs, blockers and next action. On resume verify Git state, logs and exit status before repeating work. Keep secrets and local data out of checkpoints and build contexts.
- **Resources**: On the 2-vCPU host, run at most two CPU-heavy jobs at once and serialize builds/integration. Background long jobs with reduced priority, capture PID, log and exit status, and continue other work. Starting a job is not passing its check.

## Validation

Use targeted checks while editing; expand for shared contracts, builds and full acceptance. Run scripts only after they exist in the checkout.

- **Docs/rules**: `git diff --check` and relative Markdown links.
- **Pure logic / server types**: `npm run test:unit` and `npm run typecheck` in the TS candidate.
- **Frontend single test**: `npm --prefix web test -- src/path/to/file.spec.ts` (fast)
- **Frontend types**: `npm --prefix web run typecheck`
- **Frontend suite / bundle**: `npm --prefix web test` / `npm run build`
- **Backend / Database / API**: `npm test` or `npm test -- src/test/<file>-test.js` (`.ts` in the candidate). Use disposable test databases and attachment directories only. Before the isolation checks are in place, unset `MEEMO_TEST_MONGODB_URL` and use the runner's temporary MongoDB container; never point destructive suites at an existing database.
- **Deploy Script Check**: `bash -n deploy.sh && npx --no-install mocha src/test/deploy-test.js` (`.ts` in the candidate).
- **Compose**: `npm run verify:integration` is included in final acceptance of the full refactor or when explicitly requested. First verify a unique disposable project, fresh volumes, isolated ports, test credentials and no production mounts, external services or shared resources. Scope teardown to that project. Otherwise skip heavy Compose for routine work.

## Deployment

- Keep the existing MongoDB storage and deployment model. The refactor requires no database reset, data migration, account recreation or credential invalidation.
- Production deployment, traffic changes, destructive migrations, credential changes and data removal outside disposable task resources require separate explicit authorization. For the current deployment use `./deploy.sh` only as authorized; shared MongoDB and other apps are out of scope.
- Docs or test-only changes do not require rebuilding or redeploying.
