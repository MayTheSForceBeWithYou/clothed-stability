# Implementation plan

Living tracker for building the architecture in [`SPEC.md`](../SPEC.md). Updated as
work progresses — each step is checked off only when its verification passes.

| | |
|---|---|
| **Current phase** | Jira write side complete. Work items migrate ADO to Jira with no capability gap. Next: phase 6 |
| **Branch** | `jiraWriteSide` (stacked on `adoRichExtraction`) |
| **Started from** | `f4fba1a` on `main` |
| **Status** | Jira write side complete (501 tests green, from 480). |

Legend: `[ ]` not started · `[~]` in progress · `[x]` done and verified · `[!]` blocked

---

## Inputs

- [`SPEC.md`](../SPEC.md) — the design. Phase list in §17; phase 1 deliverables and
  exit criteria quoted below.
- [`docs/JIRA_SETUP_GUIDE.md`](JIRA_SETUP_GUIDE.md) — target-side research against
  the real AIE project. Not required for phase 1, but its measurements already
  change priorities (see "What the Jira guide changes" below).
- Tag `journal-reference` (`b7977fb`) — ID-mapping store to port in phase 4.

### What the Jira guide changes

Measured on `dev.azure.com/gps-aie-devops`, project AIE, 2026-12-14:

| Measure | Value | Consequence |
|---|---|---|
| Work items | **64,455** | Streaming `AsyncIterable` extract is non-negotiable, not a nicety. Confirms SPEC §7.2. |
| Comments | **120,587** | Comments are a second write pass at ~2x item volume. |
| Items with attachments | **~9,000** (extrapolated from a recent-biased 200-item sample) | Must stream, never buffer. Measure properly before phase 5. |
| Work item types | **23** | The type map is large; `onUnmappedType: "fail"` is the right default. |
| Distinct tags | **431** | Tag handling must be set-based, not list-based. |
| Teams / area nodes | **51 / 66** | Area-path strategy matters more than assumed. |
| Dominant relation | **ArtifactLink** (1,862 per 200 items) — commits, PRs, builds, branches | Mostly no Jira equivalent. `CanonicalLink` must carry them so they are *reported*, not silently dropped. |
| Test-management items | **11,731** (18%) as *work item types* | Test Case/Suite/Plan are work items in ADO, blurring the `workItems` / `testPlans` domain boundary. Raised as a new question below. |
| Hierarchy depth | Epic > Feature > Story/Enabler > Task (4 levels) | Exceeds Jira's standard 3 without Advanced Roadmaps — SPEC §11.1's flattening risk is real here, not theoretical. |

---

## Jira write side

Closes the gap the extraction interlude made visible. The source extracted
comments, links and attachments; no target wrote them, so every run reported a
capability gap. **ADO to Jira now has none.**

### The design problem this had to solve

A target adapter holds **only its own credentials**, so it cannot download an
attachment from Azure DevOps. Three options were considered:

| Option | Verdict |
|---|---|
| Put a fetch callback on `CanonicalAttachment` | **Rejected** -- it would make canonical models non-serialisable, closing off the two-hop extract/load option the Army network may force (SPEC §14.5, Q4) |
| Have the orchestrator download and pass bytes | Workable but puts system-specific auth in the orchestrator |
| **Source declares `openAttachment`; orchestrator binds it into the target's context** | **Chosen.** Models stay plain data, the orchestrator stays system-agnostic, and a target without a content source reports attachments as dropped rather than guessing |

### Why links need a second pass

A link's target may not have been migrated when its source was, so resolving
inline would drop **every forward reference**. `TargetAdapter.linkPass` runs after
the main pass with a resolver backed by the journal.

Only entity-to-entity links are queued. Source-control artifacts are about **9
per item** in the measured project and can never be created in any target, so
queueing them would cost memory for nothing -- roughly 600,000 entries across the
project. They are reported as dropped per item instead.

### What is deliberately still lost

| Content | Why |
|---|---|
| Revision history | Jira's changelog is system-generated and cannot be recreated. Capability stays `false`. |
| Commits, pull requests, builds, branches | No Jira equivalent. Reported per item as dropped source-control links. |
| Parent/child beyond Jira's three levels | Jira models hierarchy as a *field* over three levels; ADO allows arbitrary depth. Reported by the link pass. |
| Comment authorship | Jira attributes every comment to the migrating account. The original author and date are prefixed into the body -- ugly, and the only faithful option without impersonation rights. |
| Attachments over 10 MB | Jira Data Center's default limit. Skipped with a report entry rather than failing the item: one 60 MB video must not stop a 49,063-item migration. |

