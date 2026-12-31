# Documentation index

## Current contracts and operations

- [Project README](../README.md): quick start, environment configuration, development commands, and repository layout.
- [Architecture](ARCHITECTURE.md): module boundaries, persistence, offline SW, performance, and change guardrails.
- [Design system](../DESIGN.md): Paper Journal tokens, 12-color palette, typography, layout, and component specifications.
- [Contribution guide](../CONTRIBUTING.md): coding style, testing boundaries, and [validation matrix](../CONTRIBUTING.md#validation).
- [Agent instructions](../AGENTS.md): repository working rules and targeted verification commands.
- [Security policy](../SECURITY.md): vulnerability reporting, supported branches, and dependency audits.
- [Gemini assistant](GEMINI_ASSISTANT.md): default-disabled MCP read/write tools, OAuth 2.1 / PKCE setup, budgets, privacy, and recovery.
- [Backup and restore](BACKUP_RESTORE.md): database and attachment backup/restore runbook on the shared MongoDB host.
- [Deployment and releases](RELEASE_CHECKLIST.md): routine Meemo-only deployment, rollback, and RC release workflow.
- [Nginx reference](nginx-reverse-proxy.conf): sample TLS, compression, and static-caching reverse proxy configuration.

## Proposals

- [Refactoring plan (中文)](REFACTOR_PLAN.md): pure TypeScript rules, Vue view boundaries, milestone checks, and the SQLite decision for a fresh installation. Not the current deployment contract.

## Repository maintenance

- Root scripts (`app.js`, `start.sh`, `deploy.sh`, `runTests`, `localdevelopment`) are intentional runtime/ops entry points.
- Remove unused code only after verifying runtime, test, script, and build callers. Keep documentation and links synchronized when behavior changes.
