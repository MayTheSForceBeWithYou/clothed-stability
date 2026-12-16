# Running clothed-stability

This guide covers installing the tool on a host that may have no internet access (for
example an Army network), configuring it, proving it can reach the source and target
systems, and previewing a migration with a **dry run** before anything is written.

The commands and outputs below were exercised against a fake Azure DevOps server on a
loopback address; no real source or target was contacted while writing it. Figures in the
example outputs are illustrative. The first run on the real network is
what proves your environment, which is why the steps are ordered to fail early and
cheaply.

- [1. What the tool does](#1-what-the-tool-does)
- [2. Prerequisites](#2-prerequisites)
- [3. Installing](#3-installing)
- [4. Configuration and credentials](#4-configuration-and-credentials)
- [5. Commands](#5-commands)
- [6. The first run on a new network](#6-the-first-run-on-a-new-network)
- [7. The dry run in detail](#7-the-dry-run-in-detail)
- [8. Outputs and how to read them](#8-outputs-and-how-to-read-them)
- [9. Troubleshooting connectivity](#9-troubleshooting-connectivity)
- [10. Pre-install checklist](#10-pre-install-checklist)

---

## 1. What the tool does

`ado-migrate` reads work items from a **source** system and writes them to a **target**
system. In this build:

| Role   | Supported systems                                                          |
| ------ | -------------------------------------------------------------------------- |
| Source | Azure DevOps **Cloud** (work items)                                        |
| Target | Azure DevOps **Cloud**, or **Jira Data Center** (work items, REST v2)      |

Azure DevOps **Server** (on-premises) and Jira **Cloud** are *not* implemented in this
build. Run `ado-migrate plugins list` on the install to see exactly what it supports;
adapters are compiled in and nothing is loaded at runtime.

The Azure DevOps **target** currently writes the core work item fields only; comments,
attachments, links and hierarchy are reported as capability gaps. The Jira target writes comments,
attachments and issue links as well. A dry run lists the gaps for your pairing.

The tool contacts **only** the `baseUrl` / `organizationUrl` of the systems named in your
config. It has no telemetry, update check or other outbound calls.

---

## 2. Prerequisites

**To run the tool**

- **Node.js 20 or newer** on the host. (Node 24+ or 22.21+ is recommended on a network
  that requires an HTTP proxy; see [9.3](#93-proxies-and-tls-inspection).)
- HTTPS (port 443) from that host to each system's URL, directly or through a proxy.
- A credential for each system (see [section 4](#4-configuration-and-credentials)).

**To build the tool** (done once, on a machine with internet access; not needed on the
target host if you copy a pre-built tree, see [3.2](#32-offline--air-gapped-install))

- Node.js 20+, and pnpm 10+. The exact pnpm version is pinned in `package.json`
  (`packageManager`), so Corepack or pnpm selects it automatically.
- Access to an npm registry, for `pnpm install`.

**Permissions the credentials need**

| System                | Credential           | Needed for a dry run                                            | Additionally needed for a live run     |
| --------------------- | -------------------- | --------------------------------------------------------------- | -------------------------------------- |
| Azure DevOps (source) | Personal access token | *Project and Team: Read*, *Work Items: Read*                    | (same)                                 |
| Azure DevOps (target) | Personal access token | *Project and Team: Read*                                        | *Work Items: Read & Write*             |
| Jira Data Center      | Personal access token (sent as a bearer token) | Browse Projects on the target project   | Typically: Create Issues, Edit Issues, Transition Issues, Add Comments, Create Attachments, Link Issues |

A dry run never calls a write endpoint, so it **cannot** tell you whether the target
credential is allowed to write. Verify that separately before the live run.

---

## 3. Installing

### 3.1 Online install

```bash
git clone <repository-url> clothed-stability
cd clothed-stability
pnpm install --frozen-lockfile
pnpm build
node packages/cli/dist/index.js --help
```

Optionally make the command available as `ado-migrate` with a one-line wrapper (a plain
symlink to `index.js` would not be executable):

```bash
printf '#!/bin/sh\nexec node %s/packages/cli/dist/index.js "$@"\n' "$(pwd)" > ~/bin/ado-migrate
chmod +x ~/bin/ado-migrate          # ~/bin must be on PATH
```

(The examples below write `ado-migrate`; substitute `node packages/cli/dist/index.js` if you
did not create the link.)

### 3.2 Offline / air-gapped install

The runtime needs no network access. The only step that needs the internet is
`pnpm install`, so do that on a connected **build machine** and carry the finished tree
across.

On the build machine (**same operating system, CPU architecture and Node.js major
version as the target host**):

```bash
git clone <repository-url> clothed-stability
cd clothed-stability
pnpm install --frozen-lockfile
pnpm build

# Verify the build before you carry it anywhere.
pnpm test
node packages/cli/dist/index.js plugins list

# Package everything except git history and any run output.
cd ..
tar --exclude=.git --exclude='*/output' -czf clothed-stability.tgz clothed-stability
sha256sum clothed-stability.tgz > clothed-stability.tgz.sha256
```

Move `clothed-stability.tgz` and its `.sha256` file across your approved transfer path.

On the target host:

```bash
sha256sum -c clothed-stability.tgz.sha256
tar -xzf clothed-stability.tgz
cd clothed-stability
node packages/cli/dist/index.js --version
node packages/cli/dist/index.js plugins list      # should list the azure-devops-cloud and jira adapters
```

Notes:

- **Use `tar`, not a ZIP tool.** `node_modules` is made of symbolic links that point at
  sibling packages; `tar` keeps them and the extracted tree can be moved to any path. A
  ZIP made on Windows commonly loses them and the tool then fails with
  `Cannot find package`. If the target is Windows, build on Windows (or in WSL) and move
  the tree with `tar`, which Windows 10+ ships.
- The archive is about 20 MB and includes development dependencies. That is deliberate:
  it lets you run `pnpm test` on the host if you need to.
- Nothing is downloaded when the tool runs. It does not need `pnpm` on the target host,
  only `node`.
- If the target's Node.js is a different major version from the build machine's, the
  tool will normally still run (it uses no native add-ons), but rebuild on a matching
  version if anything behaves oddly.
- To update, repeat the build-and-carry steps with a new archive and replace the tree.
  Your config file and `output/` directory live outside the tree if you keep them there
  (recommended: a separate working directory, see below).

**Recommended layout on the host**

```text
/opt/clothed-stability/            the extracted tree (read-only is fine)
/srv/migration/                    your working directory: run commands from here
    migration-config.json          your config (never commit it; it is git-ignored)
    output/                        reports, logs and the journal land here
```

Relative paths in the config (`./output/...`) and in the options below are resolved from
the directory you run the command in.

---

## 4. Configuration and credentials

Commands take `-c, --config <path>` pointing at a JSON file. A complete, copyable example
for each style is in the repository: `migration-config.json.example` (version 1) and
`migration-config.v2.example.json` (version 2).

### 4.1 Version 2 config (any source and target kind)

```json
{
  "version": 2,
  "systems": {
    "Azure DevOps Cloud": {
      "baseUrl": "https://dev.azure.com/YOUR_ORG",
      "project": "YOUR_SOURCE_PROJECT",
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
    "workItems": {
      "source": "Azure DevOps Cloud",
      "target": "Jira",
      "mapping": {
        "types": { "User Story": "Story", "Bug": "Bug", "Task": "Task", "Feature": "Epic" },
        "states": { "New": "To Do", "Active": "In Progress", "Closed": "Done" }
      }
    }
  },
  "execution": { "dryRun": true, "logLevel": "info", "concurrency": 2 }
}
```

- A system's **name** is a free-form label. The kind is inferred when the name is exactly
  `Azure DevOps Cloud`, `Azure DevOps Server`, `Jira`, `Confluence` or `GitLab`; for any other
  name add `"kind": "azure-devops-cloud"` (or the relevant kind). Two Azure DevOps
  organizations are written as two systems with their own names and kinds.
- Jira mapping (`types`, `states`, `users`, `areaPathStrategy`, `iterationPathStrategy`,
  `onUnmappedType`, `onUnmappedState`) is described in the README under *Migrating work
  items to Jira*. `preflight` checks that every mapped Jira issue type exists in the
  target project.

### 4.2 Version 1 config (Azure DevOps to Azure DevOps)

```json
{
  "source": {
    "organizationUrl": "https://dev.azure.com/YOUR_SOURCE_ORG",
    "project": "YOUR_SOURCE_PROJECT",
    "auth": { "type": "pat", "tokenEnvVar": "ADO_SOURCE_PAT" }
  },
  "target": {
    "organizationUrl": "https://dev.azure.com/YOUR_TARGET_ORG",
    "project": "YOUR_TARGET_PROJECT",
    "auth": { "type": "pat", "tokenEnvVar": "ADO_TARGET_PAT" }
  },
  "execution": { "dryRun": false, "logLevel": "info", "concurrency": 2 }
}
```

### 4.3 Credentials

A config **never contains a token**; there is no field that accepts one. Each `auth` block
names where to find it, with exactly one of:

| Field          | Meaning                                                                  |
| -------------- | ------------------------------------------------------------------------ |
| `tokenEnvVar`  | Name of an environment variable holding the token                        |
| `tokenFile`    | Path to a file holding the token (trailing newline is trimmed)           |

```bash
# environment variable
export ADO_SOURCE_PAT='...'      # avoid putting it on a command line that lands in shell history
# or a file readable only by you
( umask 077; mkdir -p ~/secrets; printf '%s' '...' > ~/secrets/ado_source_pat )
```

`auth.type` must match the system: `pat` for Azure DevOps, `bearer` for Jira Data Center,
`basic` (with a `username`) for Jira/Confluence Cloud, `private-token` for GitLab.
Reports and logs show only the credential's *source* (for example `env:ADO_SOURCE_PAT`),
never its value.

### 4.4 The `execution` block

| Key                | Default                              | Meaning                                                                                      |
| ------------------ | ------------------------------------ | -------------------------------------------------------------------------------------------- |
| `dryRun`           | `false`                              | `true` makes every `migrate` run a preview, exactly as if `--dry-run` were passed             |
| `logLevel`         | `info`                               | `trace`, `debug`, `info`, `warn`, `error`, `fatal`                                         |
| `concurrency`      | `1`                                  | Items processed in parallel, 1 to 10. Keep low on a shared or rate-limited server            |
| `continueOnError`  | `true`                               | `false` stops the run at the first failed item                                               |
| `onCapabilityGap`  | `warn`                               | `fail` aborts (exit 3) when the target cannot represent something the source has            |
| `journalPath`      | `./output/migration-journal.jsonl`   | Source-to-target ID map written by **live** runs only                                        |
| `reportPath`       | `./output/migration-report.json`     | Where a **live** run writes its report (a dry run uses its own default, see [8](#8-outputs-and-how-to-read-them)) |

---

## 5. Commands

Every command has full `--help`:

```bash
ado-migrate --help
ado-migrate <command> --help
ado-migrate <command> <subcommand> --help     # plugins list, journal inspect
```

| Command                   | Purpose                                                                                      | Writes to a system? |
| ------------------------- | -------------------------------------------------------------------------------------------- | ------------------- |
| `plugins list`            | Show the adapters compiled into this build                                                   | No                  |
| `validate`                | Check config shape, credential references and (Azure DevOps only) a live connection           | No                  |
| `preflight`               | **Connectivity and credential check for every system**; read-only; writes a pass/fail report | No                  |
| `dry-run`                 | Full preview: reads the source, reports what would be created. Alias for `migrate --dry-run` | **No**              |
| `migrate`                 | The real migration. Add `--dry-run` for a preview                                             | Yes (target)        |
| `journal inspect`         | Summarise the ID-mapping journal that live runs leave behind                                 | No                  |
| `bulk-update`             | Edit work items **in place** in one Azure DevOps project from a spec file. Separate from migrate | Yes (the project)   |

### Options

**`preflight`**: `-c, --config <path>` (required) · `--domain <name>` (repeatable) · `--request-timeout <seconds>` (default 30; 0 = none) · `--report <path>` (default `./output/preflight-report.json`)

**`dry-run`** and **`migrate --dry-run`**: `-c, --config <path>` (required) · `--domain <name>` (repeatable) · `--limit <n>` (stop after n items per domain) · `--request-timeout <seconds>` (default 120; 0 = none) · `--report <path>` (default `./output/dry-run-report.json`)

**`migrate`** additionally: `--dry-run` · `--since <iso8601>` (only items changed since; **the Azure DevOps source in this build does not support incremental extraction, so this exits 3 with an explanation**) · `--report <path>` (default `execution.reportPath`). `--limit` is accepted **only** with `--dry-run`; a capped live run would leave the target looking complete when it is not.

**`validate`**: `-c, --config <path>` (required) · `--offline` (no network calls)

**`plugins list`**: `--json`

**`journal inspect`**: `-f, --file <path>` · `--domain <name>` · `--source-system <name>` · `--list`

**`bulk-update`**: `-c, --config <path>` and `-s, --spec <path>` (required) · `--dry-run` · `--limit <n>` · `--ids <ids>` · `--query <wiql>` · `--report <path>`. Unlike `migrate`, its dry run skips updates inside the tool but is not additionally blocked at the HTTP layer; review the spec before a live run.

### Exit codes

Scripts and pipelines can rely on these for `migrate`, `dry-run` and `preflight`:

| Code | Meaning                                                                                                   |
| ---- | --------------------------------------------------------------------------------------------------------- |
| `0`  | Success (`preflight`: every check passed)                                                                 |
| `1`  | One or more items failed, or an unexpected error such as a network failure part-way through a run         |
| `2`  | The config file or an option is invalid                                                                   |
| `3`  | Preflight failed: a credential is missing, a system is unreachable or rejected the credential, or a capability gap exists with `onCapabilityGap: "fail"` |

---

## 6. The first run on a new network

Work through these in order. Each stage costs more than the one before, so a problem is
found at the cheapest stage that can show it. Run them from your working directory.

```bash
# 1. Is this the build you expect?
ado-migrate plugins list

# 2. Is the config valid and are the credentials present? (no network)
ado-migrate validate -c migration-config.json --offline

# 3. Can this host reach and authenticate to every system? (read-only, seconds)
ado-migrate preflight -c migration-config.json

# 4. Smoke test the read path on a small sample.
ado-migrate dry-run -c migration-config.json --limit 50

# 5. Full preview. Keep the log.
ado-migrate dry-run -c migration-config.json 2>&1 | tee dry-run.log
```

Stop at the first stage that fails and use [section 9](#9-troubleshooting-connectivity).
**Stage 3 answers "is connectivity successful?"**, and stage 5 answers "what would it
migrate, and what would it create in the target?".

### What `preflight` checks

For each system in each selected domain, independently (a failure on one does not stop
the others, so one run lists every problem):

1. **Credential**: the variable or file named in the config resolves to a non-empty token.
2. **Network**: the host answers over HTTPS, honouring proxy and CA settings.
3. **Authentication**: the credential is accepted.
4. **Scope**:
   - *Azure DevOps source*: the project exists and one work item id can be read. A
     reachable organization with a wrong project name or a token lacking *Work Items:
     Read* fails here, not later. A readable but empty project passes with a warning.
   - *Azure DevOps target*: the organization answers and the credential is accepted.
   - *Jira target*: the server reports Data Center, the project exists, and **every mapped
     issue type exists in it**.

It prints a table and writes `./output/preflight-report.json` and `.txt`:

```text
Preflight: PASS (2 passed, 0 failed)
All checks are read-only; nothing was written to any system.

[PASS] workItems source: Azure DevOps Cloud (azure-devops-cloud) https://dev.azure.com/YOUR_ORG
       credential env:ADO_SOURCE_PAT, Azure DevOps Cloud, 61 ms
[PASS] workItems target: Jira (jira) https://jira.example.army.mil
       credential env:JIRA_TOKEN, Jira 9.12.4 (Server), 143 ms

Host environment
  node: v22.21.0
  NODE_USE_ENV_PROXY: 1
  HTTPS_PROXY: set
  ...
```

Exit code `0` means every check passed; `3` means at least one failed, with the reason
printed under it. The *Host environment* block records the Node version and whether proxy
and CA variables are set (never their values) so it can be pasted into a support request.

---

## 7. The dry run in detail

`ado-migrate dry-run -c migration-config.json` is exactly `migrate --dry-run`. It:

1. Loads the config and resolves credentials (exit 2 / 3 on failure, nothing sent).
2. Runs the same preflight as above for every domain. A failure aborts with exit 3 before
   any extraction.
3. **Reads the whole source**: every work item, with its relations and, for items that
   have comments, one extra request per item. This is the real read path, so it is the
   best test that the source is reachable and readable.
4. Maps each item as the target would receive it and records `would-create` (no mapping
   in the journal yet) or `would-update`. For the Jira target this is also where an
   unmapped type or state is reported.
5. Writes the reports described in the next section and prints the summary.

### What guarantees nothing is written

- The target adapters check the dry-run flag and return a preview instead of writing.
- **Independently of that**, every HTTP client used in a dry run is wrapped so that any
  non-read request throws before it leaves the host (`dry run: refused to send POST ...`).
  The target's wrapper has **no exceptions**. The source's allows exactly one read-only
  `POST`: the Azure DevOps WIQL query used to list work item ids.
- The ID-mapping journal is **not written** in a dry run, so a preview never makes the
  next live run skip work it did not do.
- `--limit` is refused on a live run.

### What a dry run cannot tell you

- Whether the **target credential may write**. Verify it, or run a small live pilot.
- Whether the target will **accept each item** (required fields, workflow transitions,
  field length limits). Those failures appear only when a real write is attempted.
- Anything about items the source credential cannot see.

The report states these losses that *are* known up front (revision history, attachments
over Jira's size limit, hierarchy beyond three levels, and so on) under "Content that
will be lost or changed".

### Time and load

A full dry run reads as much as a real migration does on the source side: roughly two
requests per 200 items (one id query, one detail fetch) plus one per item that has comments. Use `--limit` first, keep
`concurrency` low on a shared server, and run during a quiet period. A request that gets
no answer fails after `--request-timeout` seconds (120 by default) with a message naming
the method and URL.

---

## 8. Outputs and how to read them

Everything is written under `./output/` (relative to where you ran the command) unless you
pass `--report`. Sibling files share the report's name:

| File                                          | Written by         | Contents                                                                 |
| --------------------------------------------- | ------------------ | ------------------------------------------------------------------------ |
| `output/preflight-report.json` / `.txt`       | `preflight`        | Per-system pass/fail, problems, warnings, timing, host environment       |
| `output/dry-run-report.json`                  | `dry-run`          | The complete record: systems, per-domain counts, inventory, one entry per item |
| `output/dry-run-report.summary.txt`           | `dry-run`          | The summary below, for reading on the host; also printed to the terminal |
| `output/dry-run-report.inventory.csv`         | `dry-run`          | **One row per item type**: counts and the content each carries           |
| `output/dry-run-report.items.csv`             | `dry-run`          | **One row per item**: its type, state, status and warnings               |
| `output/migration-report.*` (same four files) | live `migrate`     | The same, for a real run                                                 |
| `output/migration-journal.jsonl`              | live `migrate`     | Source-to-target ID map. **Never written by a dry run**                  |

A dry run deliberately uses a different default name from a live run: the live report is
the only record of a one-way migration, and a preview must never overwrite it.

> `items.csv` and the JSON report include **work item titles**. Treat them with the same
> handling as the source data itself.

### The summary

```text
Migration report: DRY RUN (nothing was written to any target)
Config:    migration-config.json (version 2)
Duration:  41.7s

Systems reached (preflight passed)
  Azure DevOps Cloud [azure-devops-cloud] https://dev.azure.com/YOUR_ORG - credential env:ADO_SOURCE_PAT
  Jira [jira] https://jira.example.army.mil - Jira 9.12.4 (Server) - credential env:JIRA_TOKEN

Domain "workItems": Azure DevOps Cloud -> Jira
  Items found in source: 1204                     <- what the source holds
  Outcome: would-create: 1204                     <- what the target would receive
  Content carried: 3120 comment(s), 211 attachment(s), 8890 link(s)

  By type                                         <- the per-type inventory
    Type        Items  Comments  Attachments  Links
    Bug           310       802           40   2011
    ...
  By state
    ...
  Content that will be lost or changed (3 kinds)  <- read this before cut-over
    - dropped 4 revision(s): Jira's changelog is system-generated and cannot be recreated
```

How to read it:

- **Items found in source** is the migration scope. `0` with a successful preflight means
  the project name is wrong or the credential cannot read its work items; the summary
  says so.
- **Outcome** counts, by status:

  | Status         | Meaning                                                                    |
  | -------------- | -------------------------------------------------------------------------- |
  | `would-create` | The target has no record of this item; a live run would create it         |
  | `would-update` | The journal already maps it and its content changed; a live run would update it |
  | `unchanged`    | Already migrated and identical; a live run would not touch the target     |
  | `skipped`      | Deliberately not migrated; the item carries a reason                       |
  | `failed`       | Could not be processed; the error is listed (exit code 1)                  |
  | `created`/`updated` | Live runs only; never present in a dry run                          |

- **By type / By state** are the source inventory. `inventory.csv` has the same figures as
  columns: `domain, type, items, <one column per status>, comments, attachments, links`.
- **Sample:** a `--limit` run says so at the top; its counts describe the sample only.
- **Failed items** lists the first 25 with their errors; `items.csv` has all of them.

### Logs

Progress and warnings go to the terminal as one JSON object per line (`pino` format) on
standard output; the readable summary follows at the end. Control the volume with
`execution.logLevel`. The tool does not write a log file itself, so capture one with:

```bash
ado-migrate dry-run -c migration-config.json 2>&1 | tee output/dry-run.log
```

Credentials are never logged. For a human-readable log, filter by level with a JSON tool
such as `jq`: `jq -R -r 'fromjson? | select(.level >= 40) | .msg' output/dry-run.log` (40 = warn, 50 = error).

---

## 9. Troubleshooting connectivity

Start with `ado-migrate preflight`. The failure line names the system, the URL and the
cause. Common causes, by what the message contains:

| Message contains                                                  | Likely cause                                          | What to do                                                                 |
| ----------------------------------------------------------------- | ----------------------------------------------------- | -------------------------------------------------------------------------- |
| `is not set in the environment` / `cannot be read` / `is empty`   | The credential reference does not resolve             | Export the variable in the **same shell** that runs the tool, or fix the `tokenFile` path and permissions |
| `ENOTFOUND`                                                       | DNS cannot resolve the host                           | Check the URL for typos; check the host uses the right DNS; try `nslookup <host>` |
| `ECONNREFUSED`                                                    | Nothing is listening, or a firewall actively rejects  | Check the URL and port; ask for a firewall rule from this host to the system on 443 |
| `request timed out after Ns`, `ETIMEDOUT`, `EHOSTUNREACH`         | Packets are dropped silently (firewall, or a proxy is required) | Confirm the route with `curl -v`; configure the proxy ([9.3](#93-proxies-and-tls-inspection)) |
| `UNABLE_TO_VERIFY_LEAF_SIGNATURE`, `SELF_SIGNED_CERT_IN_CHAIN`, `unable to get local issuer certificate`, `CERT_HAS_EXPIRED` | The network re-signs TLS (inspection) or the server uses a private CA | Provide the CA bundle ([9.3](#93-proxies-and-tls-inspection)). Do **not** disable certificate checking |
| `status 401`                                                      | Token wrong, expired or revoked                       | Create a new token; confirm the variable holds the token only, with no quotes or trailing text |
| `status 403`                                                      | Token valid but lacks scope or project permission     | Add the scopes in [section 2](#2-prerequisites); for Jira, check project permissions |
| `status 404` on the organization or project                       | Wrong organization or project name                    | Check `organizationUrl`/`baseUrl` (`https://dev.azure.com/<org>`) and the project spelling (case matters in some places) |
| `connected, but cannot read work items from project`              | Reachable and authenticated, but the project is wrong or unreadable | Fix the project name or add *Work Items: Read* |
| `returned no work items` (warning)                                | Project exists but the credential sees nothing        | Confirm the project has work items and the token's organization access   |
| `issue type "X" does not exist in Jira project`                   | A `mapping.types` value is not a type in the Jira project | Fix the mapping or add the type in Jira                                |
| `Jira Cloud is not implemented`                                   | `deployment: "cloud"` or the server reports Cloud     | This build targets Data Center only                                       |
| `no source adapter for kind` / `no target adapter for kind`       | The system kind is not compiled into this build        | Run `ado-migrate plugins list`; Azure DevOps Server and Confluence/GitLab are not available |
| `Cannot find package ...` on start-up                             | The copied tree is incomplete (usually symlinks lost)  | Re-extract with `tar`, see [3.2](#32-offline--air-gapped-install)          |

### 9.1 Test the endpoint without the tool

These are read-only and show whether the network and token work independently of
`ado-migrate`. Replace the placeholders.

```bash
# Azure DevOps: should print JSON with a "count" field
curl -sS -u ":$ADO_SOURCE_PAT" 'https://dev.azure.com/YOUR_ORG/_apis/projects?$top=1&api-version=7.1'

# Jira Data Center: should print the server version
curl -sS -H "Authorization: Bearer $JIRA_TOKEN" 'https://jira.example.army.mil/rest/api/2/serverInfo'
```

If `curl` works but the tool does not, the difference is almost always proxy or CA
configuration: `curl` reads `HTTPS_PROXY` and the system trust store, but **Node.js does
not by default**.

### 9.2 Everything times out

Run `preflight --request-timeout 10`. A fast failure with `ECONNREFUSED` or a DNS error is
a configuration problem; a failure that takes the full timeout means traffic is being
dropped, which points at a firewall rule or a required proxy.

### 9.3 Proxies and TLS inspection

**Proxy.** Node.js's built-in HTTP client ignores `HTTPS_PROXY` unless told otherwise. This
tool does not add its own proxy support, so on a network that requires a proxy use
**Node.js 24 or newer (or 22.21+)** and set:

```bash
export NODE_USE_ENV_PROXY=1
export HTTPS_PROXY=http://proxy.example.army.mil:3128
export NO_PROXY=localhost,127.0.0.1,.internal.example     # hosts that must bypass the proxy
```

`preflight` prints whether these are set (without their values). On an older Node, set up a
transparent route or ask for the Azure DevOps and Jira hosts to be reachable directly.

**TLS inspection / private CA.** Point Node at your organization's CA bundle (PEM file,
which may hold several certificates):

```bash
export NODE_EXTRA_CA_CERTS=/etc/pki/ca-trust/source/anchors/org-ca-bundle.pem
```

The tool has no option to skip certificate verification, by design.

---

## 10. Pre-install checklist

- [ ] Target host has Node.js 20+ (24+ or 22.21+ if a proxy is required), same OS/arch/major as the build machine.
- [ ] Build machine produced the tree, `pnpm test` passed there, and the `.tgz` checksum was verified after transfer.
- [ ] `ado-migrate plugins list` shows the adapters you need (source and target kinds).
- [ ] HTTPS (443) is open from the host to: the source organization URL, the target organization or Jira URL. No other hosts are contacted.
- [ ] Proxy variables and `NODE_EXTRA_CA_CERTS` set if the network needs them.
- [ ] A token for each system, with the scopes in [section 2](#2-prerequisites), stored in an environment variable or a `chmod 600` file.
- [ ] `migration-config.json` written in the working directory; `validate --offline` passes.
- [ ] `preflight` passes; then `dry-run --limit 50`; then the full `dry-run`.
- [ ] You have read "Content that will be lost or changed" in the dry-run summary and agreed it with the migration owner.
- [ ] Before the live run: confirmed the target credential can write, and kept `output/` somewhere durable (the live report and journal are the only record of a one-way migration).
