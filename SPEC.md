# SPEC: Config-driven source/target plugin architecture

| | |
|---|---|
| **Status** | Draft for review |
| **Written against** | `1eede33` on `main` (`clothed-stability`) |
| **Author** | Design spec — implementation not started |
| **Supersedes** | Nothing. This is the first SPEC.md in the repo. |

> **Baseline note.** The prompt driving this spec described the repo at `a40b7fa`.
> `main` has since advanced two commits to `1eede33` (PR #11, an audit-driven
> cleanup pass). Section 4 states what changed and which of the originally listed
> limitations are now resolved. Where the prompt's summary and the repo disagree,
> this spec follows the repo.

---

## 2. Summary

`clothed-stability` today migrates work items from one Azure DevOps organization
to another. Every read and write is hard-wired to the Azure DevOps REST API.

The team is moving off Azure DevOps Services (`dev.azure.com`) onto systems
hosted behind DODIN: Jira, Confluence, and GitLab. This spec describes how to
turn the tool into a **config-driven adapter ("plugin") architecture**, where
configuration selects, per migration domain, which system is the source and
which is the target:

```json
"workItems": { "source": "Azure DevOps Cloud", "target": "Jira" }
```

The design has five parts:

1. **Canonical models** — one neutral intermediate model per domain, so source
   and target adapters never see each other's field vocabulary.
2. **Adapter interfaces** — a source adapter and a target adapter per
   `(system, domain)` pair, each declaring its capabilities.
3. **A built-in registry** — config system names resolve to adapters at load
   time. No dynamic code loading, no runtime downloads.
4. **Config v2** — connection settings defined once per system, referenced by
   domains, validated by Zod with errors that name the domain, the role, and the
   allowed values. v1 configs keep working.
5. **An orchestrator** — one flow (resolve → preflight → extract → map → load →
   record → report) shared by every domain, with real dry-run, a persistent ID
   mapping for idempotency and resume, and a JSON report per run.

Work items to Jira is the first non-ADO pairing. Wiki to Confluence follows.
Repos, pipelines, artifacts, and test plans have **no code today** and carry
materially different levels of risk — pipeline translation and test plans in
particular are called out as partly unsolvable and are scoped down accordingly
(sections 11.4 and 11.6).

---

## 3. Goals and non-goals

### Goals

- Per-domain selection of source and target systems from configuration.
- Adding a new system means adding a workspace package and one registry entry —
  no changes to the orchestrator, the CLI, or other adapters.
- Existing ADO-to-ADO behaviour is preserved, and existing v1 config files keep
  working without edits.
- Every write path has a dry-run that performs no writes and reports what would
  change, distinguishably from what would be skipped.
- Re-running a migration does not duplicate data; an interrupted run can resume.
- Works on a network with an outbound proxy, an internal CA, and no public
  internet at runtime.
- Secrets are referenced, never stored in config, and never logged.

### Non-goals

- **Not** a general-purpose ETL framework. Six named domains, a small set of
  named systems.
- **Not** a plugin marketplace. Adapters are compiled into the tool
  (section 7.4).
- **Not** a bidirectional sync. One-way, one-shot, resumable.
- **Not** a translator for Azure Pipelines YAML. See section 11.4 for what is
  offered instead and why.
- **Not** a replacement for `bulk-update`, which stays ADO-only and in-place
  (section 15.4).
- **Not** in scope: migrating pull requests / merge requests, build history,
  release history, or ADO dashboards and queries.

---

## 4. Current state (verified) and known limitations

All paths below were read at `1eede33`.

### 4.1 Stack

TypeScript 5.9 (`strict`, plus `noUncheckedIndexedAccess`,
`exactOptionalPropertyTypes`, `noPropertyAccessFromIndexSignature`), Node >= 20,
ESM (`NodeNext`), pnpm workspaces over `packages/*`, Vitest 3, Zod 3.25, pino 9,
Commander 13, ESLint 9 flat config with `strictTypeChecked` and bans on `any` and
implicit return types (`tsconfig.base.json`, `package.json`,
`pnpm-workspace.yaml`, `eslint.config.mjs`).

CI (`.github/workflows/ci.yml`) runs install → build → typecheck → lint →
format:check → test, on all branches, with the pnpm version taken from
`packageManager` in `package.json`.

### 4.2 Packages

| Package | Role |
|---|---|
| `@clothed-stability/core` | Zod config schema + loader (`config.ts`, `config-loader.ts`), domain types (`types.ts`) |
| `@clothed-stability/ado-client` | `AdoClient` / `IAdoClient`, PAT auth, API version `7.1`, injectable `fetchFn` (`client.ts`, `types.ts`) |
| `@clothed-stability/migrators` | `IMigrator`, `IExtractor<T>` (`types.ts`), `WorkItemMigrator`, `WorkItemTypeExtractor` |
| `@clothed-stability/bulk-updater` | In-place ADO work item edits: `spec.ts`, `selector.ts`, `planner.ts`, `field-builder.ts`, `executor.ts`, `reporter.ts` |
| `@clothed-stability/cli` | bin `ado-migrate`; commands `migrate`, `validate`, `dry-run`, `bulk-update` |
| `@clothed-stability/utils` | `createLogger` (pino), `withRetry`, `createThrottle`, `runWithConcurrency` |

### 4.3 Current config shape (v1)

Both endpoints are Azure DevOps; auth is a PAT named by environment variable
(`packages/core/src/config.ts`, `migration-config.json.example`,
`test-fixtures/sample-config.json`):

```json
{
  "source": {
    "organizationUrl": "https://dev.azure.com/...",
    "project": "...",
    "auth": { "type": "pat", "tokenEnvVar": "ADO_SOURCE_PAT" }
  },
  "target": { "...": "same shape" },
  "execution": { "dryRun": false, "logLevel": "info", "concurrency": 2 }
}
```

### 4.4 Rules the repo states

From `README.md` and `docs/architecture.md`: all ADO API calls go through
`@clothed-stability/ado-client`; no business logic in `cli`; dependency injection
where practical (depend on `IAdoClient`, not `AdoClient`); secrets only from
environment variables, never in config or logs; never log a whole config object.
This spec keeps all of them.

### 4.5 What changed since the prompt's baseline (`a40b7fa` → `1eede33`)

Relevant to this design:

- `IAdoClient` now declares `validateConnection` (`packages/ado-client/src/types.ts`),
  so the interface is a complete DI seam. **Adapters can depend on it.**
- `runWithConcurrency` was added to `@clothed-stability/utils`
  (`packages/utils/src/concurrency.ts`) and replaces two hand-rolled worker
  pools. **The orchestrator will use it.**
- Config errors are now readable and path-qualified: `parseMigrationConfig` uses
  `safeParse` and renders one line per issue; `loadConfigFromFile` distinguishes
  unreadable file, invalid JSON, and schema violation
  (`packages/core/src/config.ts`, `packages/core/src/config-loader.ts`).
  **Section 9.4 extends this format rather than inventing a new one.**
- The CLI entrypoint uses `parseAsync` with a top-level handler and
  `process.exitCode` (`packages/cli/src/index.ts`). **Section 13 builds on it.**
- `migrate` logs a redacted projection, not the config object
  (`packages/cli/src/commands/migrate.ts`).
- Area/iteration path rewriting is segment-anchored
  (`rewriteProjectPath` in `packages/migrators/src/work-item-migrator.ts`).
- `packages/bulk-updater/src/patch-builder.ts` was deleted as dead code; its tag
  logic lives in `field-builder.ts`.

Originally listed limitations that are **now resolved**: none of the ten
numbered gaps were functional fixes, but the prompt's item 7 is partly
addressed — `AdoClient.request` still has no retry, 429 handling, proxy, or CA
support, which remains open (section 12.6, section 14).

### 4.6 Known limitations this spec must address

Each is verified in the current tree.

| # | Limitation | Evidence |
|---|---|---|
| L1 | `WorkItemMigrator.migrateOne` always calls `target.createWorkItem`; no record of earlier runs, so re-running duplicates every item. No idempotency, no resume. | `packages/migrators/src/work-item-migrator.ts` |
| L2 | Only title, state, description, tags, assignee, area path and iteration path are migrated. Relations/links, comments, attachments, revisions and custom fields are dropped. | `buildFields` in `packages/migrators/src/work-item-migrator.ts` |
| L3 | Dry-run returns status `skipped`, conflating "skipped" with "would migrate". `bulk-update` has the mirror problem, reporting dry-run items as `updated`, which inflates `totalUpdated`. | `work-item-migrator.ts`; `packages/bulk-updater/src/executor.ts` (carries an inline note), `reporter.ts` |
| L4 | `migrate` prints a console summary and writes no report file. `bulk-update` does write one. | `packages/cli/src/commands/migrate.ts` vs `packages/bulk-updater/src/reporter.ts` |
| L5 | `dry-run` is a stub that logs "not implemented". | `packages/cli/src/commands/dry-run.ts` |
| L6 | `validate` checks both endpoints as Azure DevOps unconditionally. | `packages/cli/src/commands/validate.ts` |
| L7 | `AdoClient.request` does not use `withRetry`, does not handle 429 / `Retry-After`, and has no proxy or custom-CA support. `withRetry` and `createThrottle` are exported but unused by production code. | `packages/ado-client/src/client.ts`; `packages/utils/src/retry.ts` |
| L8 | `WorkItem` in core is ADO-shaped — numeric `id`, `areaPath`, `iterationPath` — not a neutral canonical model. `MigrationResult.sourceId`/`targetId` are `number`. | `packages/core/src/types.ts` |
| L9 | Only the work-items domain exists. Wiki, repos, pipelines, artifacts and test plans have no code. | `packages/migrators/src/` |
| L10 | The ID-mapping journal exists only on an unmerged branch, preserved as tag `journal-reference`. | section 12.3 |
| L11 | `bulk-updater`'s planner compares spec keys (ADO reference names such as `System.Description`) against canonical `WorkItem` property names (`description`). `clearFields` entries using reference names are therefore **silently dropped and never applied**, and `setFields` is always written even when unchanged. | `packages/bulk-updater/src/planner.ts` vs `mapFields` in `packages/ado-client/src/client.ts`; documented in `README.md` |
| L12 | `mapFields` reduces `System.AssignedTo` to `displayName`, discarding `uniqueName`. `WorkItemMigrator` writes that display name back as an ADO identity. Display names are not reliable identity keys and are useless for cross-system user mapping. | `packages/ado-client/src/client.ts`, `packages/migrators/src/work-item-migrator.ts` |
| L13 | `WorkItem.description` carries ADO HTML but is typed as a bare `string` with no format marker. | `packages/ado-client/src/client.ts`; fixture in `packages/ado-client/src/__tests__/client.test.ts` |
| L14 | `WorkItemMigrator` issues one WIQL query for the entire project with no paging or chunking. | `SOURCE_WIQL` in `packages/migrators/src/work-item-migrator.ts` |
| L15 | `bulk-update` passes `spec.options.batchSize` (schema max 200) as a concurrency limit, while `execution.concurrency` is capped at 10. Misleading name, inconsistent bounds. | `packages/cli/src/commands/bulk-update.ts`, `packages/bulk-updater/src/spec.ts`, `packages/core/src/config.ts` |
| L16 | `bulk-update` reads only `config.source` but the v1 schema requires a complete, valid `target` block, so users must invent one. | `packages/cli/src/commands/bulk-update.ts` |
| L17 | No `suppressNotifications` and no `bypassRules` on ADO create/update. A bulk migration will email every assignee, and `CreatedBy`/`CreatedDate` cannot be preserved. | `createWorkItem`/`updateWorkItem` in `packages/ado-client/src/client.ts` |

L11, L12 and L13 are the strongest evidence for the canonical model: the tool is
already lossy and already has a field-vocabulary mismatch **within a single
system**, before Jira or Confluence are involved.

L1 is the reason idempotency is phase 4 and not phase 8.

---

## 5. Proposed architecture overview