---

## Interlude: ADO comments, links and attachments

Not a numbered SPEC phase. It closes the gap phase 5 exposed: the Jira target
could not write comments, links or attachments because **the ADO source never
extracted them**, so `CanonicalWorkItem` always arrived with those arrays empty.
Doing this before phase 6 finishes the work-items domain end to end instead of
leaving three domains half-done.

Scale, from `docs/JIRA_SETUP_GUIDE.md`: **120,587 comments** across 64,455 items,
roughly **9,000 items with attachments**, and **ArtifactLink** as the dominant
relation (1,862 per 200 sampled items).

### Steps

- [x] **1. Plan update** — this section.
- [x] **2. Relations** — `$expand=all` already returns them and the client throws
      them away, so links and attachments cost **zero extra requests**. Surface
      `relations` on `AdoWorkItem`.
- [x] **3. Relation mapping** — ADO `rel` values to `CanonicalLinkKind`,
      `AttachedFile` to `CanonicalAttachment`, `Hierarchy-Reverse` to `parent`.
      Verify: every relation type in the measured project maps or is reported.
- [x] **4. Comments** — `GET /workItems/{id}/comments`. One request per item, so
      it is skipped when `System.CommentCount` is 0. Verify: no request for an
      item with no comments.
- [x] **5. Capabilities** — the source now declares `comments`, `links`,
      `attachments` and `hierarchy`. Verify: the orchestrator reports a gap,
      because neither target writes them yet.
- [x] **6. Close out** — full gate, plan updated, PR.

### What this leaves

`CanonicalWorkItem` now arrives fully populated from Azure DevOps. **No target
writes comments, links or attachments yet**, so an ADO-to-ADO or ADO-to-Jira run
reports a capability gap listing exactly what is dropped. That is the honest
state: the loss is recorded per run rather than silent.

The natural next step is the Jira *write* side -- comments via
`POST /issue/{key}/comment`, links via `/issueLink` resolved through the journal
in a second pass, attachments streamed to `/issue/{key}/attachments`.

### Notes

- **Attachment *content* is not downloaded.** `CanonicalAttachment` carries the
  source URL; bytes are streamed at load time so nothing buffers ~9,000 files.
- **This makes ADO-to-ADO report capability gaps it did not before.** That is
  correct: the source genuinely provides content neither target can write.
  `onCapabilityGap` defaults to `warn`, so runs continue and the loss is recorded
  rather than silent.

---

## Phase 5

**Q2 is answered: the target is Jira Data Center on DODIN.** That is what
`docs/JIRA_SETUP_GUIDE.md` assumed, so its mapping tables (§5.2, §5.3) are
directly usable and its API surface notes (§7) describe the endpoints to build.

> **Deliverables:** Jira client with `bearer` and `basic` auth;
> `JiraWorkItemTargetAdapter` with type/state mapping and transition-path
> resolution; passes the `workItems` target contract.
>
> **Exit criteria:** contract suite green; a dry run against fixtures reports a
> complete, correct plan; capability gaps surface in the report.

### The constraint that shapes this phase

**Jira cannot create an issue in an arbitrary status.** The adapter must create
in the workflow's initial status and then *transition* the issue
(`POST /rest/api/2/issue/{key}/transitions`). Transition paths are therefore
resolved at **preflight**, so a status the workflow cannot reach is reported
before the run writes anything -- rather than discovered on item 4,000 of 49,063.

### Steps

- [x] **1. Plan update** — this section.
- [x] **2. `packages/jira-client`** — Data Center REST v2 client: server info,
      project and create-meta, create/update/get issue, transitions. `bearer`
      (DC PAT) and `basic` auth. Verify: fixture-driven tests per endpoint.
- [x] **3. Typed `mapping` config** — the per-domain `mapping` block is currently
      an opaque record; type it per §9.3 (types, states, fields, area/iteration
      strategy, users, `onUnmapped*`). Verify: validation messages for an
      unmapped type and state.
