# clothed-stability

A Node.js CLI tool for migrating Azure DevOps projects between organizations — built as a production-quality TypeScript monorepo.

---

> **Installing on a locked-down or air-gapped network, or running a dry run?** Start with
> **[docs/RUNNING.md](docs/RUNNING.md)**: prerequisites, offline install, configuration and
> credentials, the `preflight` connectivity check, the dry run, where the reports go and how
> to read them, and a connectivity troubleshooting table.

---

## Repository Structure

```
/packages
  /core          – shared domain types, config schema, config loader (Zod)
  /ado-client    – Azure DevOps REST API wrapper (all ADO calls live here)
  /migrators     – migration implementations (work items; more to come)
  /bulk-updater  – in-place bulk edits of work items (plan/execute/report)
  /cli           – CLI entrypoint (migrate / validate / preflight / dry-run / bulk-update / plugins / journal)
  /utils         – shared utilities: logging (pino), retry/throttle, concurrency

/test-fixtures   – sample JSON data for tests
/docs            – architecture and planning docs
/.github
  /workflows     – CI (install → build → typecheck → lint → format → test)
```

---

## Tech Stack

| Concern     | Library / Tool             |
| ----------- | -------------------------- |
| Language    | TypeScript (strict mode)   |
| Runtime     | Node.js ≥ 20               |
| Package mgr | pnpm workspaces            |
| Testing     | Vitest                     |
| Schema      | Zod                        |
| Logging     | pino                       |
| CLI         | Commander                  |
| Linting     | ESLint (typescript-eslint) |
| Formatting  | Prettier                   |

---

## Getting Started

### Prerequisites

- Node.js ≥ 20
- pnpm ≥ 10 — the exact version is pinned in `packageManager`, so Corepack or
  pnpm itself will select it automatically

### Install Dependencies

```bash
pnpm install
```

### Build All Packages

```bash
pnpm build
```

### Run Tests

```bash
pnpm test
```

### Lint

```bash
pnpm lint
```

### Typecheck (includes test files)

```bash
pnpm typecheck
```

### Formatting

```bash
pnpm format:check   # verify
pnpm format         # rewrite
```

CI runs build, typecheck, lint, format check, and tests. `pnpm test` builds
first, because each package's tests import its siblings by package name and
those resolve to `dist/`.

### Run the CLI

```bash
pnpm cli --help
# or after building:
node packages/cli/dist/index.js --help
```

Top-level help (every command also has its own `--help` with options, defaults and
examples):

```
Usage: ado-migrate [options] [command]

Azure DevOps migration tool

Options:
  -V, --version          output the version number
  -h, --help             display help for command

Commands:
  migrate [options]      Run the configured migration from each source system to
                         its target. Use --dry-run to preview it first: the
                         preview reads the source and checks the target but
                         writes nothing.
  validate [options]     Validate a migration config file without running a
                         migration: config shape, credential references, and
                         (unless --offline) a live connection check on each
                         Azure DevOps system. For a connectivity check of every
                         system, including Jira, use "preflight".
  preflight [options]    Check that this host can reach and authenticate to
                         every configured system, and read what the migration
                         needs. Read-only: nothing is extracted or written.
  dry-run [options]      Preview a migration without writing anything (alias for
                         "migrate --dry-run"). Checks connectivity and
                         credentials, reads the source, and reports what it
                         found and what it would create in the target.
  bulk-update [options]  Bulk update work items in place within one Azure DevOps
                         project (no cross-project copy). This is a separate
                         tool from migrate: it reads the "source" connection of
                         a version 1 config and edits that project. Always try
                         --dry-run first.
  plugins                Inspect the adapters compiled into this build (adapters
                         are not loaded at runtime, so this is the only way to
                         see what a given install supports)
  journal                Inspect the source-to-target ID mapping journal that
                         live runs append to. A dry run never writes to it.
  help [command]         display help for command

Typical order on a new network:
  1. ado-migrate plugins list                         what this build supports
  2. ado-migrate validate -c config.json --offline    config and credentials, no network
  3. ado-migrate preflight -c config.json             reach and authenticate to every system
  4. ado-migrate dry-run -c config.json --limit 50    smoke test the read path
  5. ado-migrate dry-run -c config.json               full preview; nothing is written
  6. ado-migrate migrate -c config.json               the real run

Run "ado-migrate <command> --help" for a command's options and examples.
Full guide: docs/RUNNING.md

```

`dry-run` is a documented alias for `migrate --dry-run`, so there is exactly one
execution path.

---

## Configuration