```mermaid
flowchart TB
  CFG["migration-config.json<br/>v1 or v2"] --> LOADER["config loader<br/>core/config"]
  LOADER -->|"v1 → v2 upconvert"| NORM["normalized ConfigV2"]
  NORM --> REG["adapter registry<br/>core/registry"]
  REG --> RESOLVE["resolved plan:<br/>per domain, source + target adapter"]
  RESOLVE --> CAPS["capability reconciliation"]
  CAPS --> PRE["preflight:<br/>auth, reachability, env vars"]
  PRE --> ORCH["orchestrator"]

  subgraph PER["per domain, per item"]
    direction LR
    EX["source.extract()<br/>AsyncIterable"] --> CANON["canonical model"]
    CANON --> MAP["mapping layer<br/>types, states, fields, users"]
    MAP --> UP["target.upsert()"]
  end

  ORCH --> PER
  UP --> JRN[("ID journal<br/>source→target")]
  JRN --> ORCH
  ORCH --> RPT["run report (JSON)"]
  ORCH --> LOG["pino structured log"]

  subgraph ADAPTERS["built-in adapters (compiled in)"]
    A1["ado-client"]
    A2["jira-client"]
    A3["confluence-client"]
    A4["gitlab-client"]
  end

  REG -.resolves.-> ADAPTERS
```

Layering rules, extending `docs/architecture.md`:

- `core` owns canonical models, the config schema, the registry contract, and the
  journal. It depends on no system client.
- Each system client package (`ado-client`, `jira-client`, …) depends on `core`
  and `utils` only. **Clients never depend on each other.**
- `migrators` becomes the orchestrator plus the mapping layer, and depends on
  `core` and the registry — not on any specific client.
- A new package, `adapters` (or registry entries inside `migrators`; see 7.3),
  is the single place that imports every client. It is the only module with
  fan-out to all systems.
- `cli` keeps no business logic.

---

## 6. Domains, systems, and naming

### 6.1 Domains

```ts
export const DOMAIN_NAMES = [
  'workItems',
  'wiki',
  'repos',
  'pipelines',
  'artifacts',
  'testPlans',
] as const;

export type DomainName = (typeof DOMAIN_NAMES)[number];
```

**Variable groups, secrets, and service connections are not a separate domain.**
They are extracted and reported as part of `pipelines`. Rationale: they have no
independent representation in the target (GitLab CI variables live on the project
or group, not as a standalone object), their lifecycle is meaningless apart from
the pipelines that consume them, and ADO does not return secret *values* at all,
so there is nothing to migrate — only an inventory and a human checklist
(section 11.4). Making them a domain would let config point them at a different
target than the pipelines that reference them, which is never correct.
*Alternative recorded as open question Q11.*

### 6.2 Systems

A **system kind** is an adapter implementation. A **system name** is an instance
of one, as named by the config author.

```ts
export const SYSTEM_KINDS = [
  'azure-devops-cloud',
  'azure-devops-server',
  'jira',
  'confluence',
  'gitlab',
] as const;

export type SystemKind = (typeof SYSTEM_KINDS)[number];
```

**Azure DevOps Server gets its own kind.** It differs from Cloud in base URL
shape (`https://host/tfs/<collection>/` rather than
`https://dev.azure.com/<org>/`), in the maximum supported `api-version`, and in
available auth schemes (Windows auth / Kerberos in addition to PAT). Hiding those
behind a flag on one adapter would push deployment branching into every method.
The kind is **defined now but not implemented** — `azure-devops-server` is not
registered until someone needs it, and configuration naming it fails validation
with the message in section 9.6. *Whether it is needed at all is open question Q1.*

### 6.3 Why system *names* are separate from system *kinds*

The prompt's starting example uses display names as keys:

```json
"systems": { "Azure DevOps Cloud": { ... }, "Jira": { ... } }
```

That reads well and is kept. But a single `"Azure DevOps Cloud"` key cannot
express the existing **ADO organization A → ADO organization B** migration, which
backwards compatibility requires (section 15). Two instances of the same kind must
be nameable.

So: the key is a free-form instance name, and `kind` identifies the adapter. When
the instance name is itself a canonical system label, `kind` may be omitted and is
inferred:

| System name | Inferred kind |
|---|---|
| `Azure DevOps Cloud` | `azure-devops-cloud` |
| `Azure DevOps Server` | `azure-devops-server` |
| `Jira` | `jira` |
| `Confluence` | `confluence` |
| `GitLab` | `gitlab` |

Any other name **requires** an explicit `kind`. This keeps the user's exact
example valid while making the two-ADO case expressible:

```json
"systems": {
  "ADO Source": { "kind": "azure-devops-cloud", "baseUrl": "...", "project": "A" },
  "ADO Target": { "kind": "azure-devops-cloud", "baseUrl": "...", "project": "B" }
}
```

### 6.4 Supported pairings

Target matrix for the planned adapters. `—` means no adapter is registered for
that `(kind, domain, role)` and config naming it is rejected at load time.

| Domain | Source kinds | Target kinds |
|---|---|---|
| `workItems` | `azure-devops-cloud` | `azure-devops-cloud`, `jira` |
| `wiki` | `azure-devops-cloud` | `confluence` |
| `repos` | `azure-devops-cloud` | `gitlab` |
| `pipelines` | `azure-devops-cloud` | `gitlab` (inventory + scaffold only) |
| `artifacts` | `azure-devops-cloud` | `gitlab` |
| `testPlans` | `azure-devops-cloud` | `gitlab` (reduced scope — section 11.6) |

---

## 7. Plugin interfaces, registry, and capabilities

### 7.1 Relationship to the existing interfaces

`packages/migrators/src/types.ts` defines:

```ts
export interface IMigrator {
  readonly name: string;
  run(dryRun: boolean): Promise<MigrationResult[]>;
}

export interface IExtractor<TResource> {
  readonly name: string;
  extract(): Promise<TResource[]>;
}
```

- **`IExtractor<T>` is the ancestor of `SourceAdapter`** and keeps its shape in
  spirit. One change: `extract()` returns an `AsyncIterable`, not a `Promise` of
  an array. Materialising every work item in a 20,000-item project before writing
  anything is what makes L14 unfixable today. `WorkItemTypeExtractor`
  (`packages/migrators/src/extractors/work-item-types.ts`) is small and read-only
  and can keep the array form; it becomes a *metadata probe* used by preflight
  rather than an adapter.
- **`IMigrator` is retired.** Its `run(dryRun)` signature bakes in "one class per
  migration, which knows both ends" — exactly what this design separates. The
  orchestrator replaces it. `WorkItemMigrator` becomes an ADO source adapter plus
  an ADO target adapter plus shared orchestration (section 15.3).

### 7.2 Adapter interfaces

In `@clothed-stability/core`:

```ts
/** Everything an adapter needs to talk to one configured system instance. */
export interface AdapterContext {
  readonly systemName: string;
  readonly connection: SystemConnection; // resolved config, section 10
  readonly logger: Logger;               // named child logger
  readonly fetchFn: typeof fetch;        // injected; proxy/CA already applied
  readonly dryRun: boolean;
}

export type AdapterRole = 'source' | 'target';

export interface AdapterDescriptor {
  readonly kind: SystemKind;
  readonly domain: DomainName;
  readonly role: AdapterRole;
}

export interface PreflightReport {
  readonly ok: boolean;
  /** e.g. "Jira 9.12.4 (Data Center)" — recorded in the run report. */
  readonly detectedVersion?: string;
  readonly problems: readonly string[];
  readonly warnings: readonly string[];
}

export interface SourceAdapter<TCanonical> {
  readonly descriptor: AdapterDescriptor;
  readonly capabilities: DomainCapabilities;
  preflight(ctx: AdapterContext): Promise<PreflightReport>;
  /** Streams canonical entities. Implementations page internally. */
  extract(ctx: AdapterContext, options: ExtractOptions): AsyncIterable<TCanonical>;
  /** Total if cheaply knowable, for progress reporting. */
  estimateCount?(ctx: AdapterContext, options: ExtractOptions): Promise<number | undefined>;
}

export interface ExtractOptions {
  /** Incremental sync: only entities changed at or after this instant. */
  readonly since?: Date;
  /** Restrict to specific source ids; used by resume and by targeted re-runs. */
  readonly ids?: readonly string[];
}

export type UpsertAction = 'created' | 'updated' | 'unchanged' | 'would-create' | 'would-update';

export interface UpsertOutcome {
  readonly action: UpsertAction;
  /** Always a string: Jira keys and GitLab paths are not numeric. */
  readonly targetId: string;
  readonly targetUrl?: string;
  readonly warnings?: readonly string[];
}

export interface TargetAdapter<TCanonical> {
  readonly descriptor: AdapterDescriptor;
  readonly capabilities: DomainCapabilities;
  preflight(ctx: AdapterContext): Promise<PreflightReport>;
  /**
   * Creates or updates one entity. `existingTargetId` comes from the journal;
   * when present the adapter must update rather than create.
   * MUST NOT perform writes when `ctx.dryRun` is true.
   */
  upsert(
    ctx: AdapterContext,
    item: TCanonical,
    existingTargetId: string | undefined,
  ): Promise<UpsertOutcome>;
}
```

Notes that matter for implementers:

- `targetId` is a **string** everywhere. This is the single most important type
  decision in the spec; see L8 and section 12.3.
- Dry-run is enforced in two places: the adapter must honour `ctx.dryRun`, and
  the orchestrator injects a `fetchFn` that rejects non-idempotent HTTP methods
  during a dry run (section 12.2). Belt and braces, because a single adapter bug
  writing to a production Jira is unrecoverable.
- No `connect()`/`disconnect()`. Clients are stateless over `fetch`, as
  `AdoClient` already is.

### 7.3 Capability declarations

```ts
export interface DomainCapabilities {
  readonly attachments: boolean;
  readonly comments: boolean;
  /** Full revision history, not just a rendered summary. */
  readonly history: boolean;
  readonly links: boolean;
  readonly hierarchy: boolean;
  readonly customFields: boolean;
  /** extract() honours ExtractOptions.since. */
  readonly incremental: boolean;
  /** upsert() with an existingTargetId updates in place rather than duplicating. */
  readonly idempotentUpsert: boolean;
  /** preflight() can validate write permission without writing. */
  readonly dryRunPreflight: boolean;
}
```

The orchestrator compares source and target before any work begins. For each
capability the source provides and the target does not, it applies a policy:

| Capability gap | Default | Why |
|---|---|---|
| `idempotentUpsert` missing on target | **fail** | Without it, a re-run duplicates data. This is L1. |
| `attachments`, `comments`, `links`, `hierarchy`, `customFields` | **warn** | Real data loss, but a run may be deliberately lossy. Each is counted in the report. |
| `history` | **warn** | Section 11.1 explains why full history is never faithfully reproducible. |
| `incremental` missing but `--since` was passed | **fail** | The user asked for something the adapter cannot do. |

Overridable per run with `execution.onCapabilityGap: "fail" | "warn"`. Gaps are
always listed in the report regardless of policy.

### 7.4 The registry

```ts
export interface AdapterRegistry {
  getSource<T>(kind: SystemKind, domain: DomainName): SourceAdapter<T> | undefined;
  getTarget<T>(kind: SystemKind, domain: DomainName): TargetAdapter<T> | undefined;
  /** Everything registered — backs `ado-migrate plugins list`. */
  list(): readonly AdapterDescriptor[];
  /** Used to build actionable validation errors (section 9.6). */
  kindsSupporting(domain: DomainName, role: AdapterRole): readonly SystemKind[];
}
```

**Registration is static and built in.** A single module imports every client
package and builds the registry at startup:

```ts
// packages/adapters/src/index.ts
import { adoWorkItemSource, adoWorkItemTarget } from '@clothed-stability/ado-client/adapters';
import { jiraWorkItemTarget } from '@clothed-stability/jira-client/adapters';
// …

export function createRegistry(): AdapterRegistry {
  return buildRegistry([adoWorkItemSource, adoWorkItemTarget, jiraWorkItemTarget /* … */]);
}
```