- [x] **4. Mapping layer** — ADO type to Jira issue type, ADO state to Jira
      status, area path to component, iteration to label/sprint, user mapping.
- [x] **5. `JiraWorkItemTargetAdapter`** — create, transition to the mapped
      status, update on re-run, dry-run. Verify: passes
      `runWorkItemTargetContract`.
- [x] **6. Preflight** — `serverInfo` deployment check, project and issue types
      present, **transition paths resolved per mapped status**. Verify: an
      unreachable status fails preflight naming it.
- [x] **7. Register and wire** — add to `packages/adapters`; ADO to Jira passes
      config validation and `plugins list`.
- [x] **8. Close out** — full gate, plan updated, PR.

### Phase 5 exit criteria — evidence

| Criterion | Evidence |
|---|---|
| Contract suite green | `work-item-target.test.ts` runs `runWorkItemTargetContract` against the Jira target unmodified |
| A dry run reports a complete, correct plan | Contract asserts `would-create`/`would-update` with zero mutating requests; Jira-specific tests assert the issue type and fields that *would* be written |
| Capability gaps surface in the report | The target declares `comments`/`attachments`/`links`/`history` false and emits a warning per dropped item; the orchestrator collects them into `degradations` |

### Phase 5 deviations from the spec

- **Jira Cloud is not implemented.** The spec asks for "DC v2 and Cloud v3
  request shapes" and fixtures for both. With Q2 answered as Data Center,
  building a Cloud path means an untested Atlassian Document Format converter and
  a second identity model (`accountId`) for a deployment that may never be used.
  `deployment: "cloud"` therefore **fails at preflight with a clear message**
  rather than half-working. The `deployment` switch and the `basic` auth scheme
  stay, so the seam is ready if Cloud ever becomes real.
- **Comments, attachments, links and history are not written yet.** This is a
  sequencing problem in the spec, not a shortcut: the **ADO source adapter does
  not extract them** (phase 3 declared those capabilities false), so a Jira target
  that writes them would have nothing to feed it and no way to test the real
  pipeline. Source extraction has to come first. The Jira target declares those
  capabilities `false` and reports dropped content, exactly as the ADO target
  does. **Named as the next piece of work after this phase.**

---

## Phase 4

> **Deliverables:** `MappingKey` / `MappingRecord` with a composite key and
> string ids (§12.3); append-only JSONL with compaction, atomic rewrite retained;
> `journal inspect` with `--domain` / `--source-system`; orchestrator consults and
> writes the journal, with a `contentHash` short-circuit.
>
> **Exit criteria:** running `migrate` twice against the same source creates
> nothing the second time — closes L1 and L10. Killing a run mid-way and
> restarting resumes without duplicating. Ported journal tests pass with
> composite keys.

### Steps

- [x] **1. Plan update** — this section.
- [x] **2. Journal store** — port from tag `journal-reference` with the three
      required changes: string ids, composite `(sourceSystem, domain, sourceId)`
      key, append-only JSONL persistence. Verify: the ported 23-test suite passes
      with composite keys; ids colliding across domains stay separate.
- [x] **3. Durability** — append per batch, compaction via the retained atomic
      temp-file rewrite, tolerant load of a truncated tail. Verify: a half-written
      final line is skipped rather than failing the load.
- [x] **4. `contentHash`** — stable hash of the canonical entity so an unchanged
      item short-circuits before the target is called.
- [x] **5. Orchestrator integration** — look up the mapping, pass
      `existingTargetId`, record the outcome. Verify: **a second run creates
      nothing** (exit criterion).
- [x] **6. Resume** — restart after an interrupted run continues without
      duplicating. Verify: kill mid-stream, restart, assert no duplicate writes.
- [x] **7. `journal inspect`** — ported from the tag, with `--domain` and
      `--source-system` filters now that the key is composite.
- [x] **8. Close out** — full gate, plan updated, PR.

### Phase 4 exit criteria — evidence

| Criterion | Evidence |
|---|---|
| Running `migrate` twice creates nothing the second time | `orchestrator.test.ts`, "running twice against the same source creates nothing the second time": 3 created then 3 unchanged, 0 writes. A companion test asserts the target adapter is not called **at all** on the second run. |
| An interrupted run resumes without duplicating | "an interrupted run resumes without duplicating what it already wrote": killed after 2 of 3, reloaded from disk, 1 created and 2 unchanged |
| Ported journal tests pass with composite keys | `journal.test.ts` — 36 tests, including the collisions the flat key allowed |

