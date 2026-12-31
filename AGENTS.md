# Working in Meemo

Use the [architecture](docs/ARCHITECTURE.md) for ownership, [contribution guide](CONTRIBUTING.md) for conventions and checks, and [runbooks](docs/README.md) for operations.

- Trace runtime, script, build and test callers before editing. Reuse existing libraries and one implementation per rule. Migrate internal consumers together; preserve external contracts, stored data, auth and validation.
- Use strict, erasable TypeScript and native Node ESM. Keep Vue decisions independent of I/O where possible. Do not edit generated assets, commit secrets or local data, or overwrite unrelated changes.
- Run [relevant checks](CONTRIBUTING.md#validation). Keep `MEEMO_TEST_MONGODB_URL` unset; never bypass `runTests` for database suites. Use Compose integration only when requested or required for full acceptance, with disposable resources and no production mounts or shared services.
- On the 2-vCPU host, limit heavy jobs to two and serialize builds and integration. Track long jobs in the background with reduced priority, PID, log and exit status. Verify completion before reporting success.
- For ordinary tasks, verify, commit focused Conventional Commits and push directly to `master`. Never force-push.
- Production deployment, traffic or credential changes, destructive migrations and deletion outside disposable task resources require separate explicit authorization. Follow the [release checklist](docs/RELEASE_CHECKLIST.md); deploy only Meemo via `./deploy.sh`. Do not restart shared MongoDB or other apps.