**Why not dynamic loading.** The environment forbids runtime downloads
(section 14), so there is nothing to fetch a plugin *from*; loading arbitrary
code from disk in a government environment is a supply-chain and accreditation
problem, not a feature; and static registration means the TypeScript compiler
proves every `(kind, domain, role)` is wired, which a dynamic registry cannot.
The cost — recompiling to add a system — is irrelevant here, because adding a
system means writing a client package anyway.

**One workspace package per system** (`packages/jira-client`,
`packages/confluence-client`, `packages/gitlab-client`), each exporting its HTTP
client and its adapters. This matches the existing rule that all ADO calls go
through `ado-client`, generalised: *all calls to system X go through X's client
package.* It also keeps each system's wire types out of `core`.

---

## 8. Canonical models

### 8.1 Shared primitives

In `@clothed-stability/core`. These exist because of L8, L12 and L13.

```ts
/** Identity of an entity in the system it came from. */
export interface CanonicalRef {
  /** Config system name, e.g. "Azure DevOps Cloud". */
  readonly system: string;
  readonly domain: DomainName;
  /** Always a string. Numeric ids are stringified at the adapter boundary. */
  readonly id: string;
  /** Human-navigable URL in the source system, when available. */
  readonly url?: string;
}

/**
 * Rich text with its format declared. Fixes L13: ADO ships HTML, Confluence
 * wants storage format, Jira Cloud wants ADF, Jira DC wants wiki markup.
 * A consumer that cannot handle a format must say so rather than guess.
 */
export type RichTextFormat =
  | 'plain'
  | 'markdown'
  | 'html'
  | 'adf'
  | 'confluence-storage'
  | 'jira-wiki';

export interface RichText {
  readonly format: RichTextFormat;
  readonly value: string;
}

/**
 * A person, carrying every identifier the source could supply. Fixes L12:
 * `displayName` alone is not a usable key in any target system.
 */
export interface CanonicalUser {
  readonly displayName: string;
  /** ADO uniqueName, Jira accountId/name, GitLab username. */
  readonly uniqueName?: string;
  readonly email?: string;
  /** Opaque source-system identifier (ADO descriptor, Jira accountId). */
  readonly sourceId?: string;
}

export interface CanonicalAttachment {
  readonly name: string;
  readonly sizeBytes?: number;
  readonly contentType?: string;
  /** Source URL; content is streamed at load time, never buffered wholesale. */
  readonly sourceUrl: string;
}

export interface CanonicalComment {
  readonly sourceId: string;
  readonly author: CanonicalUser;
  readonly createdAt: Date;
  readonly modifiedAt?: Date;
  readonly body: RichText;
}

export type CanonicalLinkKind =
  | 'parent' | 'child' | 'related' | 'duplicate' | 'blocks' | 'blocked-by'
  | 'attachment' | 'commit' | 'pull-request' | 'external';

export interface CanonicalLink {
  readonly kind: CanonicalLinkKind;
  /** Target of the link, in the SOURCE system's id space. */
  readonly target: CanonicalRef;
  readonly comment?: string;
}

export interface CanonicalRevision {
  readonly revision: number;
  readonly changedBy: CanonicalUser;
  readonly changedAt: Date;
  /** Field reference name → { from, to }, as reported by the source. */
  readonly changes: Readonly<Record<string, { from: unknown; to: unknown }>>;
}

/** Every canonical entity carries its origin and its unmapped remainder. */
export interface CanonicalEntity {
  readonly ref: CanonicalRef;
  /**
   * Source fields with no canonical home, keyed by the source's own field
   * reference name. Target adapters may map these via config (section 9.3);
   * anything left is reported as dropped, never silently discarded.
   */
  readonly extensions?: Readonly<Record<string, unknown>>;
}
```

### 8.2 Per-domain models

```ts
export interface CanonicalWorkItem extends CanonicalEntity {
  readonly title: string;
  /** Source type name, e.g. "Bug", "User Story". Mapped by config. */
  readonly type: string;
  /** Source state name, e.g. "Active". Mapped by config. */
  readonly state: string;
  readonly description?: RichText;
  readonly assignedTo?: CanonicalUser;
  readonly createdBy?: CanonicalUser;
  readonly createdAt?: Date;
  readonly changedAt?: Date;
  readonly closedAt?: Date;
  readonly tags: readonly string[];
  /** ADO area path / Jira component. Hierarchical, root-first. */
  readonly areaPath?: readonly string[];
  /** ADO iteration path / Jira sprint. Hierarchical, root-first. */
  readonly iterationPath?: readonly string[];
  readonly parent?: CanonicalRef;
  readonly links: readonly CanonicalLink[];
  readonly comments: readonly CanonicalComment[];
  readonly attachments: readonly CanonicalAttachment[];
  readonly revisions: readonly CanonicalRevision[];
  readonly priority?: number;
}

export interface CanonicalWikiPage extends CanonicalEntity {
  readonly title: string;
  /** Path segments from the wiki root, excluding the page itself. */
  readonly path: readonly string[];
  readonly body: RichText;
  readonly parent?: CanonicalRef;
  /** Sibling order where the source defines one (ADO `.order` files). */
  readonly order?: number;
  readonly attachments: readonly CanonicalAttachment[];
  /** Outbound links, so they can be rewritten once targets are known. */
  readonly links: readonly CanonicalLink[];
  readonly lastModifiedBy?: CanonicalUser;
  readonly lastModifiedAt?: Date;
}

export interface CanonicalRepository extends CanonicalEntity {
  readonly name: string;
  readonly defaultBranch?: string;
  readonly cloneUrl: string;
  readonly sizeBytes?: number;
  readonly isDisabled?: boolean;
  /** Inventory only — see section 11.3. */
  readonly branchPolicies: readonly BranchPolicySummary[];
}

export interface BranchPolicySummary {
  readonly branch: string;
  /** ADO policy type display name. Not mechanically translatable. */
  readonly policyType: string;
  readonly isBlocking: boolean;
  readonly settings: Readonly<Record<string, unknown>>;
}

export interface CanonicalPipeline extends CanonicalEntity {
  readonly name: string;
  readonly folder?: string;
  /** 'yaml' pipelines have a definition file; 'classic' ones do not. */
  readonly kind: 'yaml' | 'classic';
  readonly yamlPath?: string;
  readonly yaml?: string;
  readonly repository?: CanonicalRef;
  readonly variableGroups: readonly VariableGroupSummary[];
  readonly serviceConnections: readonly ServiceConnectionSummary[];
}

export interface VariableGroupSummary {
  readonly name: string;
  /** Non-secret variables only. */
  readonly variables: Readonly<Record<string, string>>;
  /** Names of secret variables. ADO never returns their values. */
  readonly secretNames: readonly string[];
}

export interface ServiceConnectionSummary {
  readonly name: string;
  readonly type: string;
  /** Never includes credentials. */
  readonly url?: string;
}

export interface CanonicalArtifact extends CanonicalEntity {
  readonly feedName: string;
  readonly packageName: string;
  readonly protocol: 'npm' | 'nuget' | 'maven' | 'pypi' | 'container' | 'universal';
  readonly versions: readonly ArtifactVersion[];
}

export interface ArtifactVersion {
  readonly version: string;
  readonly publishedAt?: Date;
  readonly isDeleted?: boolean;
  readonly downloadUrl?: string;
}

export interface CanonicalTestPlan extends CanonicalEntity {
  readonly name: string;
  readonly areaPath?: readonly string[];
  readonly iteration?: readonly string[];
  readonly suites: readonly CanonicalTestSuite[];
}

export interface CanonicalTestSuite {
  readonly sourceId: string;
  readonly name: string;
  readonly parentSuiteId?: string;
  readonly testCases: readonly CanonicalTestCase[];
}

export interface CanonicalTestCase {
  readonly sourceId: string;
  readonly title: string;
  readonly steps: readonly { readonly action: RichText; readonly expected?: RichText }[];
  readonly priority?: number;
  readonly automationStatus?: string;
  /** Work items this case validates. */
  readonly requirements: readonly CanonicalRef[];
}
```

### 8.3 What happens to the existing `WorkItem`

`WorkItem` in `packages/core/src/types.ts` is the ADO wire shape with camelCase
names. It is consumed by `AdoClient` (`mapFields`), `WorkItemMigrator`, and
heavily by `bulk-updater` (`planner.ts`, `selector.ts`, `field-builder.ts`,
`types.ts`).

**Decision: move it, do not delete it.**

- `WorkItem` moves to `@clothed-stability/ado-client` and is renamed
  `AdoWorkItem`. It stays exactly what it is — the client's own DTO — and
  `bulk-updater`, which is ADO-only and in-place by design (section 15.4),
  keeps using it unchanged. This is the smallest change that stops `core` from
  exporting an ADO-shaped type as if it were neutral.
- `core` exports `CanonicalWorkItem`. The ADO source adapter maps
  `AdoWorkItem` → `CanonicalWorkItem`; the ADO target adapter maps back.
- `core` re-exports `WorkItem` as a deprecated alias of `AdoWorkItem` for one
  phase, so the move is not a flag-day. The alias is deleted at the end of
  phase 3.
- `Project` and `WorkItemType` move with it. `MigrationStatus` and
  `MigrationResult` are replaced by the run-status vocabulary in section 12.2.

Note that moving `WorkItem` into `ado-client` creates no cycle: `ado-client`
already depends on `core`, and `core` would no longer need to know about it.

---

## 9. Configuration schema

### 9.1 Full v2 example

The pairing style is exactly as requested — each domain names a source system and
a target system. Hostnames are placeholders.

```json
{
  "version": 2,
  "systems": {
    "Azure DevOps Cloud": {
      "baseUrl": "https://dev.azure.com/gps-aie-devops",
      "project": "AIE",
      "auth": { "type": "pat", "tokenEnvVar": "ADO_SOURCE_PAT" }
    },
    "Jira": {
      "baseUrl": "https://jira.example.army.mil",
      "deployment": "datacenter",
      "projectKey": "AIE",
      "auth": { "type": "bearer", "tokenEnvVar": "JIRA_TOKEN" }
    },
    "Confluence": {
      "baseUrl": "https://confluence.example.army.mil",
      "deployment": "datacenter",
      "spaceKey": "AIE",
      "auth": { "type": "bearer", "tokenEnvVar": "CONFLUENCE_TOKEN" }
    },
    "GitLab": {
      "baseUrl": "https://gitlab.example.army.mil",
      "group": "aie",
      "auth": { "type": "private-token", "tokenEnvVar": "GITLAB_TOKEN" }
    }
  },
  "domains": {
    "workItems": { "source": "Azure DevOps Cloud", "target": "Jira" },
    "wiki":      { "source": "Azure DevOps Cloud", "target": "Confluence" },
    "repos":     { "source": "Azure DevOps Cloud", "target": "GitLab" },
    "pipelines": { "source": "Azure DevOps Cloud", "target": "GitLab" },
    "artifacts": { "source": "Azure DevOps Cloud", "target": "GitLab" },
    "testPlans": { "source": "Azure DevOps Cloud", "target": "GitLab" }
  },
  "execution": {
    "dryRun": true,
    "logLevel": "info",
    "concurrency": 2,
    "continueOnError": true,
    "onCapabilityGap": "warn",
    "journalPath": "./output/migration-journal.jsonl",
    "reportPath": "./output/migration-report.json"
  }
}
```

### 9.2 Changes from the starting point, and why

| Change | Reason |
|---|---|
| `kind` is allowed on each system, inferred from the name when the name is canonical | Expresses ADO-org-A → ADO-org-B, which v1 supports and v2 must not lose (section 6.3) |
| `deployment: "cloud" \| "datacenter"` on Jira/Confluence | The APIs genuinely differ (REST v2 + Bearer PAT vs v3 + Basic + ADF). Declared, not sniffed — see section 14.1 |
| `auth.type` extended beyond `pat` | Jira/Confluence DC want `Bearer`, GitLab wants `PRIVATE-TOKEN`, Jira Cloud wants Basic (section 10) |
| `auth.tokenFile` as an alternative to `tokenEnvVar` | Mounted-secret workflows are common in locked-down environments |
| A domain may be **omitted** | Running only `workItems` should not require configuring GitLab |
| Per-domain `mapping` block | Type/state/field/user mapping has to live somewhere (section 9.3) |
| `execution.journalPath`, `reportPath`, `continueOnError`, `onCapabilityGap` | L1, L3, L4 |