### Phase 4 deviations from the spec

- **The short-circuit skips the target entirely, not just the write.** A known
  mapping whose `contentHash` is unchanged returns `unchanged` without calling
  `upsert`. The ADO target would otherwise issue a read to decide the same thing,
  so this removes one request per already-migrated item -- at 64,455 items that
  is the difference between a cheap re-run and an expensive one.
- **A dry run loads the journal but never writes to it.** Writing it is a write,
  and a previewed mapping would make the next live run skip items it never
  actually migrated. Tested both ways.
- **Compaction runs at the end of a live run, not on load.** Compacting on load
  would rewrite the file before the run that might be interrupted, which is the
  worst moment to touch it.

---

## Phase 3

> **Deliverables:** `AdoWorkItemSourceAdapter` (chunked, streaming — L14) and
> `AdoWorkItemTargetAdapter`; the orchestrator (§12.1) replacing `IMigrator`;
> `migrate` rewired, `dry-run` an alias (L5), report written (L4), dry-run
> statuses distinct (L3); shared HTTP layer with retry and 429 handling (L7,
> partial).
>
> **Exit criteria:** a v1 config produces byte-comparable per-item outcomes to
> today's `WorkItemMigrator`, verified by the re-pointed
> `work-item-migrator.test.ts` suite; dry run issues zero mutating requests,
> proven by the write-guard `fetchFn`.

### Steps

- [x] **1. Plan update** — this section.
- [x] **2. Shared HTTP layer** — retry with 429/`Retry-After`, per-system
      throttle, and the dry-run write guard, in `@clothed-stability/utils`.
      Verify: a 429 with `Retry-After` is honoured; a mutating request throws
      under the guard.
- [x] **3. ADO client: chunked enumeration** — id-range chunking so extract can
      stream (L14). Verify: a project larger than one WIQL page is enumerated in
      chunks against a fixture `fetchFn`.
- [x] **4. `AdoWorkItemSourceAdapter`** — `AdoWorkItem` to `CanonicalWorkItem`,
      streaming. Verify: passes `runWorkItemSourceContract`.
- [x] **5. `AdoWorkItemTargetAdapter`** — `CanonicalWorkItem` to ADO reference
      names. Verify: passes `runWorkItemTargetContract`.
- [x] **6. Orchestrator** — resolve, preflight, capability reconcile, extract →
      map → load, collect results.
- [x] **7. Run report** — `RunReport` types and writer, following the
      `bulk-updater` reporter pattern (L4).
- [x] **8. CLI rewire** — `migrate` on the orchestrator, `dry-run` as an alias
      (L5), `--report`/`--domain` options.
- [x] **9. Parity test** — re-point `work-item-migrator.test.ts` at the
      orchestrator. **Exit criterion.**
- [x] **10. Close out** — full gate, plan updated, PR.

### Phase 3 exit criteria — evidence

| Criterion | Evidence |
|---|---|
| A v1 config produces byte-comparable per-item outcomes to `WorkItemMigrator` | `orchestrator.test.ts` runs **both** against the same fake client and compares the captured `createWorkItem` calls field for field |
| Dry run issues zero mutating requests, proven by the write-guard `fetchFn` | Same file: a recording fetch captures every method the orchestrator lets through; only GET/HEAD appear, and no create reaches the target |

### Phase 3 deviations from the spec

- **Adapters are stateless and build their client from `AdapterContext`.** They
  were first written taking a client and a project at construction time, which
  made them unregisterable: the registry holds instances, but a client needs
  per-system config. Since `AdapterContext` already carries the base URL, the
  resolved token, the settings and the injected `fetchFn`, the client is built
  per invocation instead. One instance now serves every configured system of its
  kind, which is what lets `plugins list` and config validation see real
  capabilities. A `clientFactory` option remains as the test seam.
- **The orchestrator resolves adapters from the registry.** `createAdapters`
  survives only as a test override, now that adapters are stateless.