Commands accept a `-c / --config` option pointing to a JSON file.  
See [`test-fixtures/sample-config.json`](test-fixtures/sample-config.json) for the expected shape.

```json
{
  "source": {
    "organizationUrl": "https://dev.azure.com/source-org",
    "project": "SourceProject",
    "auth": {
      "type": "pat",
      "tokenEnvVar": "ADO_SOURCE_PAT"
    }
  },
  "target": {
    "organizationUrl": "https://dev.azure.com/target-org",
    "project": "TargetProject",
    "auth": {
      "type": "pat",
      "tokenEnvVar": "ADO_TARGET_PAT"
    }
  },
  "execution": {
    "dryRun": false,
    "logLevel": "info",
    "concurrency": 2
  }
}
```

### Configuration version 2

Version 2 defines connection settings once per **system** and has each **domain**
name a source and a target. This is what lets one run move work items to Jira,
the wiki to Confluence and repos to GitLab:

```json
{
  "version": 2,
  "systems": {
    "Azure DevOps Cloud": {
      "baseUrl": "https://dev.azure.com/your-org",
      "project": "AIE",
      "auth": { "type": "pat", "tokenEnvVar": "ADO_SOURCE_PAT" }
    },
    "Jira": {
      "baseUrl": "https://jira.example.army.mil",
      "deployment": "datacenter",
      "projectKey": "AIE",
      "auth": { "type": "bearer", "tokenEnvVar": "JIRA_TOKEN" }
    }
  },
  "domains": {
    "workItems": { "source": "Azure DevOps Cloud", "target": "Jira" }
  },
  "execution": { "dryRun": true, "logLevel": "info", "concurrency": 2 }
}
```

- A system **name** is a free-form instance label. `kind` is inferred when the
  name is one of `Azure DevOps Cloud`, `Azure DevOps Server`, `Jira`,
  `Confluence`, `GitLab`, and is **required** otherwise — which is how two Azure
  DevOps organizations are expressed as two systems.
- `auth` always references a secret: `tokenEnvVar` **or** `tokenFile`, never a
  literal token. Accepted types are `pat` (Azure DevOps), `bearer` (Jira /
  Confluence Data Center), `basic` (Jira / Confluence Cloud) and `private-token`
  (GitLab); the wrong scheme for a kind is rejected at load time.
- **Version 1 configs keep working unchanged.** They are converted in memory on
  every load and never rewritten, producing exactly one domain, `workItems`, with
  the same behaviour as before.

> `migrate` and `bulk-update` still accept version 1 only, and say so clearly if
> handed a v2 file. They move onto the new loader with the orchestrator.

---

## Running a migration

```bash
ado-migrate migrate   -c migration-config.json
ado-migrate dry-run   -c migration-config.json          # alias for --dry-run
ado-migrate migrate   -c migration-config.json --domain workItems
ado-migrate migrate   -c migration-config.json --report ./output/run.json
```

Every run writes a **JSON report** (default `./output/migration-report.json`; a dry run
defaults to `./output/dry-run-report.json`) recording per-item outcomes, a per-type
inventory, capability gaps, fidelity losses and any manual follow-up, plus a readable
summary and two CSVs beside it. For a one-way migration the live report is the only
record there will be.

**A dry run writes nothing.** The guarantee is enforced twice: each adapter
honours the dry-run flag, *and* the injected `fetch` refuses any non-GET/HEAD
request for the duration. (The one exception is on the **source** only: the
read-only WIQL query `POST …/_apis/wit/wiql` that lists work item ids. The target's
guard has no exceptions.) Dry-run items are reported as `would-create` /
`would-update`, never as `skipped` — a preview and a skip are different things.
A dry run also never writes the ID-mapping journal.

### Checking connectivity first

```bash
ado-migrate preflight -c migration-config.json            # every system: credential, network, auth, scope
ado-migrate dry-run   -c migration-config.json --limit 50 # smoke test the read path
ado-migrate dry-run   -c migration-config.json            # full preview
```

`preflight` is read-only, checks every system even if one fails, prints a PASS/FAIL table,
writes `output/preflight-report.json`/`.txt`, and exits `3` if anything failed.

### What a run writes

| File (next to the report path)            | Contents                                                      |
| ----------------------------------------- | ------------------------------------------------------------- |
| `<name>.json`                             | Complete record, one entry per item                           |
| `<name>.summary.txt`                      | Readable summary: counts by type and state, content lost      |
| `<name>.inventory.csv`                    | One row per item type: counts per status, comments, attachments, links |
| `<name>.items.csv`                        | One row per item with its type, state, status and warnings    |