### 9.3 Per-domain mapping options

Mapping lives **under the domain**, not under the system, because the same Jira
instance may be the target of two different migrations with different type maps.
Large maps may be referenced from a separate file so the main config stays
readable.

```json
"domains": {
  "workItems": {
    "source": "Azure DevOps Cloud",
    "target": "Jira",
    "mapping": {
      "types": {
        "Bug": "Bug",
        "User Story": "Story",
        "Task": "Task",
        "Epic": "Epic",
        "Feature": "Epic"
      },
      "states": {
        "New": "To Do",
        "Active": "In Progress",
        "Resolved": "In Review",
        "Closed": "Done",
        "Removed": "Done"
      },
      "fields": {
        "Microsoft.VSTS.Common.Priority": "priority",
        "Custom.ContractLineItem": "customfield_10042"
      },
      "areaPathStrategy": "component",
      "iterationPathStrategy": "label",
      "users": { "$ref": "./user-map.json" },
      "unmappedUser": "leave-unassigned",
      "onUnmappedType": "fail",
      "onUnmappedState": "fail"
    }
  }
}
```

- `areaPathStrategy` / `iterationPathStrategy`: `"component" | "label" | "sprint" | "ignore"`.
- `users`: source identity (`uniqueName`, falling back to `email`) → target
  identity. Inline object or `$ref` to a JSON file.
- `unmappedUser`: `"leave-unassigned" | "fail" | "assign-to:<id>"`.
- `onUnmappedType` / `onUnmappedState` default to `"fail"`. Silently inventing a
  Jira issue type is worse than stopping: a wrong type cannot be fixed in bulk
  afterwards. *Deliberately stricter than the rest of the schema.*

### 9.4 Zod sketch

Consistent with the existing style in `packages/core/src/config.ts` — `z.object`,
`.default({})` on optional blocks, inferred types, no `any`.

```ts
const SystemKindSchema = z.enum(SYSTEM_KINDS);
const DomainNameSchema = z.enum(DOMAIN_NAMES);

const AuthSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('pat'),           tokenEnvVar: z.string().min(1).optional(), tokenFile: z.string().min(1).optional() }),
  z.object({ type: z.literal('bearer'),        tokenEnvVar: z.string().min(1).optional(), tokenFile: z.string().min(1).optional() }),
  z.object({ type: z.literal('private-token'), tokenEnvVar: z.string().min(1).optional(), tokenFile: z.string().min(1).optional() }),
  z.object({
    type: z.literal('basic'),
    username: z.string().min(1),
    tokenEnvVar: z.string().min(1).optional(),
    tokenFile: z.string().min(1).optional(),
  }),
]).refine(
  (a) => (a.tokenEnvVar !== undefined) !== (a.tokenFile !== undefined),
  { message: 'exactly one of tokenEnvVar or tokenFile must be set' },
);

const SystemSchema = z.object({
  kind: SystemKindSchema.optional(), // inferred from the key when canonical
  baseUrl: z.string().url(),
  deployment: z.enum(['cloud', 'datacenter']).optional(),
  project: z.string().min(1).optional(),    // ADO
  projectKey: z.string().min(1).optional(), // Jira
  spaceKey: z.string().min(1).optional(),   // Confluence
  group: z.string().min(1).optional(),      // GitLab
  apiVersion: z.string().min(1).optional(),
  auth: AuthSchema,
});

const DomainSchema = z.object({
  source: z.string().min(1),
  target: z.string().min(1),
  mapping: z.record(z.unknown()).default({}), // refined per domain, section 9.5
});

const ExecutionSchema = z.object({
  dryRun: z.boolean().default(false),
  logLevel: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('info'),
  concurrency: z.number().int().min(1).max(10).default(1),
  continueOnError: z.boolean().default(true),
  onCapabilityGap: z.enum(['fail', 'warn']).default('warn'),
  journalPath: z.string().min(1).default('./output/migration-journal.jsonl'),
  reportPath: z.string().min(1).default('./output/migration-report.json'),
}).default({});

export const ConfigV2Schema = z.object({
  version: z.literal(2),
  systems: z.record(z.string().min(1), SystemSchema).refine((s) => Object.keys(s).length > 0, {
    message: 'at least one system must be defined',
  }),
  domains: z.record(DomainNameSchema, DomainSchema).refine((d) => Object.keys(d).length > 0, {
    message: 'at least one domain must be configured',
  }),
  execution: ExecutionSchema,
});
```

`concurrency` keeps the existing 1–10 bound from `packages/core/src/config.ts`.
L15 — `bulk-update` using a 200-max `batchSize` as a concurrency limit — is fixed
separately by renaming that field in the bulk-update spec, not here.

### 9.5 Two-stage validation

Zod cannot express "`projectKey` is required when `kind` is `jira`" across a
record of heterogeneous systems without an unreadable schema. So validation is
two stages, and both run at load time, before any network call:

1. **Schema** (Zod) — shape, URL format, enums, auth exclusivity.
2. **Semantic** (registry-aware) — kind inference, required per-kind connection
   fields, system name resolution, domain/role support. Errors use the same
   one-line-per-issue format `parseMigrationConfig` already produces.

### 9.6 Validation rules and their errors

Every message names the config path, what was wrong, and the allowed values.

| Condition | Error |
|---|---|
| Domain references an undefined system | `config.domains.wiki.target: unknown system "Confluense". Defined systems: "Azure DevOps Cloud", "Confluence", "GitLab", "Jira".` |
| System name is not canonical and has no `kind` | `config.systems."ADO Target": "kind" is required because "ADO Target" is not a known system name. Known names: "Azure DevOps Cloud", "Azure DevOps Server", "Confluence", "GitLab", "Jira". Valid kinds: "azure-devops-cloud", "azure-devops-server", "confluence", "gitlab", "jira".` |
| Kind has no adapter for the domain in that role | `config.domains.repos.target: system "Jira" (kind "jira") has no target adapter for domain "repos". Systems configured with a kind that supports "repos" as target: "GitLab".` |
| Kind has an adapter for the domain but not that role | `config.domains.wiki.source: system "Confluence" (kind "confluence") has no source adapter for domain "wiki". It supports domain "wiki" as: target.` |
| Kind is declared but not registered | `config.systems."Azure DevOps Server": kind "azure-devops-server" is defined but not implemented in this build. Run "ado-migrate plugins list" to see available adapters.` |
| Required per-kind connection field missing | `config.systems."Jira": "projectKey" is required for kind "jira".` |
| Source and target are the same system for a domain | `config.domains.workItems: source and target are both "Azure DevOps Cloud". A domain must move data between two different system instances; define a second system entry if both ends are the same kind.` |
| `version` is not 1 or 2 | `config.version: unsupported config version 3. This build supports versions 1 and 2.` |
| Both `tokenEnvVar` and `tokenFile` set | `config.systems."Jira".auth: exactly one of tokenEnvVar or tokenFile must be set.` |
| Env var not set (**preflight**, not load) | `preflight: systems."Jira".auth.tokenEnvVar "JIRA_TOKEN" is not set in the environment.` |
| Token file unreadable (**preflight**) | `preflight: systems."GitLab".auth.tokenFile "/run/secrets/gitlab" cannot be read.` |
| Mapping omits a source type, `onUnmappedType: "fail"` | `config.domains.workItems.mapping.types: no mapping for source work item type "Feedback Request" (seen on source item 4821). Add a mapping or set onUnmappedType to "warn".` |

The last one is detected at extract time, not load time, because the set of types
in use is not knowable from config alone. It is reported with the same format for
consistency.

---

## 10. Credentials and secrets handling

Rules, extending what `docs/architecture.md` and `README.md` already state.

1. **Config holds references only.** `tokenEnvVar` (an environment variable name)
   or `tokenFile` (a path to a mounted secret). Never a literal secret. There is
   no schema field that accepts one, so a user cannot paste a token in by
   accident and have it work.
2. **Resolution happens at preflight, not load.** `resolveAuth` in
   `packages/core/src/config.ts` already does this for `pat`; it generalises over
   the auth union. Missing credentials fail before any domain starts, so a run
   never dies half-way because the fourth system's token was absent.
3. **Auth schemes**, each a reference:

   | `auth.type` | Header | Used by |
   |---|---|---|
   | `pat` | `Authorization: Basic base64(":" + token)` | Azure DevOps — matches `AdoClient` today |
   | `bearer` | `Authorization: Bearer <token>` | Jira / Confluence **Data Center** PATs |
   | `basic` | `Authorization: Basic base64(username + ":" + token)` | Jira / Confluence **Cloud** (email + API token) |
   | `private-token` | `PRIVATE-TOKEN: <token>` | GitLab |

4. **Redaction is structural.** Every logger is created through `createLogger`
   (`packages/utils/src/logger.ts`), which gains a pino `redact` configuration
   covering `*.auth`, `*.token`, `*.password`, `authorization`, `Authorization`,
   `private-token` and `PRIVATE-TOKEN`. Redaction is a safety net, not the
   control: the control is that adapters log explicit projections, as
   `packages/cli/src/commands/migrate.ts` now does.
5. **Tokens never enter the canonical models, the journal, or the report.** The
   report records *which* env var name was used, never its value.
6. **Error bodies are truncated.** `AdoClient.request` currently interpolates the
   full response body into its error message
   (`packages/ado-client/src/client.ts`). The shared HTTP layer caps it (2 KiB)
   and runs it through the same redaction, because an auth-failure body can echo
   request headers.

---

## 11. Domain-by-domain design

Scope note: everything in this section beyond work items is **proposed** — only
`workItems` has code today (L9). Each subsection states what the source extracts,
what the target writes, and the mapping problems that have no clean answer.

### 11.1 Work items — ADO Boards → Jira

**Source extracts.** Work items via WIQL, then batched detail fetches. The
existing client already has `queryWorkItems`, `getWorkItemsByIds` (batches of
200), `listWorkItemTypes`, `createWorkItem` and `updateWorkItem`
(`packages/ado-client/src/client.ts`). New client methods are needed for
comments, attachments, relations and revisions. **L14 is fixed here**: the
source adapter chunks by work-item id range and yields as it goes, instead of one
project-wide WIQL (`SOURCE_WIQL` in `work-item-migrator.ts`).

**Target writes.** Jira issues via the create/update endpoints, then comments,
attachments, and issue links in follow-up passes.

**Mapping problems:**

- **Types and states** are config-driven (section 9.3) with `fail` defaults.
  Jira workflow transitions are the catch: an issue is created in its workflow's
  initial status and must be *transitioned* to the mapped status, which may be
  unreachable in one hop. The adapter resolves a transition path per target
  status at preflight and reports statuses it cannot reach, rather than
  discovering it item by item.
- **Area / iteration paths.** `CanonicalWorkItem` carries them as segment arrays
  precisely because `string.replace` on a delimited path was already a bug
  (`rewriteProjectPath`, L-fix in section 4.5). Strategy is per-domain config:
  components, labels, or sprints. Sprints are the hardest — Jira sprints belong
  to a board and have start/end dates ADO iterations may not supply.
- **Links.** Two passes. Pass 1 creates every issue and records the mapping; pass
  2 resolves `CanonicalLink.target` through the journal and creates Jira links.
  Links to items outside the migration scope become remote links or a comment,
  and are counted as degraded in the report.
- **Hierarchy.** ADO parent/child is arbitrary-depth; Jira's is Epic → Story →
  Sub-task. Depth beyond that cannot be represented. The adapter maps what fits
  and records the rest as `related` links plus a report entry. **This is real,
  unavoidable loss and must be stated to users, not smoothed over.**
- **Comments** carry their original author and timestamp in the canonical model,
  but Jira will attribute them to the migrating account unless impersonation is
  available. Mitigation: prefix each comment with an attribution line. Ugly, and
  the only honest option.
- **Attachments** stream source → target without buffering whole files.
  Jira enforces a per-file size cap that may be lower than ADO's; oversized
  attachments are skipped with a report entry, never silently dropped.