- **The parity test caught a faithless fixture, not a regression.** The first
  comparison failed because the test's `adoItem` helper did not populate
  `AdoWorkItem.assignedTo` the way the real `mapFields` does, so only the new
  path -- which reads the raw field bag -- saw the assignee. Fixing the fixture
  made both paths agree. Worth recording: the fixture, not the code, was wrong.
- **Capabilities describe the adapter, not the system.** The ADO source adapter
  declares `comments: false`, `attachments: false`, `links: false`,
  `history: false` because phase 3 does not implement those extractions — not
  because Azure DevOps lacks them. Declaring what the *system* can do would make
  the orchestrator warn about losses that are really unimplemented features, and
  would make an ADO-to-ADO run report gaps it does not actually have. The
  distinction is documented on `DomainCapabilities`.
- **The ADO target reads before updating.** `idempotentUpsert` promises that a
  re-run changing nothing issues no write, so `upsert` with an existing target id
  fetches the item and compares the fields it would write. One read beats a
  redundant revision on every item of a re-run, and ADO revisions are permanent.
  Identity and tag fields are compared semantically, because ADO *returns*
  `System.AssignedTo` as an object but *accepts* a unique-name string.
- **No journal in phase 3,** so `existingTargetId` is always `undefined` and the
  target always creates. That is exactly today's behaviour, which is what makes
  the parity exit criterion meaningful. Idempotency arrives in phase 4.

---

## Phase 2

> **Deliverables:** `ConfigV2Schema` (§9.4), two-stage validation (§9.5), every
> error message in §9.6; v1 detection and in-memory upconversion (§15.2);
> `ado-migrate plugins list`; `validate` extended to resolve adapters and report
> capability gaps, with `--offline`.
>
> **Exit criteria:** both repo v1 fixtures upconvert to the asserted v2 object;
> every validation row has a test asserting its message; `plugins list` output
> matches the registry.

### Steps

- [x] **1. Plan update** — this section.
- [x] **2. v2 schema** — `ConfigV2Schema` in `packages/core/src/config/`, with the
      auth discriminated union, systems record and domains record. Verify:
      typecheck, and the SPEC §9.1 example parses.
- [x] **3. Normalized shape + kind inference** — `NormalizedConfig`, resolving
      each system's `kind` from an explicit field or a canonical name.
- [x] **4. Semantic validation** — registry-aware checks producing every message
      in §9.6. Verify: one test per row asserting the **message text**.
- [x] **5. v1 detection and upconversion** — `version` discriminant with a
      `typeof source` fallback. Verify: both repo fixtures upconvert to the
      asserted v2 object.
- [x] **6. Loader dispatch** — `loadConfigFromFile` returns a `NormalizedConfig`
      for either version, preserving v1 error text.
- [x] **7. `packages/adapters`** — the registry factory. Empty until phase 3
      registers the ADO adapters.
- [x] **8. `plugins list`** — renders `registry.list()` with capabilities, and
      says so plainly when nothing is registered.
- [x] **9. `validate` rework** — schema + semantic validation, credential
      preflight, `--offline`. Existing ADO connection checks preserved.
- [x] **10. Close out** — full gate, plan updated, PR.

### Phase 2 exit criteria — evidence

| Criterion | Evidence |
|---|---|
| Both repo v1 fixtures upconvert to the asserted v2 object | `config-upconvert.test.ts` reads `migration-config.json.example` and `test-fixtures/sample-config.json` from disk and asserts the whole v2 document |
| Every validation row has a test asserting its message | `config-v2-validation.test.ts` — 14 message tests plus the multi-problem case |
| `plugins list` output matches the registry | `plugins-command.test.ts` asserts row-per-registration against a populated registry, plus the empty-build rendering |

### Phase 2 deviations from the spec

- **`validate`'s success message changed.** It was
  `'Source and target Azure DevOps connections are valid'`, which cannot describe
  a run with four systems of three kinds. Now
  `'All configured system connections are valid'`, with a per-system line before
  it. One assertion in `validate-command.test.ts` was updated; the behavioural
  assertions (a client per checkable system, failure propagates) are unchanged.
- **Credential preflight now runs before any client is constructed.** The old
  "fails when PAT env var is missing" test drove that failure through
  `createAdoClient` throwing. The check is now explicit and earlier, naming the
  system and the variable and reporting *all* missing credentials at once, so
  that test asserts the new path and additionally that no client is constructed.
