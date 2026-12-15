# Prompt: SPEC.md for a config-driven source/target "plugin" architecture in clothed-stability

## Your role

You are a senior TypeScript architect. You are writing a **design specification**, not code. Your only deliverable is a single file:

```
/home/n8/dev/clothed-stability/SPEC.md
```

Do **not** change, create, or delete any other file. Do **not** implement the feature, refactor code, install packages, or run migrations against any live system. Do **not** commit or push. If `SPEC.md` already exists, read it first and say in your output whether you replaced or extended it.

## Goal

The team is migrating off **Azure DevOps Services (commercial cloud, `https://dev.azure.com`)** to several systems hosted behind **DODIN** (government network):

| Migration domain | Source today | Target |
|---|---|---|
| Work items / ticketing | Azure DevOps Boards | Jira |
| Documentation / wiki | Azure DevOps Wiki | Confluence |
| Source repos | Azure DevOps Repos | GitLab |
| Pipelines | Azure DevOps Pipelines | GitLab CI |
| Artifacts / packages | Azure DevOps Artifacts | GitLab package registry |
| Test plans / results | Azure DevOps Test Plans | GitLab testing features (gaps expected, see below) |

`clothed-stability` is the migration tool. Today it only moves data **from one Azure DevOps organization/project to another**. We want a **plugin** feature so that **configuration selects, per domain, which system is the source and which is the target**. For example:

```json
"workItems": { "source": "Azure DevOps Cloud", "target": "Jira" }
```

The spec must describe how to get from the current codebase to that design: adapters ("plugins") for each system and domain, a registry that resolves the names used in config, canonical intermediate models, validation, and a compatibility path for existing users.

## Step 1: Verify the current state by reading the repo

Before writing, read these files in `/home/n8/dev/clothed-stability`. The summary below was accurate on 2026-12-14 at commit `a40b7fa` on `main`. If the repo differs, trust the repo and note the difference in SPEC.md.