- **History.** `CanonicalRevision` captures it, but **no target can reproduce
  it** — Jira's changelog is append-only and system-generated. Options:
  (a) discard, (b) render a single "Migrated from ADO — revision history"
  comment, (c) attach the revisions as a JSON file. **Recommended: (c) plus a
  one-line (b).** The `history` capability is `false` on the Jira target, so
  the gap is warned about by default (section 7.3).
- **Users.** `CanonicalUser` keeps every identifier the source gave
  (fixes L12). Jira DC and Jira Cloud identify users differently (`name` vs
  `accountId`), so the map is keyed on the source side and its values are
  interpreted per `deployment`. *Open question Q6.*
- **Custom fields.** `extensions` carries them; `mapping.fields` routes them to
  Jira `customfield_NNNNN` ids. Unmapped ones are reported as dropped.

### 11.2 Wiki — ADO Wiki → Confluence

**Source extracts.** An ADO wiki is a git repository of Markdown files; the page
tree is the file tree, sibling order comes from `.order` files, and attachments
live under `.attachments/`. Two viable approaches: the Wiki REST API, or cloning
the backing repo. **Recommended: clone the repo** — it gets the whole tree,
ordering and attachments in one operation, without paging, and it is the only way
to get page history if that is ever wanted. *Open question Q7.*

**Target writes.** Confluence pages under a configured space, parents before
children so each child has a parent id.

**Mapping problems:**

- **Markdown → Confluence storage format** is the central problem. Confluence DC
  stores XHTML-ish storage format. A deterministic Markdown → storage conversion
  handles headings, lists, tables, code blocks and links; it will not faithfully
  handle ADO-specific extensions (`:::mermaid`, `[[_TOC_]]`, work-item mentions).
  **Recommendation: convert what is mechanical, and attach the original `.md` to
  every page.** Reviewers can then always recover the source. Unconverted
  constructs are listed per page in the report.
- **Links between pages** must be rewritten to Confluence page ids, which do not
  exist until the page is created. Same two-pass approach as work-item links,
  through the journal.
- **Links to work items** (`/_workitems/edit/1234`) can only be rewritten if the
  `workItems` domain ran and recorded mappings. If it did not, they are rewritten
  to absolute ADO URLs and flagged — those URLs may be unreachable from the Army
  network (Assumption A3).
- **Page titles must be unique per Confluence space**, but ADO wiki paths make
  only the full path unique. Collisions are resolved by prefixing the parent path
  segment, and every rename is recorded in the report.

### 11.3 Repos — ADO Repos → GitLab

**Source extracts.** Repository inventory via the ADO Git API; the content itself
via `git clone --mirror`.

**Target writes.** `git push --mirror` to a GitLab project created under the
configured group — all branches, all tags, all notes.

**Mapping problems:**

- **Git data is the easy part** and the only part that transfers losslessly.
- **Branch policies do not map.** ADO has policy *types* (minimum reviewers, work
  item linking, build validation, status checks, merge strategy). GitLab splits
  this across protected branches, approval rules (tier-dependent), and CI
  configuration. There is no mechanical translation. **Decision: inventory only.**
  `BranchPolicySummary` is extracted and written to the report as a checklist;
  the adapter sets protected-branch state where there is an exact equivalent
  (push/merge access) and nothing else.
- **Pull requests do not transfer.** Out of scope (section 3). ADO PRs carry
  review threads anchored to diff positions; recreating them as GitLab MRs
  against already-pushed history is not reliably possible. Repos keep their git
  history; PR discussion stays in ADO. *Flagged as open question Q8 because it
  may matter for audit retention.*
- **LFS objects** need `git lfs fetch --all` before mirroring, or the push
  silently omits them. Preflight detects `.gitattributes` with LFS filters and
  fails if the `git-lfs` binary is absent.
- **Repository size** can exceed GitLab push limits. Preflight reports sizes; the
  adapter does not attempt to split history.

### 11.4 Pipelines — ADO Pipelines → GitLab CI

**Decision: inventory and scaffold. The tool does not translate pipeline YAML.**

Justification: Azure Pipelines YAML is a task-based DSL whose semantics live in
hundreds of versioned marketplace and built-in tasks, with expression syntax,
templates, matrix strategies, and service-connection-bound steps. GitLab CI has a
different execution model. A mechanical translation would produce YAML that looks
plausible and is wrong — the worst outcome, because it will be trusted. Emitting
nothing is better; emitting an inventory plus a commented skeleton is better
still.

**Source extracts.** Pipeline definitions (name, folder, YAML path, YAML
contents), referenced repositories, referenced variable groups, referenced
service connections.

**Target writes.** Per pipeline, a `.gitlab-ci.yml` **scaffold** committed to a
dedicated branch (never the default branch) containing: the original ADO YAML as
a comment block, a `stages:` list derived from the ADO stage/job names, one
placeholder job per ADO job with its `script:` left as a TODO, and a header
stating that it is machine-generated and unverified.

**Variable groups and secrets.** `VariableGroupSummary` carries non-secret
variables, which the adapter can create as GitLab CI/CD variables. **Secret
values cannot be read back from ADO** — the API returns secrets as `null`. So the
tool emits a checklist of secret *names* per group, to be re-entered by hand.
This is stated prominently in the report, because a pipeline that runs with
missing secrets fails confusingly.

**Service connections.** Inventory only — name, type, and non-credential URL.
They map to GitLab integrations, runners, or deploy tokens depending on type,
all requiring human decisions.

### 11.5 Artifacts — ADO Artifacts → GitLab registries

**Source extracts.** Feeds, packages, versions, per `CanonicalArtifact`.

**Target writes.** GitLab's per-protocol registries: npm, NuGet, Maven, PyPI,
container registry; `universal` has no GitLab equivalent and falls back to the
**generic package registry**.

**Mapping problems:**

- **Protocol coverage is uneven.** npm/NuGet/Maven/PyPI map onto GitLab
  registries directly. Containers go to the container registry (a registry-to-
  registry copy, not an API call — effectively `skopeo`/`crane` territory).
  Universal Packages become generic packages and lose their ADO-specific
  semantics.
- **Full history is usually the wrong goal.** Republishing every version of every
  package is enormous and rarely needed. **Recommended default: the latest N
  versions per package (`N = 5`, configurable), plus any version referenced by a
  migrated pipeline.** Full history is opt-in. *Open question Q9.*
- **Retention policies do not transfer.** ADO retention is per feed; GitLab's is
  per project and per registry type. Inventory only.
- **Upstream sources / virtual feeds** have no GitLab equivalent and are reported,
  not migrated.
- **Provenance is lost.** Republished packages get a new publish timestamp and the
  migrating account as publisher. Unavoidable.

### 11.6 Test plans — ADO Test Plans → GitLab

**This is the weakest-supported domain and the spec says so plainly.**

GitLab has no Test Plans equivalent. It has CI test *reports* (JUnit XML
artifacts, i.e. results of automated runs) and, in some tiers, limited test-case
management. Neither models ADO's plan → suite → case → step structure with
manual execution and requirement traceability.

Options considered:

| Option | What it gives | What it costs |
|---|---|---|
| **(a) Structured export only** — write plans/suites/cases to JSON and Markdown in the report directory | Nothing is lost; auditable; no false impression of a migration | Nothing lands *in* GitLab; traceability links become text |
| **(b) Cases as GitLab issues** with a `test-case` label, suites as epics or label hierarchies | Lives in GitLab; links to migrated requirement issues work | Abuses issues; pollutes issue metrics; no execution model; hard to undo |
| **(c) Results as CI test reports** | Native GitLab feature | Only covers *automated results*, not plans or manual cases — addresses a different problem |
| **(d) Out of scope** | Honest, zero effort | Leaves a migration domain unhandled |

**Recommendation: (a) as the default, (b) available behind explicit config.**
Rationale: (a) can never be wrong, and it is a prerequisite for (b) anyway. (b)
is a decision about how the team wants to work in GitLab, not a technical
mapping, so it should not be the default. The `testPlans` target adapter declares
`idempotentUpsert: true` for (a) trivially, and for (b) via the journal.

**This remains open question Q10, and it is the one most likely to change the
scope of phase 7.**

---

## 12. Orchestration

### 12.1 Flow

For each configured domain, in a fixed order (`repos`, `workItems`, `wiki`,
`artifacts`, `pipelines`, `testPlans` — repos first because pipelines reference
them, work items before wiki because wiki links reference work items):

1. Resolve source and target adapters from the registry.
2. Reconcile capabilities; apply `onCapabilityGap`.
3. Preflight both ends: credentials present, endpoint reachable, permissions
   sufficient, versions recorded.
4. Load the journal.
5. Stream `source.extract()`; for each entity:
   a. apply the mapping layer (types, states, fields, users);
   b. look up any existing target id in the journal;
   c. call `target.upsert()`;
   d. record the mapping;
   e. append the per-item result.
6. Run any second pass the domain needs (links, page-link rewriting).
7. Write the run report.

Concurrency uses `runWithConcurrency` from `@clothed-stability/utils`
(`packages/utils/src/concurrency.ts`), bounded by `execution.concurrency`.

### 12.2 Dry-run

**L3 and L5 are fixed here.** A dry run performs no writes and reports what
*would* happen, distinguishably from what would be skipped.

Single run-status vocabulary, replacing `MigrationStatus` in
`packages/core/src/types.ts`, the `UpdateResultStatus` in
`packages/bulk-updater/src/types.ts`, and the `MappingStatus` on the
`journal-reference` tag — **three overlapping enums today, collapsing to one**:

```ts
export type RunItemStatus =
  | 'created'       // written to the target
  | 'updated'       // existing target entity modified
  | 'unchanged'     // target already matched; no write issued
  | 'would-create'  // dry-run: would have been created
  | 'would-update'  // dry-run: would have been modified
  | 'skipped'       // deliberately not migrated (filter, capability gap, policy)
  | 'failed';
```

`skipped` now means only "deliberately not migrated" and always carries a
`skipReason`. A dry run never emits `created`/`updated`, and a live run never
emits `would-*`.

Enforcement is layered, because one adapter bug writing to production Jira is
unrecoverable:

1. `ctx.dryRun` is passed to every adapter, which must honour it.
2. The orchestrator injects a `fetchFn` that **throws on any non-GET/HEAD request**
   during a dry run. Adapters receive `fetchFn` through `AdapterContext` and
   `AdoClient` already accepts one (`packages/ado-client/src/types.ts`), so this
   needs no adapter cooperation.
3. The contract test suite (section 16.1) asserts that a dry-run `upsert` issues
   no mutating request.

`ado-migrate dry-run` stops being a stub: it becomes a documented alias for
`migrate --dry-run`, so there is exactly one code path (section 13).

### 12.3 ID mapping, idempotency, and resume

**L1 is fixed here.** A persistent journal maps source entities to target
entities, keyed as the design requires:

```ts
export interface MappingKey {
  readonly sourceSystem: string; // config system name
  readonly domain: DomainName;
  readonly sourceId: string;
}

export interface MappingRecord extends MappingKey {
  readonly targetSystem: string;
  readonly targetId: string;
  readonly targetUrl?: string;
  readonly recordedAt: string; // ISO 8601
  readonly status: RunItemStatus;
  /** Hash of the canonical entity, so an unchanged item can be skipped. */
  readonly contentHash?: string;
}
```

**Reusing the `journal-reference` work.** The unmerged branch
`copilot/implement-id-mapping-system` is preserved as the annotated tag
**`journal-reference`** (commit `b7977fb`). It was deliberately not merged. What
it gets right and should be ported close to verbatim:

- atomic write (temp file → `rename`, with `mkdir -p`);
- a Zod-validated envelope carrying an explicit `version`;
- missing file → empty journal with no error; corrupt file → descriptive error
  naming the path;
- idempotent add, and rejection of a conflicting mapping for the same source;
- its 23-test suite, whose structure survives the changes below.

What must change, and why it was not merged:

1. **IDs must be strings.** It uses `sourceId: z.number().int().positive()` in
   both the TypeScript types and the persisted schema. Jira keys (`AIE-123`),
   Confluence page ids, and GitLab paths are not numeric.