- **`loadConfigFromFile` detects a v2 document and says so.** Not in the spec.
  Without it, `migrate -c <v2 file>` reported "source: Required / target:
  Required" — keys the author deliberately did not write. `migrate` and
  `bulk-update` move onto the v2 loader in phase 3.
- **Auth-scheme validation per kind** goes beyond §9.6's table. §10 defines the
  mapping, and catching it at load time beats a 401 at preflight.
- **Error-message prefix differs by config version.** v1 keeps its existing
  unprefixed Zod paths (`source.organizationUrl: Invalid url`) because
  `config-loader.test.ts` asserts that text and v1 compatibility means not
  changing it. v2 messages use the `config.`-prefixed form exactly as written in
  SPEC §9.6, since that is what a reviewer will check against. Each version is
  internally consistent.

---

## Phase 1

> **Deliverables:** canonical models (§8) and `RunItemStatus` (§12.2);
> `SourceAdapter` / `TargetAdapter` / `AdapterContext` / `DomainCapabilities` /
> `AdapterRegistry` (§7); `WorkItem` → `AdoWorkItem` moved into `ado-client`,
> re-exported from `core` as a deprecated alias; contract-suite scaffolding for
> `workItems` source and target; **L11 fixed**.
>
> **Exit criteria:** registry resolves a registered stub adapter; contract suite
> runs against a fake adapter; existing 108 tests still pass; `clearFields` with a
> reference name verifiably applies.

### Exit criteria — evidence

| Criterion | Evidence |
|---|---|
| Registry resolves a registered stub adapter | `packages/core/src/__tests__/registry.test.ts`, "resolves a registered source adapter" (+16 more) |
| Contract suite runs against a fake adapter | `packages/core/src/__tests__/work-item-contract.test.ts` -- the suite runs 4 times (2 source harnesses, 2 target harnesses), 40 assertions |
| Existing 108 tests still pass | 186 tests pass; the pre-existing suites are unchanged apart from fixtures gaining the raw `fields` bag |
| `clearFields` with a reference name verifiably applies | `planner.test.ts`, "applies clearFields for a reference-named field that holds a value". Proven by re-introducing the original comparison: 3 tests fail, including this one |

### Steps

- [x] **1. Plan document** — this file, committed first so progress is reviewable.
- [x] **2. Names and run status** — `DOMAIN_NAMES`, `SYSTEM_KINDS`, `RunItemStatus`
      in `packages/core/src/canonical/`. Verify: exported, typecheck clean.
- [x] **3. Shared canonical primitives** — `CanonicalRef`, `RichText`,
      `CanonicalUser`, `CanonicalAttachment`, `CanonicalComment`, `CanonicalLink`,
      `CanonicalRevision`, `CanonicalEntity`. Verify: typecheck + unit tests for
      the helpers.
- [x] **4. Per-domain canonical models** — `CanonicalWorkItem` complete; the other
      five typed per §8.2. Verify: typecheck.
- [x] **5. Adapter interfaces** — `AdapterContext`, `PreflightReport`,
      `SourceAdapter`, `TargetAdapter`, `DomainCapabilities`, `UpsertOutcome`,
      `ExtractOptions`. Verify: a stub adapter compiles against them.
- [x] **6. Registry** — `buildRegistry`, `getSource`/`getTarget`/`list`/
      `kindsSupporting`. Verify: **resolves a registered stub adapter** (exit
      criterion 1); duplicate registration rejected; unknown lookups return
      `undefined`.
- [x] **7. `WorkItem` → `AdoWorkItem`** — moved into `ado-client` carrying the raw
      ADO `fields` bag; `core` re-exports a deprecated alias. Verify: existing 108
      tests pass unchanged (exit criterion 3).
- [x] **8. L11 fix** — planner compares ADO reference names against the raw
      `fields` bag. Verify: **`clearFields: ["System.Description"]` applies**
      (exit criterion 4); `setFields` no-op detection works on reference names;
      `README.md` defect note removed.
- [x] **9. Contract-suite scaffolding** — `runWorkItemSourceContract` /
      `runWorkItemTargetContract` in `core/src/testing/`, plus in-memory fakes.
      Verify: **suite runs green against a fake adapter** (exit criterion 2), and
      fails when the fake violates an invariant.