The default `<name>` is `output/migration-report` for a live run and
`output/dry-run-report` for a dry run, so a preview never overwrites the record of a
live run. `--limit <n>` (dry run only) stops after n items per domain for a smoke test.
See [docs/RUNNING.md](docs/RUNNING.md#8-outputs-and-how-to-read-them) for how to read them.

Exit codes: `0` success, `1` one or more items failed (or an unexpected error),
`2` config invalid, `3` preflight failed (credentials, connectivity, or a capability
gap under `onCapabilityGap: "fail"`).

### Migrating work items to Jira

The target is **Jira Data Center** (REST v2, PAT as a bearer token). Jira Cloud is
not implemented: it needs REST v3, Atlassian Document Format and `accountId`
identities, and a `deployment: "cloud"` connection is refused at preflight rather
than half-working.

Type and status mapping is per domain:

```json
"domains": {
  "workItems": {
    "source": "Azure DevOps Cloud",
    "target": "Jira",
    "mapping": {
      "types":  { "User Story": "Story", "Bug": "Bug", "Task": "Sub-task", "Feature": "Epic" },
      "states": { "New": "To Do", "Active": "In Progress", "Closed": "Closed" },
      "areaPathStrategy": "component",
      "iterationPathStrategy": "label",
      "users": { "alice@example.mil": "alice" }
    }
  }
}
```

#### What is extracted from Azure DevOps

Work items carry their title, type, state, description, tags, assignee,
area/iteration paths, custom fields, **parent relationship, links, attachments and
comments**. Relations arrive with the work item itself (`$expand=all`), so links
and attachments cost no extra requests; comments need one request per item and
are skipped when `System.CommentCount` is 0.

Attachment *content* is not downloaded during extraction — only the source URL is
recorded, so bytes stream at load time rather than buffering thousands of files.

Revision history is **not** extracted: no target can recreate a changelog, so
there is no consumer for it.

#### What is written to Jira

Issues with their type, status, description, labels, components, assignee and
custom fields — plus **comments, attachments and issue links**.

Links are created in a **second pass**, after every issue exists: a link's target
may not have been migrated when its source was, so resolving inline would drop
every forward reference. The pass resolves each target through the ID-mapping
journal.

What is still lost, and reported per run rather than silently:

| Content | Why |
|---|---|
| Revision history | Jira's changelog is system-generated and cannot be recreated |
| Commits, pull requests, builds, branches | No Jira equivalent |
| Hierarchy beyond three levels | Jira models parent/child as a field over three levels; ADO allows more |
| Comment authorship | Jira attributes comments to the migrating account, so the original author and date are prefixed into the body |
| Attachments over 10 MB | Jira Data Center's default limit; skipped with a report entry rather than failing the item |

**Jira cannot create an issue in an arbitrary status.** Each issue is created in
its workflow's initial status and then transitioned. A status the workflow cannot
reach is a hard error naming the statuses it *can* reach — add an
"all statuses to X" global transition, or import under a temporary migration
workflow scheme.

An unmapped type or state **stops the run by default** (`onUnmappedType`,
`onUnmappedState`). Inventing an issue type would land on thousands of issues
before anyone noticed; set either to `"warn"` to migrate the rest and have the
gap reported instead.

---

### Re-running is safe

Every live run records a source-to-target **ID mapping journal** (default
`./output/migration-journal.jsonl`). On a later run, an item whose mapping is
known and whose content is unchanged is reported `unchanged` and the target is
not called at all.

```bash
ado-migrate journal inspect
ado-migrate journal inspect --domain workItems --list
ado-migrate journal inspect --source-system "Azure DevOps Cloud"
```

- **Running twice creates nothing the second time.**
- **An interrupted run resumes.** Each mapping is appended as it happens, so a
  killed process keeps everything it had already written; a truncated final line
  is tolerated on reload, since that is exactly what a kill leaves behind.
- **A dry run writes nothing to the journal**, so a preview never makes the next
  live run skip work it did not do.
- Changed source content produces an `updated` rather than a duplicate.

---

## Inspecting a build

```bash
ado-migrate plugins list          # adapters compiled into this build
ado-migrate plugins list --json
```

Adapters are compiled in, not loaded at runtime, so an air-gapped host has no
other way to see what a build supports. Config validation errors point here by
name.

---

## Validating a config

```bash
ado-migrate validate -c migration-config.json
ado-migrate validate -c migration-config.json --offline
```

`validate` works on either config version and on systems of any kind. It runs
three stages in increasing order of cost:

1. **Config shape and semantics** — unknown system names, a system used for a
   domain it cannot serve, missing per-kind settings, a source equal to its
   target. Every message names the path and the allowed values.
2. **Credential references** — every `tokenEnvVar` is set and every `tokenFile`
   is readable. Problems are collected and reported together, so four missing
   variables are reported once rather than four runs apart. Only the credential's
   *source* is ever logged, never its value.
3. **Live connections** — skipped entirely with `--offline`.


---

## Bulk Update

The `bulk-update` command updates existing work items **in place** within a single Azure DevOps project — no cross-project copying involved.

### Purpose and Use Cases

- Bulk-set a field across many work items (e.g., set priority, assign owner)
- Add or remove tags across a query result
- Clear stale fields
- Tag a set of items with a marker after a process runs

### Spec File

Create a JSON spec file describing what to select and what to change:

```json
{
  "project": "MyProject",
  "selection": {
    "ids": [101, 102, 103],
    "wiql": "SELECT [System.Id] FROM WorkItems WHERE [System.State] = 'Active'"
  },
  "operations": {
    "setFields": {
      "System.Priority": 2
    },
    "clearFields": ["System.Description"],
    "addTags": ["reviewed"],
    "removeTags": ["pending-review"]
  },
  "options": {
    "dryRun": true,
    "skipClosedItems": true,
    "continueOnError": true,
    "batchSize": 25,
    "markerTag": "bulk-updated-2024"
  }
}
```

**Selection:** Provide `ids`, `wiql`, or both. When both are provided their results are **unioned** (de-duplicated).

**Operations:** At least one operation must be specified. Supported operations:

| Operation     | Description                                                 |
| ------------- | ----------------------------------------------------------- |
| `setFields`   | Set field values (only if the current value differs)        |
| `clearFields` | Set fields to `null` (only if currently non-null)           |
| `addTags`     | Add tags (skipped if tag already present, case-insensitive) |
| `removeTags`  | Remove tags (skipped if tag not present, case-insensitive)  |

Field keys are ADO **reference names** (`System.Description`,
`Microsoft.VSTS.Common.Priority`, `Custom.Workaround`). They are compared
against the raw field bag carried on `AdoWorkItem`, so no-op detection works
for any field the API returns, custom fields included.

### Safety Notes

- **`dryRun` defaults to `true`** — you must explicitly set `"dryRun": false` in your spec or omit `--dry-run` to run live.
- Closed items (`Closed`, `Done`, `Removed`, `Resolved`) are skipped by default. Set `"skipClosedItems": false` to override.
- `continueOnError: true` (default) means failures on individual items are recorded without aborting the run.
- A report JSON is written after every run (default: `./bulk-update-report.json`).

### Dry Run (safe preview)

```bash
node packages/cli/dist/index.js bulk-update \
  -c migration-config.json \
  -s bulk-update-spec.json \
  --dry-run
```

### Live Execution

```bash
node packages/cli/dist/index.js bulk-update \
  -c migration-config.json \
  -s bulk-update-spec.json
```

### Additional CLI Options

```
-c, --config <path>    Migration config (org URL + auth)
-s, --spec <path>      Bulk update spec JSON
--dry-run              Force dry-run (overrides spec)
--limit <n>            Max items to process
--ids <ids>            Comma-separated ID override (e.g. "1,2,3")
--query <wiql>         WIQL query override
--report <path>        Report output path (default: ./bulk-update-report.json)
```

### Known Limitations

- No relation/link updates
- No attachment handling
- Single-project only (no cross-project updates)
- Tags are stored as a semicolon-delimited string; ordering may change after update
- `batchSize` is applied as a **concurrency limit**, not a request batch size
- A dry-run report counts previewed items under `totalUpdated`; nothing is written

---

## Architecture

See [`docs/architecture.md`](docs/architecture.md) for the full system design, dependency graph, and future migration flow.

---

## Development

### Adding a New Package

1. Create `/packages/<name>/` with a `package.json`, `tsconfig.json`, and `src/index.ts`
2. Add it to `pnpm-workspace.yaml` (already covered by `packages/*`)
3. Depend on it from other packages using `"@clothed-stability/<name>": "workspace:*"`

### Coding Standards

- No `any` types — enforced by ESLint
- Explicit return types on all exported functions
- All API calls must go through `@clothed-stability/ado-client`
- No business logic in the `cli` package
- Use dependency injection where practical — depend on `IAdoClient`, not `AdoClient`
- Never log a whole config object; log an explicit, redacted projection