2. **The key must be composite.** It is a flat `Map<number, MigrationMapping>`
   keyed on `sourceId` alone, so work item 42 and wiki page 42 collide, and two
   ADO organizations share one id space. `type` is a payload field, not part of
   the key.
3. **Persistence must be incremental.** `save()` writes the whole map at the end
   and is **never called by production code** on that branch. Atomic rewrite
   protects against a *corrupt* file, not *lost progress*: dying at item 12,000 of
   20,000 leaves nothing on disk, and resume is half the point.

Therefore: **append-only JSONL** (one `MappingRecord` per line, flushed per
batch) for durability, compacted into a map on load, with the atomic rewrite kept
for compaction. Default path `./output/migration-journal.jsonl`.

Resume then works without extra bookkeeping: on restart, load the journal, and
for each extracted entity either skip it (`contentHash` unchanged) or update it
(target id known). Conflict detection stays — a source entity mapping to a
different target id is an error, not an overwrite.

### 12.4 Errors and reporting

**L4 is fixed here.** `migrate` writes a JSON report, following the shape already
proven in `packages/bulk-updater/src/reporter.ts` (`buildReport`, `printSummary`,
`writeReport`).

```ts
export interface RunReport {
  readonly configPath: string;
  readonly configVersion: 1 | 2;
  readonly dryRun: boolean;
  readonly startedAt: string;
  readonly completedAt: string;
  readonly durationMs: number;
  readonly systems: readonly {
    readonly name: string;
    readonly kind: SystemKind;
    readonly baseUrl: string;
    readonly detectedVersion?: string;
    /** The env var NAME used. Never a value. */
    readonly authSource: string;
  }[];
  readonly domains: readonly DomainReport[];
  readonly summary: RunSummary;
}

export interface DomainReport {
  readonly domain: DomainName;
  readonly source: string;
  readonly target: string;
  readonly capabilityGaps: readonly string[];
  readonly counts: Readonly<Record<RunItemStatus, number>>;
  readonly items: readonly RunItemResult[];
  /** Fidelity losses: dropped fields, skipped attachments, flattened hierarchy. */
  readonly degradations: readonly string[];
  /** Human follow-up: pipeline secrets to re-enter, policies to recreate. */
  readonly manualFollowUp: readonly string[];
}

export interface RunItemResult {
  readonly sourceId: string;
  readonly sourceTitle?: string;
  readonly targetId?: string;
  readonly targetUrl?: string;
  readonly status: RunItemStatus;
  readonly skipReason?: string;
  readonly error?: string;
  readonly warnings?: readonly string[];
}
```

`manualFollowUp` is what makes the pipelines and repos domains honest: the report
is where "17 secret variables must be re-entered" and "9 branch policies have no
GitLab equivalent" are recorded.

**Continue-on-error** follows the existing `bulk-updater` default
(`continueOnError: true` in `packages/bulk-updater/src/spec.ts`): per-item
failures are recorded and the run continues; preflight and capability failures
abort before any write.

**Exit codes:**

| Code | Meaning |
|---|---|
| `0` | Everything succeeded (or dry run completed with no errors) |
| `1` | One or more items failed, run completed |
| `2` | Config invalid — schema or semantic validation |
| `3` | Preflight failed — credentials, reachability, capability gap with `fail` |

Set via `process.exitCode`, consistent with the current CLI
(`packages/cli/src/index.ts`), so pino output is not truncated.

### 12.5 Logging

pino, structured, via `createLogger` (`packages/utils/src/logger.ts`). One named
child logger per `(domain, role, system)`, e.g.
`migrate:workItems:target:Jira`. No secrets (section 10). Per-request logging
stays at `debug` — `AdoClient` was moved to `debug` in the cleanup pass. Progress
at `info`, one line per batch rather than per item, so a 20,000-item run does not
produce 20,000 info lines.

### 12.6 Retry, throttling, and rate limits

**L7 is fixed here.** A shared HTTP layer in `@clothed-stability/utils` wraps
`fetch` and is used by every client package:

- `withRetry` (`packages/utils/src/retry.ts`) with `isRetryable` matching 429,
  502, 503, 504 and network errors — it already accepts exactly this predicate
  and is currently unused by production code.
- `Retry-After` honoured when present, taking precedence over the computed
  backoff.
- Per-system concurrency cap via `createThrottle`, since adapters share a process
  and a target can be rate-limited independently of the source.
- Mutating requests are retried only when the adapter declares them idempotent,
  or when the failure is a pre-send network error. **A 502 on a `POST /issue` is
  not safely retryable** — it may have succeeded. Such requests are failed, and
  the journal + `contentHash` let a re-run reconcile.

---

## 13. CLI changes

`packages/cli` keeps no business logic. The entrypoint
(`packages/cli/src/index.ts`) already uses `parseAsync` with a top-level handler
and `process.exitCode`; commands below slot into that unchanged.

| Command | Change |
|---|---|
| `migrate` | Gains `--domain <name>` (repeatable; default: every configured domain), `--since <iso8601>` (incremental, requires the `incremental` capability), `--journal <path>` and `--report <path>` overrides. Now writes a report (L4). Orchestrates all domains instead of constructing `WorkItemMigrator` directly. |
| `validate` | No longer ADO-specific (L6). Validates config schema, resolves adapters, reconciles capabilities, and preflights **every configured system** — whatever kind it is. `--offline` skips network preflight and validates config only. |
| `dry-run` | Stops being a stub (L5). Becomes a documented alias for `migrate --dry-run`, so there is exactly one execution path. Its help text says so. |
| `bulk-update` | **Unchanged.** ADO-only, in-place, single project. Section 15.4. |
| `plugins list` | **New.** Prints every registered adapter: kind, domain, role, and capability flags. Needed because on an air-gapped host there is no other way to discover what a build supports, and the validation errors in section 9.6 point at it. |
| `journal inspect` | **New**, ported from tag `journal-reference`. Gains `--domain` and `--source-system` filters now that the key is composite. Prints counts by status and, with `--list`, the mappings. |

`plugins list` output sketch:

```
$ ado-migrate plugins list
DOMAIN      ROLE    KIND                  CAPABILITIES
workItems   source  azure-devops-cloud    attachments comments history links hierarchy customFields incremental
workItems   target  azure-devops-cloud    attachments comments links hierarchy customFields idempotentUpsert
workItems   target  jira                  attachments comments links hierarchy customFields idempotentUpsert
wiki        source  azure-devops-cloud    attachments links hierarchy
wiki        target  confluence            attachments links hierarchy idempotentUpsert
...
```

---

## 14. Environment constraints

These shape the design; they are not a postscript.

### 14.1 Self-hosted vs Cloud

Jira, Confluence and GitLab behind DODIN are most likely Data Center or
self-managed rather than Cloud, and the APIs genuinely differ:

| | Jira Data Center | Jira Cloud |
|---|---|---|
| REST base | `/rest/api/2` | `/rest/api/3` |
| Auth | PAT as `Authorization: Bearer` | email + API token as Basic |
| Rich text | wiki markup / HTML | Atlassian Document Format (JSON) |
| User identity | `name` / `key` | `accountId` |

Confluence DC and Cloud differ similarly (`/rest/api` vs `/wiki/api/v2`, storage
format vs ADF). GitLab self-managed varies by version — features such as
merge-request approval rules are tier-gated.

**Design decision: deployment type is declared in config, not sniffed.**
`deployment: "cloud" | "datacenter"` (section 9.1) selects the API surface. Then
at preflight the adapter *probes* the actual version
(`/rest/api/2/serverInfo`, `/api/v4/version`) and:

- records it in the run report as `detectedVersion`;
- **fails** if the probe contradicts the declared deployment;
- **warns** if the version is below a known-good floor.

Sniffing as the primary mechanism was rejected: it requires an unauthenticated or
pre-auth round trip that a proxy or WAF may mangle, and a wrong guess silently
selects the wrong API. Declaring is explicit and reviewable; probing catches the
mistake. **Which deployment is actually in use is open question Q2** — the design
supports either, and no adapter assumes one.

### 14.2 Proxies

Expect an outbound HTTP(S) proxy.

**This needs real code, not just documentation.** Node 20's global `fetch` is
undici-based and **does not honour `HTTPS_PROXY` / `HTTP_PROXY` / `NO_PROXY`
environment variables**. A tool that reads them "automatically" would silently
make direct connections and fail. So:

- `@clothed-stability/utils` gains a `createHttpClient()` that reads
  `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY` and builds an undici
  `ProxyAgent` dispatcher, returning a `fetch`-shaped function.
- That function is injected as `AdapterContext.fetchFn`. `AdoClient` already
  accepts an injected `fetchFn` (`packages/ado-client/src/types.ts`), so this
  needs no change to its shape — and the same seam carries the dry-run write
  guard (section 12.2).
- `NO_PROXY` matters specifically because the ADO source may be reachable only
  through the proxy while the internal Jira/GitLab must be reached directly, or
  the reverse.
- The effective proxy decision per system is recorded in the run report, because
  "which of these four hosts went through the proxy" is the first question when a
  run fails.

*Proxy and CA specifics are open question Q3.*

### 14.3 Custom and internal CAs

- `NODE_EXTRA_CA_CERTS` is the supported mechanism; `validate` reports whether it
  is set and how many certificates were loaded.
- **TLS verification is never disabled.** There is no config flag for it and no
  `rejectUnauthorized: false` anywhere. A spec that offers the escape hatch
  guarantees someone uses it in production. If a certificate does not validate,
  preflight fails with the certificate subject and issuer, which is actionable.

### 14.4 Air-gapped operation

- **No runtime downloads, no telemetry, no CDN calls.** Nothing in this design
  fetches at runtime: adapters are compiled in (section 7.4), and there is no
  plugin fetch, no schema fetch, no update check.
- Installs come from an internal registry or a vendored store. The repo already
  helps here: `packageManager` pins the exact pnpm version, the lockfile is
  committed, and `pnpm-workspace.yaml` declares the one ignored build script
  (`esbuild`) so `pnpm install` neither runs a postinstall nor fails for lack of
  approval.
- `pino-pretty` is a declared dependency rather than a lazily resolved transport,
  so `--pretty` cannot fail at runtime for a missing package.
- **Deliverable per phase includes an offline install check**: install from a
  cold store with no network and run the test suite.

### 14.5 Source reachability

The source is Azure DevOps commercial cloud (`dev.azure.com`), which from the
Army network is reachable only through an approved egress path, if at all.
Consequences for the design:

- The source adapter must tolerate higher latency and more aborted connections
  than the targets — the retry layer (section 12.6) is not optional.
- A two-hop workflow may be required: extract to canonical JSON on a connected
  host, transfer the files, then load on the internal host. **The orchestrator's
  extract and load stages are separable by construction** — canonical models are
  plain serialisable data — but a file-based `extract-only` / `load-only` mode is
  *not* specified here. It is open question Q4, and it is the single change most
  likely to alter the architecture, which is why the canonical models are kept
  serialisable with no behaviour attached.

### 14.6 Notifications

**Army Teams cannot be used. No Teams webhooks are designed, and no outbound
notification channel of any kind is included.** Reporting is files and logs: the
JSON run report (section 12.4) and the pino stream. Any other channel is open
question Q5.

---

## 15. Backwards compatibility and migration path

### 15.1 Detecting v1 versus v2

v1 has no `version` key and `source` / `target` are **objects**. v2 has
`"version": 2` and `source` / `target` are **strings inside each domain**.

Detection order, in `loadConfigFromFile`:

1. `version === 2` → parse as v2.
2. `version === 1`, or `version` absent → parse as v1, then upconvert.
3. `version` present but not 1 or 2 → the error in section 9.6.

Keying on `version` rather than `typeof source` is deliberate: it keeps the check
a one-line discriminant, and it means a v1 file can be made explicit by adding
`"version": 1` without changing anything else. The `typeof source === 'object'`
heuristic is the fallback only for files with no `version` at all, which is every
v1 file that exists today (`migration-config.json.example`,
`test-fixtures/sample-config.json`).