- `README.md`, `docs/architecture.md`
- `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `eslint.config.mjs`, `.github/workflows/ci.yml`, `.gitignore`
- `migration-config.json.example`, `test-fixtures/sample-config.json`, `test-fixtures/sample-work-items.json`
- `packages/core/src/{config.ts,config-loader.ts,types.ts,index.ts}` and `packages/core/src/__tests__/config.test.ts`
- `packages/ado-client/src/{client.ts,types.ts,index.ts}` and its test
- `packages/migrators/src/{types.ts,work-item-migrator.ts,index.ts}`, `packages/migrators/src/extractors/work-item-types.ts` and its test
- `packages/cli/src/index.ts`, `packages/cli/src/commands/{migrate.ts,validate.ts,dry-run.ts,bulk-update.ts}` and CLI tests
- `packages/bulk-updater/src/*.ts`
- `packages/utils/src/{logger.ts,retry.ts}`
- The unmerged remote branch `origin/copilot/implement-id-mapping-system` (`git show origin/copilot/implement-id-mapping-system:packages/core/src/journal.ts`): it adds a `MigrationJournal` ID-mapping store and a `journal inspect` command, but it is **not** on `main`.

### Current architecture (summary to verify)

- **Stack:** TypeScript (strict, plus `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`), Node >= 20, pnpm workspaces (`packages/*`), ESM (`NodeNext`), Vitest, Zod 3, pino, Commander 13, ESLint (no `any`, explicit return types). CI is GitHub Actions (`.github/workflows/ci.yml`: install, build, lint, test).
- **Packages:**
  - `@clothed-stability/core`: Zod config schema and loader, domain types (`WorkItem`, `Project`, `WorkItemType`, `MigrationStatus`, `MigrationResult`).
  - `@clothed-stability/ado-client`: `AdoClient` / `IAdoClient`, PAT auth (Basic `:<pat>`), API version `7.1`, injectable `fetchFn`. Methods: `validateConnection`, `listProjects`, `getWorkItem`, `getWorkItemsByIds`, `listWorkItemTypes`, `queryWorkItems`, `createWorkItem`, `updateWorkItem`.
  - `@clothed-stability/migrators`: `IMigrator { name; run(dryRun) }`, `IExtractor<T>`, `WorkItemMigrator` (ADO to ADO work items), `WorkItemTypeExtractor` (read-only).
  - `@clothed-stability/bulk-updater`: in-place bulk edits of ADO work items, with a plan/execute split, dry-run default, and a JSON report.
  - `@clothed-stability/cli`: bin `ado-migrate`; commands `migrate`, `validate`, `dry-run` (stub, logs "not implemented"), `bulk-update`.
  - `@clothed-stability/utils`: pino `createLogger`, `withRetry`, `createThrottle`.
- **Current config** (both `source` and `target` are Azure DevOps endpoints; auth is PAT via env var name):

  ```json
  {
    "source": { "organizationUrl": "https://dev.azure.com/...", "project": "...", "auth": { "type": "pat", "tokenEnvVar": "ADO_SOURCE_PAT" } },
    "target": { "organizationUrl": "https://dev.azure.com/...", "project": "...", "auth": { "type": "pat", "tokenEnvVar": "ADO_TARGET_PAT" } },
    "execution": { "dryRun": false, "logLevel": "info", "concurrency": 2 }
  }
  ```

- **Rules stated in the repo:** all ADO API calls go through `@clothed-stability/ado-client`; no business logic in `cli`; dependency injection where practical; secrets only from env vars, never in config or logs.

### Known limitations and gaps in the current code (address each in the spec)

1. `WorkItemMigrator` always calls `target.createWorkItem`. It keeps no record of earlier runs, so re-running duplicates items. There is no idempotency or resume.
2. It migrates only title, state, description, tags, assignee, area path, and iteration path. Relations/links, comments, attachments, revisions/history, and custom fields are not handled.
3. On dry-run it returns status `skipped`, which blurs "skipped" and "would migrate".
4. `migrate` prints a console summary but writes no report file. `bulk-update` does write one (`reporter.ts`).
5. `dry-run` is a stub.
6. `validate` always checks both endpoints as Azure DevOps.
7. `AdoClient.request` does not use `withRetry`, does not handle 429/Retry-After, and has no proxy or custom-CA support.
8. The `WorkItem` type in `core` is ADO-shaped (numeric `id`, `areaPath`, `iterationPath`) and is not a neutral canonical model.
9. Only the work-items domain exists. Wiki, repos, pipelines, artifacts, and test plans have no code.
10. The ID-mapping journal exists only on an unmerged branch.

## Step 2: What SPEC.md must cover

### 2.1 Plugin architecture

- Define **domains** (e.g. `workItems`, `wiki`, `repos`, `pipelines`, `artifacts`, `testPlans`) and **systems** (e.g. `Azure DevOps Cloud`, `Jira`, `Confluence`, `GitLab`). Decide whether Azure DevOps Server/on-prem needs its own system name, and mark that as an assumption or open question.
- Define a **source adapter** and a **target adapter** interface per domain (TypeScript interface sketches are welcome; full implementations are not). Build on the existing `IExtractor<T>` / `IMigrator` ideas where they fit, and say what changes.
- Define a **registry/discovery** mechanism: how adapter names in config map to implementations, how adapters declare which domains and roles (source/target) they support, and how new adapters are added (workspace package per system, e.g. `packages/jira-client`, is the likely fit; justify). Prefer built-in registration over loading arbitrary external code, unless you justify dynamic loading. Air-gapped installs must not need to download plugins.
- Define **capability declarations** per adapter (e.g. supports attachments, comments, history, links, incremental sync, dry-run preflight, idempotent upsert). Say how the orchestrator uses them to warn or fail when a target cannot represent something the source provides.
- Define the **orchestration flow**: load config, normalize, validate, resolve adapters, connect/preflight, extract to canonical model, transform/map, load to target, record ID mappings, report.

### 2.2 Canonical intermediate models

- One canonical model per domain (e.g. `CanonicalWorkItem`, `CanonicalWikiPage`, `CanonicalRepository`, `CanonicalPipeline`, `CanonicalArtifact`, `CanonicalTestPlan`), independent of ADO field names.
- Cover identity (source system + source id), hierarchy/parent links, relations, comments, attachments, history, users/identities, and labels.
- Say how the existing `WorkItem` type relates to `CanonicalWorkItem` (keep, adapt, or deprecate).

### 2.3 Configuration schema

- Propose a Zod schema (versioned, e.g. `"version": 2`) where each domain declares `"source"` and `"target"` system names, and where **connection settings are defined once per system** and referenced by domains. Include a full example in the user's style, for example:

  ```json
  {
    "version": 2,
    "systems": {
      "Azure DevOps Cloud": { "baseUrl": "https://dev.azure.com/gps-aie-devops", "project": "AIE", "auth": { "type": "pat", "tokenEnvVar": "ADO_SOURCE_PAT" } },
      "Jira": { "baseUrl": "https://jira.example.army.mil", "projectKey": "AIE", "auth": { "type": "pat", "tokenEnvVar": "JIRA_TOKEN" } },
      "Confluence": { "baseUrl": "https://confluence.example.army.mil", "auth": { "type": "pat", "tokenEnvVar": "CONFLUENCE_TOKEN" } },
      "GitLab": { "baseUrl": "https://gitlab.example.army.mil", "group": "aie", "auth": { "type": "pat", "tokenEnvVar": "GITLAB_TOKEN" } }
    },
    "domains": {
      "workItems": { "source": "Azure DevOps Cloud", "target": "Jira" },
      "wiki":      { "source": "Azure DevOps Cloud", "target": "Confluence" },
      "repos":     { "source": "Azure DevOps Cloud", "target": "GitLab" },
      "pipelines": { "source": "Azure DevOps Cloud", "target": "GitLab" },
      "artifacts": { "source": "Azure DevOps Cloud", "target": "GitLab" },
      "testPlans": { "source": "Azure DevOps Cloud", "target": "GitLab" }
    },
    "execution": { "dryRun": true, "logLevel": "info", "concurrency": 2 }
  }
  ```

  Treat this as a starting point. Improve it if needed and explain why. The hostnames above are placeholders.
- Allow per-domain mapping options (e.g. work item type to Jira issue type, state/status mapping, field mapping, user mapping) and say where they live.
- **Validation:** reject unknown system names, a system used for a domain it does not support, a source/target role the adapter does not support, missing connection settings, and missing env vars (at preflight). Error messages must name the domain, the role, and the allowed values.
- **Credentials:** only references (env var names, or optionally file paths for mounted secrets). Never literal secrets in config. Extend `"type": "pat"` to the auth schemes each target needs (e.g. Jira/Confluence Data Center PAT bearer tokens, GitLab `PRIVATE-TOKEN`), and keep them as references. Redact secrets in logs.

### 2.4 Domains

For each domain, describe what the source adapter extracts, the canonical model, what the target adapter writes, and the main mapping problems. Base scope decisions on what the repo already does, and mark anything beyond that as proposed.

- **Work items (ADO Boards to Jira):** types, states, fields, area/iteration to components/sprints/labels, links, comments, attachments, history, users.
- **Wiki (ADO Wiki to Confluence):** page tree, Markdown to Confluence storage format, attachments, links between pages and to work items.
- **Repos (ADO Repos to GitLab):** git mirror (branches, tags), plus metadata such as branch policies, which GitLab handles differently.
- **Pipelines (ADO Pipelines to GitLab CI):** YAML translation is lossy. Say whether the tool translates, generates a starting point, or only inventories. Include variable groups/secrets and service connections here if relevant, noting that secret values generally cannot be read back from ADO.
- **Artifacts (ADO Artifacts to GitLab package/container registry):** feed types (npm, NuGet, Maven, container, universal), versions, retention.
- **Test plans (ADO Test Plans to GitLab):** flag the gaps. GitLab has no direct Test Plans equivalent (it has test reports in CI and, in some tiers, test cases). Propose options and list this as an open question.
- **Variable groups/secrets and service connections:** decide whether they are their own domain or part of pipelines, and explain.

### 2.5 Cross-cutting requirements

- **Dry-run:** no writes to any target; report what would be created/updated. Fix the `skipped` vs dry-run ambiguity.
- **Idempotency and resume:** persistent source-to-target **ID mapping** per domain, keyed by source system, domain, and source id. Evaluate reusing or adapting the `MigrationJournal` from `origin/copilot/implement-id-mapping-system` (atomic writes, idempotent adds, conflict detection), and note that it currently assumes numeric IDs, while Jira keys and GitLab paths are strings.
- **Error handling and reporting:** per-item results, continue-on-error policy, a JSON report per run (follow the `bulk-updater` report pattern), exit codes, retry/backoff for 429/5xx using `withRetry`.
- **Logging:** pino, structured, named child loggers, no secrets.
- **CLI:** how `migrate`, `validate`, and `dry-run` change; whether to add commands such as `plugins list` or `journal inspect`; what happens to `bulk-update`.
- **Testing strategy:** contract test suite that every adapter of a given domain/role must pass; recorded fixtures or mocked `fetch` per system (the ADO client already accepts `fetchFn`); config validation tests for valid and invalid pairs; backwards-compatibility tests with the current v1 config; orchestrator tests with fake adapters. No live network in CI.

### 2.6 Environment constraints

- The targets are on the **Army network**. They may be **self-hosted Jira / Confluence / GitLab (Data Center or Server)** rather than Cloud, and the APIs differ (e.g. Jira DC REST v2 with PAT vs Jira Cloud v3 with email + API token and Atlassian Document Format; Confluence DC vs Cloud; GitLab self-managed versions). The spec must say how adapters detect or configure the deployment type and which API versions they target. Do not assume which one the Army runs; list it as an open question.
- Expect **HTTP(S) proxies** and **custom/internal CA certificates**. Design configurable proxy and CA trust (e.g. standard env vars such as `HTTPS_PROXY`, `NO_PROXY`, `NODE_EXTRA_CA_CERTS`), and never disable TLS verification by default.
- **No outbound internet** can be assumed at runtime: no runtime downloads, telemetry, or CDN calls. Installs must work from an internal npm registry or vendored packages.
- The source is **Azure DevOps commercial cloud** (`dev.azure.com`), which may be reachable only through an approved egress path. Note this as an assumption to confirm.
- **Army Teams cannot be used for notifications.** Do not design Teams webhooks. Reporting is files/logs; any other notification channel is an open question.

### 2.7 Backwards compatibility and migration path

- Existing v1 configs (`migration-config.json.example`, `test-fixtures/sample-config.json`) must keep working, or there must be a clear, documented conversion. In v1, `source` and `target` are **objects**; in the new shape they are **system-name strings inside each domain**. Explain how the loader tells the two apart (e.g. by `version` or by type of `source`).
- Existing ADO-to-ADO behavior must be preserved as the default when no domain/system selection is given.
- Say how `WorkItemMigrator` is refactored into an orchestrator plus ADO source/target adapters without breaking current behavior, and how `bulk-update` fits (it is ADO-only and in-place).

### 2.8 Phased implementation plan

Give ordered phases with concrete files/packages touched, deliverables, and exit criteria per phase. Suggested shape: (1) canonical models + adapter interfaces + registry, (2) config v2 + compatibility, (3) wrap ADO as source and target adapters and keep ADO-to-ADO working, (4) ID mapping/journal + idempotency + reports, (5) Jira work-items target, (6) Confluence wiki, (7) GitLab repos/pipelines/artifacts/tests, (8) hardening for proxy/CA/air-gap. Adjust as the repo warrants.

### 2.9 Open questions and assumptions

- List every assumption explicitly, labeled **Assumption**.
- List open questions for Nathan (e.g. Jira/Confluence/GitLab deployment type and versions, reachability of `dev.azure.com` from the Army network, proxy/CA details, whether pipeline translation is in scope, what to do for test plans, user identity mapping between systems, whether the journal branch should be merged first).
- **Do not invent facts** about the repo, the Army environment, or API behavior you have not verified. If unsure, mark it as an assumption or open question.

## Required SPEC.md structure

1. Title, status, and the repo commit the spec was written against
2. Summary
3. Goals and non-goals
4. Current state (verified, with file paths) and known limitations
5. Proposed architecture overview (with a diagram in text or Mermaid)
6. Domains, systems, and naming
7. Plugin interfaces, registry, and capability declarations
8. Canonical models per domain
9. Configuration schema (with full examples, including the `"source": "Azure DevOps Cloud", "target": "Jira"` style) and validation rules
10. Credentials and secrets handling
11. Domain-by-domain migration design (work items, wiki, repos, pipelines, artifacts, test plans, variable groups/service connections)
12. Orchestration: dry-run, idempotency/resume, ID mapping, errors, reporting, logging
13. CLI changes
14. Environment constraints (Army network, self-hosted vs Cloud APIs, proxy, custom CA, air-gap, no Teams)
15. Backwards compatibility and migration path
16. Testing strategy
17. Phased implementation plan
18. Risks
19. Assumptions
20. Open questions

## Acceptance criteria for a good spec

- Every claim about the current code cites a real file path, and you checked it.
- A developer could start phase 1 from the spec without re-deciding the core design.
- Interface sketches, schema, and config examples are consistent with each other and with the repo's TypeScript conventions (strict types, no `any`, Zod).
- Per-domain source/target selection works in the examples exactly as Nathan described: `"source": "Azure DevOps Cloud", "target": "Jira"` for work items, and the matching pairs for the other domains.
- Invalid combinations are specified with the errors they produce.
- Existing v1 config behavior is preserved or has a documented conversion.
- Army network constraints are reflected in the design, not just listed.
- Gaps (especially test plans and pipeline translation) are stated honestly.
- Assumptions and open questions are separated from decisions.
- Output is `SPEC.md` only.