- [x] **10. Close out** — full gate run, plan updated, PR opened.

### Deviations from the spec

- **`core` now depends on `@clothed-stability/utils`** (steps 2-6).
  `AdapterContext` carries a pino `Logger`, which lives in `utils`. The
  dependency is acyclic (`utils` depends only on pino) and `utils` is not a
  system client, so SPEC.md section 5's layering rule is intact. The alternative
  -- redeclaring a structural logger type in `core` -- would mean two `Logger`
  types in one codebase. `docs/architecture.md` needs its graph updated at
  close-out.
- **`RegistrableAdapter` is `SourceAdapter<unknown> | TargetAdapter<unknown>`**,
  not the `never`-parameterised form first tried. With `never`, every adapter
  package would need a cast to register. `extract` returns its type parameter
  (covariant) and `upsert` takes it as a method parameter (bivariant under
  TypeScript's method rules), so concrete adapters are assignable to the
  `unknown` form and the concrete type is restored by the type argument on
  `getSource` / `getTarget`. Verified: the registry tests register
  `SourceAdapter<CanonicalWorkItem>` with no cast.

- **The spec's deprecated-alias plan for `WorkItem` was impossible** (step 7).
  SPEC.md section 8.3 says `core` re-exports `WorkItem` as a deprecated alias of
  `AdoWorkItem` "so the move is not a flag-day". That cannot work: `ado-client`
  already depends on `core`, so a re-export in the other direction is a cycle.
  Checked the alternative and it was unnecessary anyway -- every consumer of
  `WorkItem` (`migrators`, `bulk-updater`) already depends on `ado-client`, and
  `cli` never used the type. So the move is a clean break with no deprecated
  surface to remove later, which is a better outcome than the spec described.
  `MigrationStatus` and `MigrationResult` stay in `core`, marked `@deprecated`,
  because `IMigrator` still uses them until the orchestrator lands.
- **`AdoWorkItem.tags` is `readonly string[]`**, which required widening
  `normalizeTags` in the planner. Noted only because it is the kind of ripple a
  reviewer will see in the diff without an obvious cause.

- **The contract suites need their own package entry point.** They import
  `vitest`, so exporting them from the main barrel would make every production
  consumer -- the CLI included -- load vitest at startup. They are published as
  `@clothed-stability/core/testing` via an `exports` subpath, and the main
  barrel is verified clean (`grep vitest packages/core/dist/index.js` finds
  nothing). SPEC.md section 16.1 shows the suite living in `core/src/testing/`
  but does not mention the entry-point split; it should.
- **Deprecating `MigrationStatus` / `MigrationResult` broke lint.**
  `strictTypeChecked` enables `@typescript-eslint/no-deprecated`, so the four
  existing use sites in `core` and `migrators` became errors. Suppressed
  file-locally with a reason pointing at phase 3, rather than un-deprecating:
  verified that a *new* use still errors, so the signal survives.

### Unplanned work absorbed

- **Source-encoding guard** (`packages/core/src/__tests__/source-encoding.test.ts`).
  Two NUL bytes were emitted into the registry's slot-key template literal while
  writing step 6. They were syntactically valid and semantically harmless, and
  `tsc`, ESLint and Prettier all accepted them -- the only symptom was git
  classifying `registry.ts` as **binary**, which makes its diffs unreviewable.
  Fixed (separator is now `|`), and a test now walks every tracked text file via
  `git ls-files` asserting no NUL bytes and valid UTF-8. Verified by re-injecting
  the defect and confirming the test names the file and byte offset. Not in the
  spec; kept because nothing else in the toolchain catches this class.

### New questions raised during implementation

- **Q15 (new).** ADO models Test Plan / Test Suite / Test Case as **work item
  types** — 11,731 items, 18% of AIE. SPEC.md treats `workItems` and `testPlans`
  as separate domains. Does the `workItems` source adapter exclude the five
  test-management types (leaving them to `testPlans`), or migrate them as
  ordinary issues? Default taken for now: **exclude them from `workItems`** and
  let `testPlans` own them, since migrating a Test Case as a Jira Story would be
  hard to undo. Needs confirmation with Q10.