### 15.2 v1 → v2 upconversion

Performed in memory. **v1 files are never rewritten on disk.**

```jsonc
// v1 in
{
  "source": { "organizationUrl": "https://dev.azure.com/src", "project": "A",
              "auth": { "type": "pat", "tokenEnvVar": "ADO_SOURCE_PAT" } },
  "target": { "organizationUrl": "https://dev.azure.com/tgt", "project": "B",
              "auth": { "type": "pat", "tokenEnvVar": "ADO_TARGET_PAT" } },
  "execution": { "dryRun": false, "logLevel": "info", "concurrency": 2 }
}
```

```jsonc
// equivalent v2
{
  "version": 2,
  "systems": {
    "Azure DevOps (source)": { "kind": "azure-devops-cloud",
      "baseUrl": "https://dev.azure.com/src", "project": "A",
      "auth": { "type": "pat", "tokenEnvVar": "ADO_SOURCE_PAT" } },
    "Azure DevOps (target)": { "kind": "azure-devops-cloud",
      "baseUrl": "https://dev.azure.com/tgt", "project": "B",
      "auth": { "type": "pat", "tokenEnvVar": "ADO_TARGET_PAT" } }
  },
  "domains": {
    "workItems": { "source": "Azure DevOps (source)", "target": "Azure DevOps (target)" }
  },
  "execution": { "dryRun": false, "logLevel": "info", "concurrency": 2 }
}
```

Rules:

- `organizationUrl` → `baseUrl`; `project` and `auth` carry over unchanged.
- Exactly one domain is produced: `workItems`, because that is the only domain v1
  could run. **This is what preserves existing behaviour as the default when no
  domain or system selection is given.**
- The two generated system names are fixed strings, so error messages and journal
  keys are stable across runs of the same v1 file.
- `execution` carries over; new fields take their defaults.

A `migrate config upgrade -c <path> -o <path>` subcommand that writes the v2
equivalent is **optional** and not required for compatibility. Worth adding in
phase 2 only if users ask.

### 15.3 Refactoring `WorkItemMigrator`

Current responsibilities in `packages/migrators/src/work-item-migrator.ts`:
query the source, fan out with a worker pool, map ADO fields, create on the
target, tally results. These split three ways:

| Current code | Becomes |
|---|---|
| `SOURCE_WIQL` + `source.queryWorkItems` | `AdoWorkItemSourceAdapter.extract()`, chunked and streaming (fixes L14) |
| `buildFields` + `rewriteProjectPath` | `AdoWorkItemTargetAdapter.upsert()` — the inverse mapping, canonical → ADO reference names |
| `runWithConcurrency` + result tallying | the orchestrator, using the shared helper from `@clothed-stability/utils` |
| `migrateOne`'s dry-run branch | the orchestrator's dry-run handling, with `would-create` instead of `skipped` (fixes L3) |

Behaviour preservation is enforced by test, not by inspection: the existing
`packages/migrators/src/__tests__/work-item-migrator.test.ts` suite — which
covers field mapping, the segment-anchored path rewrite, per-item failure
isolation and the no-writes-on-dry-run guarantee — is **re-pointed at the
orchestrator plus the ADO adapter pair** and must pass unchanged apart from the
dry-run status assertion. That is the phase 3 exit criterion.

`WorkItemMigrator` itself is kept as a deprecated thin wrapper over the
orchestrator for one phase, then deleted. `IMigrator` goes with it.

### 15.4 What happens to `bulk-update`

**It stays as it is.** It edits ADO work items in place within one project; it is
not a source-to-target migration and does not belong in the adapter model.
Forcing it in would mean inventing a "same system is both source and target"
concept that section 9.6 explicitly rejects.

Two couplings get fixed as part of config v2:

- **L16** — it reads only `config.source` yet v1 requires a complete `target`
  block. The v2 schema lets a bulk-update config define one system, and the
  command resolves its single ADO system instead of `config.source`.
- **L15** — `batchSize` is passed as a concurrency limit with a 200 maximum.
  Renamed to `concurrency` in the bulk-update spec with the same 1–10 bound as
  `execution.concurrency`, keeping `batchSize` as a deprecated alias for one
  release.

**L11** (the `clearFields` / `setFields` reference-name mismatch, documented in
`README.md`) is fixed in phase 1 as a by-product of the canonical model: once
`AdoWorkItem` carries ADO reference names and the planner compares against those,
the comparison is correct. Until then the defect note in `README.md` stands.

---

## 16. Testing strategy

No live network in CI, ever. The existing CI job
(`.github/workflows/ci.yml`) stays as the gate: install → build → typecheck →
lint → format:check → test.

### 16.1 Adapter contract suites

The core of the strategy. For each `(domain, role)` pair there is **one exported
contract suite** that every adapter of that pair must pass. An adapter is not
considered done until it does.

```ts
// packages/core/src/testing/work-item-target-contract.ts
export interface TargetContractHarness<T> {
  readonly name: string;
  createAdapter(): TargetAdapter<T>;
  createContext(overrides?: Partial<AdapterContext>): AdapterContext;
  /** Fixture responses keyed by request signature. */
  readonly fetchFixtures: FetchFixtureSet;
}

export function runWorkItemTargetContract(harness: TargetContractHarness<CanonicalWorkItem>): void;
```

Each adapter's test file then reads:

```ts
runWorkItemTargetContract({ name: 'jira', createAdapter: () => jiraWorkItemTarget, /* … */ });
```

Invariants every target contract asserts:

- `upsert` with `ctx.dryRun === true` issues **no** mutating HTTP request and
  returns `would-create` or `would-update`, never `created`/`updated`.
- `upsert` with an `existingTargetId` updates and does not create.
- `upsert` is idempotent: called twice with the same input and the same
  `existingTargetId`, the second call returns `unchanged` and issues no write.
- `targetId` is a non-empty string.
- A declared capability is actually exercised: if `capabilities.comments` is
  true, a canonical entity with comments produces comment writes; if false, the
  comments are reported as a degradation rather than dropped silently.
- `preflight` with a missing credential returns `ok: false` with a problem naming
  the system, and makes no authenticated request.

Source contracts assert the mirror: `extract` yields canonical entities whose
`ref.id` is a non-empty string, pages without materialising everything, honours
`ExtractOptions.ids`, and honours `since` **iff** `capabilities.incremental`.

This is what makes "add a new system" tractable: implement the interfaces, wire
the harness, and the suite tells you what is missing.

### 16.2 HTTP fixtures

Every client takes an injected `fetchFn` — `AdoClient` already does
(`packages/ado-client/src/types.ts`), and `packages/ado-client/src/__tests__/client.test.ts`
already demonstrates the pattern with a `makeFetch(body, status)` helper. That
pattern generalises:

- A shared `FetchFixtureSet` maps `method + URL pattern` → response, and **fails
  the test on an unmatched request** rather than returning a default. An
  unexpected request is a bug worth failing on.
- Fixtures are hand-written JSON committed under each client package, trimmed to
  the fields the adapter reads. Recorded-from-live fixtures are not used:
  they are large, they embed tenant data, and for Army-hosted systems they would
  be recorded from systems whose contents cannot be committed.
- Fixtures are per deployment type where the APIs differ (Jira DC v2 vs Cloud v3),
  so both paths are covered without a live instance.

### 16.3 Config validation tests

Table-driven, one case per row of section 9.6, asserting **the message text**,
not just that it throws. The current suite
(`packages/core/src/__tests__/config.test.ts`,
`packages/core/src/__tests__/config-loader.test.ts`) already asserts message
content — including that raw Zod internals do not leak — and extends naturally.

Explicit cases: unknown system name; kind without an adapter for the domain;
adapter without the requested role; non-canonical name missing `kind`; declared
but unregistered kind; missing per-kind connection field; source equal to target;
both `tokenEnvVar` and `tokenFile`; unsupported `version`.

### 16.4 Backwards-compatibility tests

- `migration-config.json.example` and `test-fixtures/sample-config.json` — the
  two v1 files in the repo — load successfully and upconvert to the exact v2
  object in section 15.2, asserted structurally.
- A v1 config produces exactly one domain, `workItems`, with both systems of kind
  `azure-devops-cloud`.
- Golden test: the v1 fixture through the new orchestrator produces the same
  per-item outcomes as `WorkItemMigrator` does today, modulo the dry-run status
  rename.

### 16.5 Orchestrator tests with fake adapters

In-memory `SourceAdapter` / `TargetAdapter` fakes with programmable
capabilities, so orchestration is tested without any HTTP at all:

- capability gap with `onCapabilityGap: "fail"` aborts before any `upsert`;
- a mid-run failure with `continueOnError: true` records the failure and
  continues, and with `false` stops;
- resume: pre-populate the journal, assert already-mapped entities are
  `unchanged` and no write is issued;
- dry run across multiple domains writes nothing and produces a complete report;
- the second pass resolves links through the journal, including a link whose
  target was never migrated;
- exit codes map to the table in section 12.4.

### 16.6 Journal tests

Ported from tag `journal-reference` (23 tests), extended for the composite key
and string ids: colliding ids across domains do **not** collide; two source
systems with overlapping numeric id spaces stay separate; a partially written
JSONL tail is tolerated on load; compaction preserves every mapping; a conflicting
mapping is still rejected.

### 16.7 What is deliberately not tested in CI

Live connectivity to ADO, Jira, Confluence or GitLab; real git mirroring; real
container registry copies. These need an integration environment with credentials
and are run manually. The contract suites are what give confidence without them —
and they are also why an adapter can be written against documentation and then
corrected once a real instance is available, without rewriting its tests.

---

## 17. Phased implementation plan

Each phase is independently shippable and leaves `main` green. Every phase's exit
criteria include: CI passes, and `pnpm install` works from a cold store with no
network (section 14.4).

### Phase 1 — Canonical models, adapter interfaces, registry

**Packages:** `packages/core` (new `canonical/`, `registry.ts`, `testing/`),
`packages/ado-client` (receives `AdoWorkItem`), `packages/bulk-updater`
(planner fix).

**Deliverables**
- Canonical models (section 8) and `RunItemStatus` (section 12.2).
- `SourceAdapter` / `TargetAdapter` / `AdapterContext` / `DomainCapabilities` /
  `AdapterRegistry` (section 7).
- `WorkItem` → `AdoWorkItem` moved into `ado-client`, re-exported from `core` as
  a deprecated alias.
- Contract-suite scaffolding for `workItems` source and target.
- **L11 fixed**: the planner compares ADO reference names against reference
  names; the `README.md` defect note is removed and replaced by passing tests
  covering `clearFields: ["System.Description"]`.

**Exit criteria:** registry resolves a registered stub adapter; contract suite
runs against a fake adapter; existing 108 tests still pass; `clearFields` with a
reference name verifiably applies.

### Phase 2 — Config v2 and v1 compatibility

**Packages:** `packages/core` (`config.ts`, `config-loader.ts`), `packages/cli`.

**Deliverables**
- `ConfigV2Schema` (section 9.4), two-stage validation (section 9.5), every
  error message in section 9.6.
- v1 detection and in-memory upconversion (section 15.2).
- `ado-migrate plugins list`; `validate` extended to resolve adapters and report
  capability gaps, with `--offline`.

**Exit criteria:** both repo v1 fixtures upconvert to the asserted v2 object;
every validation row has a test asserting its message; `plugins list` output
matches the registry.

### Phase 3 — ADO as source and target adapters

**Packages:** `packages/ado-client` (new `adapters/`), `packages/migrators`
(orchestrator), `packages/cli`.

**Deliverables**
- `AdoWorkItemSourceAdapter` (chunked, streaming — **L14**) and
  `AdoWorkItemTargetAdapter`.
- The orchestrator (section 12.1), replacing `IMigrator`.
- `migrate` rewired; `dry-run` becomes an alias (**L5**); report written (**L4**);
  dry-run statuses distinct (**L3**).
- Shared HTTP layer with retry, 429/`Retry-After`, throttling (**L7**, partial —
  proxy and CA land in phase 8).

