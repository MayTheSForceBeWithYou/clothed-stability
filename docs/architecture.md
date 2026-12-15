# Architecture

## System Overview

`clothed-stability` is a Node.js CLI tool for migrating Azure DevOps projects between organizations. It is designed to be run locally or in a CI pipeline, and operates against the Azure DevOps REST API.

---

## Monorepo Structure

```
/packages
  /core          – shared domain types, config schema, config loader
  /ado-client    – Azure DevOps REST API wrapper (all ADO calls live here)
  /migrators     – individual migration implementations
  /adapters      – built-in adapter registration (the only fan-out to clients)
  /bulk-updater  – in-place bulk edits of work items (plan/execute/report)
  /cli           – CLI entrypoint (Commander-based)
  /utils         – shared utilities: logging (pino), retry/throttle, concurrency

/test-fixtures   – sample JSON data for integration tests
/docs            – architecture and planning docs
/.github
  /workflows     – CI pipelines (install, build, lint, test)
```

---

## Dependency Graph

```
cli ──────────────────┬──► core
                      ├──► utils
                      ├──► ado-client
                      ├──► migrators
                      └──► bulk-updater

core ─────────────────────► utils

ado-client ───────────┬──► core
                      └──► utils

migrators ────────────┬──► core
                      ├──► utils
                      └──► ado-client

bulk-updater ─────────┬──► core
                      ├──► utils
                      └──► ado-client

adapters ─────────────────► core
                      (plus every system client, once they exist)
```

`core` depends on `utils` for the pino `Logger` type carried by
`AdapterContext`; `utils` depends on nothing in the workspace, so the graph stays
acyclic.

No circular dependencies.  
Business logic is isolated in `core` and `migrators`.  
The `cli` layer contains no business logic — it parses arguments and delegates.

---

## Design Decisions

### pnpm Workspaces

- Provides fast, deterministic installs
- Native workspace protocol for internal packages (`workspace:*`)
- Supports per-package scripts and isolated `node_modules`

### TypeScript – Strict Mode

- `strict: true` enabled globally
- `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes` also enabled
- Target: `ES2022` / `NodeNext` modules for top-level `await` and native ESM

### Zod for Config Validation

- Runtime schema validation of the JSON config file
- Type inference ensures `MigrationConfig` matches the Zod schema automatically
- Avoids manual type guards

### pino for Logging

- Structured JSON logging by default
- Optional pretty-print for local development
- Named child loggers per component

### Retry / Throttle Utility

- Generic exponential back-off with configurable max attempts, base delay, jitter
- Concurrency throttle helper to avoid hitting API rate limits
- `runWithConcurrency` worker pool, shared by the migrators and the bulk updater
- No ADO-specific logic — reusable across any async operation
- **Not yet wired in:** `ado-client` does not use `withRetry`, so 429/5xx
  responses currently fail the request outright

### Commander for CLI

- Well-established, minimal API surface
- Commands: `migrate`, `validate`, `dry-run`, `bulk-update`
- `plugins list` reports the adapters compiled into the build
- `migrate`, `validate`, `bulk-update` and `plugins list` are implemented; `dry-run` is still a
  stub that logs "not implemented" (`packages/cli/src/commands/dry-run.ts`)
- The entrypoint parses with `parseAsync` and converts a rejected action into a
  single-line error plus a non-zero exit code

---

## Intended Migration Flow (Future)

```
1. User runs: ado-migrate migrate --config migration.json
2. CLI loads & validates config (Zod)
3. CLI creates AdoClient for source and target orgs
4. Appropriate migrators are selected based on config
5. Migrators call IAdoClient methods (read from source, write to target)
6. Results are collected and reported
7. On dry-run: no writes, only log what would happen
```

---

## Security Notes

- PATs (Personal Access Tokens) are read from environment variables, **not** from the config file
- No credentials are ever logged or committed
- The `ado-client` package is the only package allowed to make ADO API calls

---

## Adapter Contract Suites

`@clothed-stability/core/testing` is a **separate entry point** from
`@clothed-stability/core`. It exports the per-domain contract suites that every
adapter must pass, plus in-memory fake adapters.

It is separate because the suites import `vitest`. Re-exporting them from the
main barrel would make every production consumer, the CLI included, load vitest
at startup. Import it only from test files:

```ts
import { runWorkItemTargetContract } from '@clothed-stability/core/testing';
```

An adapter is not considered complete until its contract suite passes. The suite
is the definition of the role, which is what keeps adapters for different systems
behaving alike.

---

## Future Work

- Implement real ADO API calls in `ado-client`
- Add work-item, attachment, and wiki migrators in `migrators`
- Add integration tests against a real ADO instance (behind feature flag)
- Add rate-limiting aware request queue to `ado-client`
- Publish packages to GitHub Packages registry