**Exit criteria:** **a v1 config produces byte-comparable per-item outcomes to
today's `WorkItemMigrator`**, verified by the re-pointed
`work-item-migrator.test.ts` suite; dry run issues zero mutating requests, proven
by the write-guard `fetchFn`.

### Phase 4 — ID mapping, idempotency, resume

**Packages:** `packages/core` (`journal.ts` ported from tag
`journal-reference`), `packages/migrators`, `packages/cli`.

**Deliverables**
- `MappingKey` / `MappingRecord` with composite key and string ids
  (section 12.3).
- Append-only JSONL with compaction; atomic rewrite retained.
- `journal inspect` with `--domain` / `--source-system`.
- Orchestrator consults and writes the journal; `contentHash` short-circuit.

**Exit criteria:** **running `migrate` twice against the same source creates
nothing the second time** — this is the phase that closes L1 and L10. Killing a
run mid-way and restarting resumes without duplicating. Ported journal tests pass
with composite keys.

### Phase 5 — Jira work-items target

**Packages:** `packages/jira-client` (new).

**Deliverables**
- Jira client (DC v2 and Cloud v3 request shapes), `bearer` and `basic` auth.
- `JiraWorkItemTargetAdapter`: issues, type/state mapping with transition-path
  resolution, components/labels/sprints, links (second pass), comments,
  attachments, history-as-attachment.
- Fixtures for both deployment types; passes the `workItems` target contract.

**Exit criteria:** contract suite green; a dry run against fixtures reports a
complete, correct plan; capability gaps (`history`) surface in the report.

### Phase 6 — Confluence wiki

**Packages:** `packages/confluence-client` (new), plus wiki extraction in
`ado-client`.

**Deliverables**
- ADO wiki source via repo clone: tree, `.order`, `.attachments`.
- Markdown → Confluence storage conversion, original `.md` attached per page.
- Parent-before-child creation; two-pass link rewriting via the journal,
  including work-item links when `workItems` has run.

**Exit criteria:** wiki contracts green; a nested fixture wiki round-trips with
its hierarchy; unconverted constructs are reported per page, not dropped.

### Phase 7 — GitLab repos, pipelines, artifacts, test plans

**Packages:** `packages/gitlab-client` (new).

Largest and least certain phase; split into independently shippable slices.

- **7a Repos** — mirror clone/push, protected branches where exact, branch
  policies as report checklist, LFS preflight.
- **7b Artifacts** — npm/NuGet/Maven/PyPI, latest-N default, container registry
  copy, universal → generic.
- **7c Pipelines** — inventory, scaffold branch, variable-group non-secrets,
  secret-name checklist, service-connection inventory. **No YAML translation.**
- **7d Test plans** — structured export (option a); issue-based representation
  (option b) only if Q10 resolves that way.

**Exit criteria per slice:** contract suite green; `manualFollowUp` populated and
accurate; nothing claims to have migrated what it only inventoried.

### Phase 8 — Hardening for proxy, CA, and air-gap

**Packages:** `packages/utils`, `packages/cli`, docs.

**Deliverables**
- `createHttpClient()` with undici `ProxyAgent`, `HTTPS_PROXY` / `NO_PROXY`
  honoured explicitly (section 14.2).
- `NODE_EXTRA_CA_CERTS` reporting in `validate`; preflight failures name
  certificate subject and issuer.
- Per-system proxy decision recorded in the run report.
- Offline install verification in CI; operator runbook.

**Exit criteria:** a run completes through a proxy against a TLS endpoint signed
by an internal CA, with no code change and no TLS verification disabled.

### Ordering rationale

Phases 1–4 touch only ADO and must land before any new system, because they
create the seams. **Phase 4 before phase 5 is deliberate**: Jira is where
duplicate-on-re-run stops being recoverable by deleting a test project, so
idempotency must exist first. Phase 8 is last only because its absence does not
block development on a connected machine — but it blocks *deployment*, so it
cannot slip past phase 5 if the target is a real Army-hosted Jira.

---

## 18. Risks

| # | Risk | Impact | Mitigation |
|---|---|---|---|
| R1 | Pipeline YAML is "translated" by a future contributor despite section 11.4 | Plausible-looking, wrong CI that gets trusted | Scaffold output carries a machine-generated banner; no translation code exists to extend; the decision and its reasoning are in this spec |
| R2 | Jira workflow transitions make the mapped status unreachable | Items land in the wrong status at scale, expensive to fix | Resolve transition paths at preflight, fail before writing; `onUnmappedState` defaults to `fail` |
| R3 | User identity cannot be mapped between ADO and Army Jira/GitLab | Everything assigned to the migrating account | `CanonicalUser` keeps every identifier (fixes L12); `unmappedUser` policy is explicit; Q6 resolved before phase 5 |
| R4 | Source (`dev.azure.com`) is unreachable from where the targets live | The whole approach needs a two-hop extract/load | Canonical models are plain serialisable data with no behaviour, so a file-based split is additive — Q4, answer before phase 5 |
| R5 | Markdown → Confluence storage conversion is lossy in ways reviewers only find later | Silent documentation corruption | Original `.md` attached to every page; unconverted constructs reported per page |
| R6 | Attachment volume exceeds practical transfer limits over a constrained link | Runs never finish | Streaming (never buffered), resumable via journal, per-file size reporting at preflight |
| R7 | Test plans have no acceptable target representation | A configured domain cannot deliver | Default to export-only, which cannot be wrong; Q10 |
| R8 | ADO notifications fire for thousands of migrated items | Mailstorm; reputational | **L17 must be fixed in phase 3**: `suppressNotifications` on ADO writes, and the equivalent on Jira |
| R9 | Capability warnings are ignored and loss is discovered after cutover | Irreversible data loss | Gaps are in the report *and* the console summary; `onCapabilityGap: "fail"` available; `idempotentUpsert` gaps always fail |
| R10 | Adapter count grows and the contract suites lag | Inconsistent behaviour between systems | An adapter is not done until its contract suite passes; the suite is the definition of the role |
| R11 | Config v2 complexity causes misconfiguration | Data written to the wrong place | Every error names path, problem and allowed values; `validate --offline`; `dryRun` defaults to `true` in the documented v2 example |
| R12 | GitLab tier gates a feature the design assumes (approval rules) | A phase-7 slice cannot deliver | Preflight probes `/api/v4/version` and reports the tier; features degrade to inventory |

---

## 19. Assumptions

Every one of these is stated because it is **not verified**.

- **Assumption A1.** The targets are self-hosted Jira / Confluence / GitLab
  (Data Center or self-managed), not Atlassian Cloud or GitLab.com. The design
  supports both via `deployment`, but fixtures and the phase-5 effort estimate
  assume Data Center. *(Q2)*
- **Assumption A2.** The source remains Azure DevOps **commercial cloud** at
  `dev.azure.com`, not Azure DevOps Server. Only `azure-devops-cloud` is
  implemented. *(Q1)*
- **Assumption A3.** `dev.azure.com` is reachable from the machine running the
  tool, through an approved egress path, for the duration of a migration run.
  If false, R4 and Q4 apply and the architecture needs an extract/load split.
- **Assumption A4.** A single operator account per system has sufficient
  permission to read everything in scope and write everything in scope
  (create issues, pages, projects, packages; set assignees). No impersonation is
  assumed, which is why comment authorship degrades to an attribution line.
- **Assumption A5.** Jira project(s), Confluence space(s) and GitLab group(s)
  already exist and are named in config. The tool does not create top-level
  containers, only entities within them.
- **Assumption A6.** Node >= 20 with global `fetch` is the runtime on the
  internal host, as `package.json` `engines` requires, and undici's
  `ProxyAgent` is available to it.
- **Assumption A7.** Migration is one-way and one-shot per domain. Nothing
  continues to write to the ADO source after cutover, so no reconciliation of
  concurrent edits is designed.
- **Assumption A8.** Work-item volume is in the thousands to low tens of
  thousands, not millions — streaming plus a JSONL journal is sufficient and no
  database is needed.
- **Assumption A9.** Secret values in ADO variable groups are unrecoverable via
  the API, so re-entry by hand is the only path. *(Stated in section 11.4; worth
  confirming against the ADO version in use.)*
- **Assumption A10.** The `journal-reference` tag remains the canonical record of
  the ID-mapping work and the branch `copilot/implement-id-mapping-system` may be
  deleted.
- **Assumption A11.** `bulk-update` remains wanted as an ADO-only in-place tool
  after the migration completes. If ADO is decommissioned, it becomes dead code
  and should be removed rather than ported.

---

## 20. Open questions

For Nathan. Ordered by how much they change the work.

| # | Question | Blocks | Why it matters |
|---|---|---|---|
| **Q1** | Is Azure DevOps **Server** (on-prem) ever a source, or is it always commercial cloud? | Phase 3 scope | Decides whether `azure-devops-server` is implemented or stays a reserved name. Different base URL, API ceiling, and auth schemes. |
| **Q2** | Jira, Confluence and GitLab: **Data Center/self-managed or Cloud**, and which **versions**? | Phases 5–7 | Determines REST version, auth scheme, rich-text format, and user identity model. The single biggest input to the Jira adapter. |
| **Q3** | Proxy and CA specifics: which hosts need `HTTPS_PROXY`, what belongs in `NO_PROXY`, and how is the internal CA bundle distributed? | Phase 8, and any real run | Node's `fetch` ignores proxy env vars, so this is code, not configuration (section 14.2). |
| **Q4** | Can one machine reach **both** `dev.azure.com` and the internal targets, or is a **two-hop extract-then-load** required? | Architecture | If two-hop, an `extract-only` / `load-only` file mode is needed. Models are kept serialisable to make it additive, but it is a real change. Answer before phase 5. |
| **Q5** | Teams is excluded — is **any** notification channel wanted (email relay, a file on a share, a GitLab issue), or are files and logs sufficient? | Reporting | Currently designed as files and logs only (section 14.6). |
| **Q6** | How are **users mapped** between ADO identities and Army Jira/GitLab accounts? Is there an authoritative directory, or a hand-maintained map? | Phase 5 | Drives whether `mapping.users` is generated or hand-written, and what `unmappedUser` should default to. |
| **Q7** | ADO wiki extraction: **clone the backing repo** (recommended) or use the Wiki REST API? Are there multiple wikis, including code wikis? | Phase 6 | Code wikis are published from a product repo and behave differently from project wikis. |
| **Q8** | Do **pull requests** and their review threads need to be retained for audit, or is git history enough? | Scope | Currently out of scope (section 11.3). If required, it is a large separate workstream, not a tweak. |
| **Q9** | Artifacts: **latest N versions** (recommended) or full history? Which feeds and protocols are actually in use? | Phase 7b | Full history can be enormous; universal packages have no GitLab equivalent. |
| **Q10** | **Test plans** — which option in section 11.6: export-only (recommended), issues-as-test-cases, or out of scope? | Phase 7d | The only domain with no defensible default. Most likely to change phase 7 scope. |
| **Q11** | Should **variable groups / service connections** be their own domain rather than part of `pipelines` (section 6.1)? | Phase 7c | Only matters if they should be migrated independently of pipelines, which seems unlikely. |
| **Q12** | Should **pipeline YAML translation** ever be attempted, or is inventory-plus-scaffold accepted as final? | Phase 7c | Section 11.4 recommends never. Confirming it closes R1. |
| **Q13** | Is there a **cutover deadline** or a per-domain sequence the migration must follow? | Phase ordering | Could reorder phases 5–7, e.g. repos before work items. |
| **Q14** | Does `bulk-update` need to keep working after ADO is decommissioned? | Maintenance | If not, delete it rather than carry it (Assumption A11). |

### Already decided, recorded here so they are not re-litigated

- **Should the `journal-reference` work be merged before this starts?** **No.**
  It is wired into nothing — `save()` is never called in production code and
  `WorkItemMigrator` is untouched — so it delivers no idempotency, while its data
  model needs three breaking changes (string ids, composite key, incremental
  persistence). Merging it would ship a public API, a CLI command and an on-disk
  `version: 1` format that phase 4 must immediately break. It is preserved as tag
  `journal-reference` and **ported in phase 4** (section 12.3).
