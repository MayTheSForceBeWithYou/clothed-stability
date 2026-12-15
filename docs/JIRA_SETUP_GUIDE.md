# Jira Setup Guide for clothed-stability Migrations

> **Status:** draft for review · **Prepared:** 2026-12-14 · **Scope:** choosing and configuring the Jira project that receives an Azure DevOps (ADO) project migrated with `clothed-stability`.
>
> **How the numbers were produced.** ADO figures come from read-only calls (GET, plus the Analytics OData GET endpoint) against `https://dev.azure.com/gps-aie-devops`, project **AIE**, on 2026-12-14. Nothing was written to ADO. Jira facts come from Atlassian's public REST documentation (links in [Appendix B](#appendix-b--sources)).
>
> **Conventions.** Statements marked **(assumption)** are not confirmed for Nathan's target Jira. **(verify)** means "documented or commonly reported, but confirm against the exact Jira version before relying on it". Counts marked **(sample)** come from the 200 most recently changed items and are biased towards recent work.

---

## 1. Recommendation (AIE)

**Create a company-managed Jira Software project from the Scrum template.**

| Target | Value |
|---|---|
| Project type key | `software` |
| Data Center template key | `com.pyxis.greenhopper.jira:gh-scrum-template` |
| Cloud (company-managed) template key | `com.pyxis.greenhopper.jira:gh-simplified-scrum-classic` |
| Board | One Scrum board per ADO team that uses sprints, all filtering the same project |
| Hierarchy | Initiative (ADO Epic) > Epic (ADO Feature) > Story / Bug / Task-type > Sub-task (ADO Task) — the Initiative level needs Advanced Roadmaps / Plans **(assumption: available)**; fallback in [`5.2](#52-work-item-types--issue-types) |

Why Scrum and not Kanban or the business "Project Management" template:

1. **AIE is run in sprints.** 38 of 51 ADO teams have iterations and a *current* sprint; the other 13 have none. Sprints are one week for the Enlisted Mission teams (for example PI11-5 runs 2026-12-14 to 2026-12-20) and two weeks for Cadet Command (PI11-2 runs 2026-12-02 to 2026-12-15). Only a Scrum project gives Jira backlog + sprint planning + sprint reports.
2. **Estimation is in Story Points.** 5,988 of 7,271 Technical Enablers, 4,642 of 6,376 User Stories and 1,757 of 3,443 Bugs carry Story Points. Task-level hours are also used (71,430 completed hours, 2,980 remaining hours across 28,234 Tasks). Kanban projects and business projects do not give you sprint-scoped estimation reports.
3. **The hierarchy is a classic agile one.** Epic > Feature > Story/Technical Enabler/Bug/Spike > Task (for example 12,204 Tasks sit under User Stories and 10,853 under Technical Enablers). Jira's Epic / Story / Sub-task model fits without distortion once the extra level is handled.
4. **The business "Project Management" template is the wrong shape for the bulk of the data.** It is a work-management template (no sprints, no backlog, no story points). It could fit the PMO-style types (Risk, Change Request, Release, Objective, Situation Report: about 2,260 items combined, mostly closed) — see the optional second project in [`6](#6-setup-checklist-aie).
5. **Kanban is a weaker fit.** AIE's boards are columnar and flow-like (the Stories board has 12 columns mapped onto 12 states), but the work is time-boxed into iterations. A Kanban project would force the iteration history into labels or versions and lose velocity reporting. Kanban remains the right answer for the teams with no iterations (13 teams) if they should not share the Scrum project — see the decision matrix.

**What "seamless" will still require.** The Scrum template is only a starting point: AIE needs custom issue types, custom workflows (26 distinct state names across the delivery types), about 10 custom fields, and a policy for 11,731 test-management items. The Scrum template gives the right *project shape*; everything else is configuration described below.

---

## 2. What the AIE project looks like (evidence)

### 2.1 Process and customisation

| Item | Value |
|---|---|
| Process template | **AIE Agile Reloaded** (inherited process, parent: **Agile**) |
| Source control | Git (TFVC disabled) |
| Processes in the org | 11 (Agile, Scrum, CMMI, Basic + 7 inherited: A2DI Scrum, zeroTDA Agile, GFIM Agile, zeroTDA, AIE Agile Reloaded, Digital Market Agile, AIE Agile) |
| Work item types in AIE process | 21 (9 inherited, 12 custom) |
| Custom types | Case, Checkpoint, Technical Enabler, Migration Step, Requirement, Spike, Interface, Release, Risk, Objective, Situation Report, Change Request |
| Backlog behaviors | 8 (6 inherited, 2 custom: Checkpoint, Interface) |
| Org-level fields | 240 total, **148 custom** (`Custom.*`). These are org-wide, not all used by AIE |
| Teams | 51 |
| Area path nodes / iteration nodes | 66 / 237 (189 leaf iterations have dates) |
| Wikis | 4 (Architecture, Developer Documentation, AIE — code wikis; AIE_wiki — project wiki) |
| Test plans | 124 |
| Shared query entries (top level) / dashboards | 117 / 185 |

### 2.2 Teams, backlogs and boards

| Signal | Value |
|---|---|
| Backlog levels (identical for 50 teams; 1 team has none configured) | Epics > Checkpoint > Interface > Features > Stories > Tasks |
| Boards per team | Stories, Epics, Checkpoint, Interface, Features (50 teams) |
| Teams with iterations / with a current sprint | 38 / 38 |
| Teams with no iterations | 13 |
| Bugs behaviour | 29 teams "as Tasks", 22 teams "as Requirements" |
| Working days | 5 on every team |
| Swimlanes (board rows) | none defined |
| Stories board columns | New > Refinement > Technical Solution > Architectural Review > PO Review > Ready for Sprint > Development > In Deployment > Ready for Test > In Testing > PO Validation > Closed (12 columns; "Technical Solution" is a board-only split of Refinement) |

### 2.3 Iterations (the Scrum vs Kanban signal)

| Signal | Value |
|---|---|
| Iteration tree depth | Release/stream > PI > Sprint (for example `Enlisted Mission - MVP\PI-11\PI11-5`) |
| Enlisted Mission cadence | 1-week sprints in PI-10 (TM 3–5) and PI-11; 2-week sprints in PI-09 and PI10-1..5; each PI ends with an IP (innovation/planning) sprint |
| Cadet Command cadence | 2-week sprints, 5 per PI plus an IP sprint |
| Items closed per recent weekly sprint | roughly 110–180 (PI-10 and PI-11, User Story + Technical Enabler + Bug) |
| Items in the current Enlisted sprint (PI11-5) | 234 (Task 68, Technical Enabler 74, Bug 70, Spike 15, User Story 4, other 3) |
| Note on iteration assignment | Every item has an iteration (ADO defaults to the project root). Use *non-root* iteration, not "has iteration", as the signal: 59,305 of 64,455 items sit on a non-root iteration |

### 2.4 Work item volume (64,455 items)

| Type | Total | Open (Proposed + In progress) | Removed | Parent set | Story Points | Comments > 0 |
|---|---:|---:|---:|---:|---:|---:|
| Task | 28,234 | 1,994 | 3,845 | 27,182 | 34 (items) | 17,765 |
| Technical Enabler | 7,271 | 548 | 1,445 | 6,083 | 5,988 | 6,614 |
| User Story | 6,376 | 1,136 | 1,537 | 5,720 | 4,642 | 5,408 |
| Test Suite | 5,960 | 1,771 | – | 3 | – | 5 |
| Test Case | 5,609 | 5,161 | – | 212 | – | 4,959 |
| Bug | 3,443 | 1,143 | 393 | 1,675 | 1,757 | 3,222 |
| Feature | 2,501 | 669 | 673 | 2,242 | 1,365 | 1,989 |
| Objective | 1,755 | 132 | 54 | 188 | 1 | 1,093 |
| Spike | 968 | 89 | 171 | 810 | 661 | 875 |
| Case | 705 | 146 | – | 227 | 207 | 524 |
| Migration Step | 489 | 11 | 29 | 392 | 2 | 375 |
| Risk | 274 | 18 | 10 | 42 | 2 | 244 |
| Epic | 270 | 122 | 58 | 126 | 48 | 211 |
| Issue | 147 | 24 | 4 | 71 | 2 | 96 |
| Test Plan | 124 | 124 | – | 0 | – | 1 |
| Release | 106 | 9 | – | 6 | – | 92 |
| Change Request | 102 | 6 | 32 | 36 | 3 | 92 |
| Shared Steps | 36 | 36 | – | 0 | – | 0 |
| Interface | 25 | 25 | – | 16 | – | 16 |
| Situation Report | 22 | 16 | – | 0 | – | 22 |
| Requirement | 20 | 20 | – | 0 | – | 0 |
| Checkpoint | 16 | 15 | – | 0 | – | 9 |
| Shared Parameter | 2 | 2 | – | 0 | – | 0 |
| **Total** | **64,455** | **13,217** | **8,251** | | | **120,587 comments** |

Summary figures:

- **State categories:** Completed 42,983 · Proposed 9,664 · In progress 3,540 · Resolved 13 · Removed 8,251 (the 8,187 `Removed` items report a *null* state category through Analytics, so map by state name, not category).
- **Delivery items** (Epic, Feature, User Story, Technical Enabler, Bug, Spike, Task): 49,063 (76%). **Test-management items** (Test Case, Suite, Plan, Shared Steps/Parameter): 11,731 (18%).
- **Activity:** 14,319 items changed and 8,515 created in the last 90 days (since 2026-09-15). Creation: 19,227 in 2025 and 35,867 in 2026 (to 2026-12-14); busiest month Jan 2026 (7,711).
- **Estimation fields:** Story Points on Epic (13,058 pts total), Feature (37,762) and below; Remaining/Completed Work on Tasks (1,175 tasks have Remaining Work); Effort is unused (4 items). Priority: 1 = 3,093; 2 = 46,661; 3 = 426; 4 = 118; empty = 14,157. Severity (Bug) is a text picklist ("1 - Critical" … "4 - Low"): 3,880 items.
- **Tags:** 431 distinct tags; tagged items per type: User Story 4,144, Technical Enabler 4,216, Bug 2,071, Task 3,636, Feature 2,044.
- **Parent/child pairs (top):** Task<-User Story 12,204 · Task<-Technical Enabler 10,853 · Technical Enabler<-Feature 5,714 · User Story<-Feature 5,266 · Task<-Bug 3,217 · Feature<-Epic 1,942 · Bug<-Feature 1,195 · Task<-Spike 812 · Spike<-Feature 731 · Feature<-Interface 275 · User Story<-Epic 244 · Technical Enabler<-Technical Enabler 209 · User Story<-User Story 206 · Epic<-Checkpoint 122.
- **Largest area paths by item count:** (Team 1) Tech Troopers 9,601 · (Team 2) BAY CB 8,343 · (Team 3) Inglorious Features 7,181 · Shared Services\MuleSoft\(Team 4) Flow Factor 6,322 · Shared Services\Data 3,407.

### 2.5 Links, attachments, comments (sample of 200 recent items)

| Relation (sample, 200 items) | Count |
|---|---:|
| ArtifactLink (commits, PRs, builds, branches…) | 1,862 |
| Related | 263 |
| Hierarchy (parent + child) | 334 |
| Dependency (predecessor/successor) | 52 |
| TestedBy / Tests | 96 |
| AttachedFile | 66 (on 29 of 200 items) |

- Comments: 120,587 across all items (about 1.9 per item).
- Roughly 15% of sampled items have attachments (0.33 per item). Applied to the whole project that is on the order of 9,000 items with attachments **(extrapolation from a recent-biased sample — measure properly before planning)**.
- One custom field, `Custom.ReflectedWorkItemId`, is populated on 6 of 200 sampled items. The name matches the convention of the open-source Azure DevOps Migration Tools, which suggests some items arrived by an earlier migration **(inference, not confirmed)**.

### 2.6 Not measured / failed calls

- Distinct assignee and reporter counts: the Analytics `countdistinct` aggregation returned HTTP 400, so the number of users to map is unknown.
- Attachment totals: not available in Analytics (HTTP 400); only the sample above.
- Work item type rules (per-type rule counts) and workflow transition restrictions were not collected.
- Failed calls: the first attempt at the process-detail endpoints returned 404 because of a scripting error (wrong process id); the retry succeeded. The process-level `fields` endpoint returned 404 and was not needed (fields came from the project-level fields API). For one team the `backlogs` and `boards` calls returned HTTP 500, which is why one team shows no backlog levels. Nothing returned 401 or 403, and nothing was written to ADO.

---

## 3. Decision matrix for future projects

Use these ADO signals to choose the Jira project type. They are **heuristics (assumption)**, not Atlassian rules. Each signal can be measured with the read-only calls in [Appendix A](#appendix-a--read-only-ado-discovery-calls).

| ADO signal | Points to Scrum | Points to Kanban | Points to business / Project Management |
|---|---|---|---|
| Iterations | Most teams have a *current* iteration and items on non-root iterations | Teams have no iterations; all items on the root iteration | No iterations |
| Cadence | Regular dated sprints (1–4 weeks) | None | None |
| Estimation | Story Points (or Effort) on stories; Remaining Work on tasks | No estimates, or only size tags | No estimates; due dates and percent-complete style fields |
| Process template | Scrum, Agile (with Story Points populated) | Basic (Issue/Task), Agile with no sprints | CMMI used for governance, or custom PMO types |
| Board | Sprint taskboard in use; backlog is groomed | Board columns with WIP limits; continuous flow | Board used as a task checklist |
| Work item types | Epic/Feature/Story/Bug/Task | Bug/Issue/Task, support or ops queues | Risk, Change Request, Release, Objective, Requirement, Review/Approval types |
| Hierarchy | Parent-child with Tasks under Stories | Mostly flat | Flat or portfolio-only |
| Cycle/lead time vs sprint length | Work completes inside a sprint | Items live for weeks or months | Items are deliverables, not stories |
| Test management | Test Plans tied to iterations | n/a | n/a |

Rules of thumb **(assumption)**:

1. If at least half of the teams have a current iteration **and** Story Points or Remaining Work are populated on at least a quarter of the delivery items → **Scrum**. (AIE: 38/51 teams = 75%; Story Points on 5,988/7,271 enablers = 82%.)
2. If there are no iterations and the process is Basic, or CMMI with Bug/Issue/Task usage → **Kanban**.
3. If more than about 30% of the volume is Risk/Change Request/Requirement/Release/Objective-style types with no estimates → put those types in a **separate business project** and keep delivery items in Scrum/Kanban. AIE's PMO-style types are about 3.5% of volume, so one project is enough.
4. Mixed teams inside one ADO project: one Jira project is fine if they can share issue types and workflows; split when workflows or permission schemes must differ.

---

## 4. Project types and templates in Jira

| Jira concept | Data Center | Cloud |
|---|---|---|
| Company-managed ("classic") projects | Yes — the only model | Yes |
| Team-managed ("next-gen") projects | **Not available** | Yes |
| Software Scrum | `com.pyxis.greenhopper.jira:gh-scrum-template` | `com.pyxis.greenhopper.jira:gh-simplified-scrum-classic` (company-managed); `gh-simplified-agility-scrum` (team-managed **(verify)**) |
| Software Kanban | `com.pyxis.greenhopper.jira:gh-kanban-template` | `gh-simplified-kanban-classic` / `gh-simplified-agility-kanban` |
| Software "Basic" | `com.pyxis.greenhopper.jira:basic-software-development-template` | `gh-simplified-basic` |
| Business "Project Management" | `com.atlassian.jira-core-project-templates:jira-core-project-management` (projectTypeKey `business`) | `com.atlassian.jira-core-project-templates:jira-core-simplified-project-management` |
| Other business templates | Task Management (`…jira-core-task-management`), Process Management (`…jira-core-process-management`) | Content management, document approval, lead tracking, process control, procurement, recruitment, task tracking (all `…jira-core-simplified-*`) |

Notes:

- Atlassian's Data Center KB lists the template keys above. Its business-project example reuses the Scrum template key by mistake — use the business template key shown here **(verify on your instance via a test project)**.
- Choose **company-managed** for AIE regardless of hosting: team-managed projects keep schemes inside the project and cannot share workflows, issue type schemes or fields across projects; AIE needs about 12 issue types and several workflows.
- A Scrum project and a Kanban project differ in the board type and the default workflow/issue-type scheme; with company-managed projects either can be changed later by swapping schemes, but a board's type (Scrum vs Kanban) is fixed at creation.

---

## 5. Mapping tables

### 5.1 ADO process → Jira template

| ADO process | Typical shape | Jira template | Notes |
|---|---|---|---|
| Agile (and inherited, e.g. AIE Agile Reloaded, GFIM Agile, zeroTDA Agile) | Epic > Feature > User Story > Task, Bug, Issue | **Scrum** (or Kanban if no sprints) | Story Points on stories; custom types are common in inherited processes |
| Scrum | Epic > Feature > PBI > Task, Bug, Impediment | **Scrum** | Rename PBI to Story or create a "Product Backlog Item" type |
| CMMI | Epic > Feature > Requirement > Task, Bug, Change Request, Risk, Review, Issue | Scrum or Kanban for delivery; **business** project for Risk, Change Request, Review | Requirement can map to Story |
| Basic | Epic > Issue > Task | **Kanban** | Simplest mapping |
| Inherited (any parent) | Parent's types + custom | Choose from the parent, then adjust | Read the process's custom types and states (`_apis/work/processes/{id}/workitemtypes`) |

### 5.2 Work item types → issue types

Jira's default hierarchy has three levels (Epic > Story/Task/Bug > Sub-task). ADO AIE has up to five (Checkpoint > Epic > Feature > Story/Technical Enabler/Bug/Spike > Task).

| ADO type (AIE count) | Jira issue type | Hierarchy level | Notes |
|---|---|---|---|
| Epic (270) | **Initiative** (Advanced Roadmaps / Plans level 2) | Above Epic | **Fallback if Plans is unavailable:** map to Epic with label `ado-epic` and map Feature to a Story-level "Feature" type |
| Feature (2,501) | **Epic** | Epic | Epic needs Epic Name on Data Center (create-time required field) |
| User Story (6,376) | **Story** | Standard | |
| Technical Enabler (7,271) | **Technical Enabler** (custom, standard level) | Standard | Same workflow as Story |
| Bug (3,443) | **Bug** | Standard | Longer workflow (15 states) — see `5.3 |
| Spike (968) | **Spike** (custom) or Task with label `spike` | Standard | |
| Task (28,234) | **Sub-task** | Sub-task | 27,086 of the Tasks have a User Story / Technical Enabler / Bug / Spike parent. Orphan Tasks (about 1,000) cannot be sub-tasks: create as standard-level **Task** |
| Issue (147) / Case (705) | **Task** or custom **Case** | Standard | Case has Investigating / Pending Action states |
| Objective (1,755) | Initiative / custom **Objective** / separate business project | Open | Mostly closed (1,569), few parents |
| Risk (274), Change Request (102), Release (106), Situation Report (22), Requirement (20), Migration Step (489) | Custom types (one project) **or** a second business project | Standard | Decision for Nathan |
| Checkpoint (16), Interface (25) | Custom types at Epic level or Initiative level; keep link to children | Epic / Initiative | Both are custom portfolio levels: Epic<-Checkpoint (122), Feature<-Interface (275) |
| Test Case (5,609), Test Suite (5,960), Test Plan (124), Shared Steps (36), Shared Parameter (2) | **See "Test management" below** | – | 18% of volume |
| Code Review/Feedback Request/Response | Skip (system types, no instances observed) | – | |

**Irregular parent/child pairs** (about 415 items): Technical Enabler under Technical Enabler (209) and User Story under User Story (206) cannot be nested in Jira. Recommended: preserve as an issue link ("is part of"/"relates to") and keep the ADO parent id in a text field.

**Test management.** 11,731 items cannot be treated as ordinary issues without drowning boards and sprints (5,161 of 5,609 Test Cases are open, 1,771 of 5,960 Suites are not complete). Options **(decision for Nathan)**:
1. Install/use a Jira test-management app on the Army instance (Xray, Zephyr, or similar) and migrate Test Case/Plan/Suite into it (**assumption**: not installed — needs confirmation).
2. Migrate Test Cases as a custom "Test" issue type in a separate project; drop Suites/Plans/Shared Steps and keep suite membership as a label or custom field.
3. Do not migrate; archive an export (JSON/CSV) alongside the ADO project.
Bugs filed against Test Cases (182) and Test Suites (132) should be migrated with a link to the test case where possible.

### 5.3 States → workflow statuses

Jira has three status categories: **To Do**, **In Progress**, **Done**. ADO has Proposed, In Progress, Resolved, Completed, Removed. Mapping rule:

| ADO state category | Jira status category | Resolution |
|---|---|---|
| Proposed | To Do | – |
| In Progress | In Progress | – |
| Resolved | In Progress (or Done if the team treats it as done) | – |
| Completed | Done | Done |
| Removed | Done | Won't Do (or a custom "Removed" resolution) |

**Observed states per type (AIE):**

| ADO type | States (category in brackets: P = Proposed, I = In Progress, C = Completed) |
|---|---|
| User Story, Technical Enabler | New (P), Refinement (P), Architectural Review (P), PO Review (P), Ready for Sprint (P), Development (I), In Deployment (I), Ready for Test (I), In Testing (I), PO Validation (I), Closed (C), Removed |
| Bug | Same as Story plus PO Validated (Resolved), Pushed to SIT, Ready for E2E |
| Task | New (P), Active (I), Closed (C), Removed |
| Feature | New, Planned, Prepare for Discovery, Requirements Gathering, Mapping and Visualization, Architectural Review, Validation, Ready for Delivery (P); Active, In Functional Testing (I); Closed (C); Removed |
| Epic | New (P), Active (I), Resolved, Closed (C), Removed |
| Spike | New (P), Active, Ready, Review (I), Closed (C), Removed |
| Case / Issue | New (P), Investigating, Pending Action (I), Closed (C) |
| Test Case | Design, Ready for Automation (P); Ready, In Automation Development, Live (I); Closed (C) |
| Test Suite | In Planning, In Progress, Blocked, Failed (I); Completed (C) |

Across the delivery types there are **26 distinct state names**; Jira statuses are global to the instance, so reuse names (a status such as "Closed" can be shared by every workflow).

**Recommended workflows** (one workflow scheme, four workflows):

1. **AIE Story Flow** for Story, Technical Enabler, Bug (Bug adds three statuses; either share one workflow with a few extra statuses, or keep a Bug-specific variant).
2. **AIE Sub-task Flow** (New, Active, Closed, Removed) for Sub-task and Task.
3. **AIE Epic Flow** for Epic (ADO Feature): the 12-status Feature flow.
4. **AIE Initiative Flow** for Initiative (ADO Epic): New, Active, Resolved, Closed, Removed.

**Migration-time requirement.** Jira cannot create an issue in an arbitrary status. clothed-stability must create the issue in the initial status and then *transition* it (`POST /rest/api/2/issue/{key}/transitions`). To do that reliably, add **"all statuses → X" global transitions** (or a temporary "migration" workflow scheme that allows any-to-any and is swapped for the final scheme after the import). Resolution must be set on the transition to Done statuses (add the Resolution field to the transition screen).

**Board "Technical Solution" column.** In Jira a status maps to exactly one board column, so the ADO board-only split of Refinement ("Technical Solution") needs its own status if the team wants it.

### 5.4 Fields → Jira fields

| ADO field | Jira target | Notes |
|---|---|---|
| `System.Id` | Custom text/number field **ADO Work Item ID** (indexed, searchable) | Jira assigns its own keys; keep the ID map the repo already designs |
| `System.Title` | Summary (max 255 chars) | Truncate and spill the rest into the description |
| `System.Description` (HTML) | Description | Convert HTML: wiki markup for API v2 (Data Center); Atlassian Document Format for API v3 (Cloud) |
| `Microsoft.VSTS.Common.AcceptanceCriteria` | Custom multi-line field "Acceptance Criteria" or a description section | 67 of 200 sampled items |
| `Custom.DefinitionofDone` | Custom multi-line field | 104 of 200 sampled |
| `System.State` | Status (via transitions) | See `5.3 |
| `System.AssignedTo` | Assignee | Needs user mapping — see `5.6 |
| `System.CreatedBy`, `System.CreatedDate`, `System.ChangedDate` | Reporter; **Created/Updated cannot be set through the standard REST API (verify)** | Store originals in custom fields **ADO Created Date/ADO Created By** and a header line in the description; see gaps |
| `System.Tags` | Labels | Jira labels cannot contain spaces: split ADO tags on `;`, replace spaces with `_`. 431 distinct tags exist |
| `System.AreaPath` | **Component** (leaf, flattened) and custom text **ADO Area Path** | 66 area nodes; board filters use component |
| `System.IterationPath` | **Sprint** (leaf iteration) and **Fix Version** or custom "PI" field (PI level) | Do not create a version per sprint |
| `Microsoft.VSTS.Scheduling.StoryPoints` | **Story Points** | Epic/Feature roll-up values exist (13,058 and 37,762 pts); the Jira Epic/Initiative should keep them in a custom number field, not Story Points, to avoid double counting in reports |
| `Microsoft.VSTS.Scheduling.RemainingWork`, `CompletedWork`, `OriginalEstimate` | Time tracking: Remaining Estimate, worklog (`timeSpentSeconds`), Original Estimate | Hours → seconds; Time Tracking must be enabled; one aggregate worklog per item is acceptable |
| `Microsoft.VSTS.Common.Priority` (1–4, 14,157 empty) | Priority | Map 1 Highest, 2 Medium or High (72% of items are 2 — pick the default deliberately), 3 Low, 4 Lowest; or create four priorities named after the ADO numbers |
| `Microsoft.VSTS.Common.Severity` (Bug) | Custom select **Severity** | Four values |
| `Microsoft.VSTS.Common.ValueArea` | Custom select **Value Area** | Present on 182 of 200 sampled |
| `Microsoft.VSTS.Common.StackRank` | Rank | Create issues in ascending StackRank order so the default bottom-ranking preserves the backlog order |
| `Custom.TechnicalSolution` | Custom multi-line field | 90 of 200 |
| `Custom.Foundinproduction`, `NonMobileFunctionality`, `Enhancement`, `DeploymentStage`, `ExpectedResults`, `Workaround` | Custom fields (select/checkbox/text) | Each populated in 21–74 of 200 sampled |
| Remaining ~130 custom fields | One custom text field **ADO Metadata** (JSON) or a table appended to the description | Includes the ~30 per-environment `MigrationStep*` fields (Migration Step has 100 fields); do not create Jira fields for them |
| `System.Parent` | Epic Link / Parent / Parent Link / Sub-task parent | See `5.2 and `7 |
| Attachments, comments | Attachments, comments | Comment author becomes the API user — prepend "[ADO author, date]" to the body |
| Boards, swimlanes, queries, dashboards | Boards + filters, quick filters, saved filters, dashboards | Not migrated by clothed-stability today; recreated by hand or by a later phase |

### 5.5 Links

| ADO link | Jira link type | Notes |
|---|---|---|
| `System.LinkTypes.Hierarchy-*` (Parent/Child) | Epic Link / Parent field / Sub-task parent | Not an issue link; see `5.2 |
| `System.LinkTypes.Related` | **Relates** | 263 in sample |
| `System.LinkTypes.Dependency-Forward/Reverse` (Successor/Predecessor) | **Blocks** / "is blocked by" | Predecessor blocks Successor. Check the direction when testing: ADO "Forward" = Successor |
| `System.LinkTypes.Duplicate-Forward/Reverse` | **Duplicate** | |
| `Microsoft.VSTS.Common.TestedBy-Forward/Reverse` | **Tests** / "is tested by" if the test app defines it; else Relates | |
| `Microsoft.VSTS.Common.Affects-*` | Relates | |
| `Hyperlink` | Remote link (`POST /rest/api/2/issue/{key}/remotelink`) | |
| `ArtifactLink` (commits, branches, PRs, builds) | Remote link to the GitLab object **after** the repositories are migrated | 1,862 in the 200-item sample (about 9 per item); a whole-project total could reach several hundred thousand. Decide scope first |
| `AttachedFile` | Attachment | See `7 |
| `System.LinkTypes.Remote.*` (cross-organisation) | Remote link or Relates | |

Create the needed link types if the instance lacks them (`GET /rest/api/2/issueLinkType` to check).

### 5.6 People

ADO identities carry `uniqueName` (email or alias) and `displayName`; the Army-side Jira may identify people by username (Data Center) or accountId (Cloud) and by a different email domain **(assumption)**. Needs a **user mapping file** (`ado uniqueName → Jira username/accountId`). Unmapped users should fall back to a configurable default assignee/reporter plus the original name stored in the issue text. Data Center: `GET /rest/api/2/user/search?username=`; Cloud: `GET /rest/api/3/user/search?query=`.

---

## 6. Setup checklist (AIE)

Do the administrative steps as a Jira administrator **before** running clothed-stability. Use a throwaway project to test the scheme on 20–50 items first.

**A. Discovery**
1. Confirm hosting (Data Center vs Cloud), Jira version and licensing (Advanced Roadmaps / Plans, test app, time tracking). Call `GET /rest/api/2/serverInfo` and record `version` and `deploymentType`.
2. Decide the project key (default proposal: **AIE**, 2–10 uppercase letters **(assumption)**) and the project lead.

**B. Global configuration**
3. **Issue types:** Initiative (Plans level), Epic, Story, Technical Enabler, Bug, Spike, Task, Sub-task; plus Case/Risk/Change Request/Release/Objective only if migrating into this project.
4. **Resolutions:** Done, Won't Do (use for ADO state Removed), Duplicate.
5. **Priorities:** Highest, High, Medium, Low, Lowest (or ADO 1–4).
6. **Link types:** Relates, Blocks, Duplicate, plus Tests if applicable.
7. **Custom fields** (create global, then add to screens and field configuration):

| Field | Type | Context |
|---|---|---|
| Story Points | Number | Story, Technical Enabler, Bug, Spike |
| Epic Name | Text (created by Jira Software) | Epic |
| Sprint, Epic Link, Rank | Created by Jira Software | – |
| Severity | Select (4 values) | Bug |
| Value Area | Select (Business, Architectural) **(assumption)** | Story, Technical Enabler, Bug, Epic |
| Acceptance Criteria | Multi-line text | Story, Technical Enabler, Bug |
| Definition of Done | Multi-line text | Story, Technical Enabler, Bug |
| Technical Solution | Multi-line text | Story, Technical Enabler |
| Found in Production | Select/checkbox | Bug |
| Deployment Stage | Select | Story, Technical Enabler, Bug |
| ADO Work Item ID | Number (searchable) | all |
| ADO Area Path | Text (single line) | all |
| ADO Created Date, ADO Created By | Date-time, text | all |
| ADO Metadata | Multi-line text | all |
| Portfolio roll-up points | Number | Initiative, Epic |

8. **Workflows** (`5.3): build the four workflows. Add global "to any status" transitions or a migration workflow scheme. Put Resolution on the transitions to Closed and Removed.
9. **Screens and field configurations:** create/create-edit/view screens including the custom fields; make Epic Name required only on Epic.
10. **Schemes:** issue type scheme (types in step 3), issue type screen scheme, workflow scheme (types → workflows), field configuration scheme, permission scheme (`7.4), notification scheme (consider **disabling notifications during import** — a 64k-issue import generates a flood).

**C. Project**
11. Create the project from the Scrum template (`POST /rest/api/2/project`, `projectTypeKey: software`, `projectTemplateKey` as in `1) or through the UI; associate the schemes from step 10.
12. **Components:** one per ADO team/area leaf (51 teams; 66 area nodes). **Versions:** one per PI (for example PI-11) if used as Fix Version.
13. **Initiative / Epic hierarchy (Plans):** add Initiative above Epic in Advanced Roadmaps → Hierarchy configuration **(assumption: Plans available)**.

**D. Boards and sprints**
14. Create one **Scrum board per sprint-owning team** (38) with a saved filter such as `project = AIE AND component in ("(Team 1) Tech Troopers")`; set **Estimation = Story Points**, **Time tracking** as the ADO taskboard does (Remaining Work).
15. Board columns: take the Stories board mapping (New, Refinement, [Technical Solution], Architectural Review, PO Review, Ready for Sprint, Development, In Deployment, Ready for Test, In Testing, PO Validation, Closed).
16. **Sprints** — recommended: **one shared sprint per ADO iteration** (for example "PI11-5"), because ADO iterations are shared by every team (all 38 teams use the same iteration nodes). A Jira sprint appears on any board whose filter contains its issues **(verify)**. One sprint set avoids 38× duplicates. Cadet Command's two-week iterations stay separate sprints. Create sprints only for the 189 dated leaf iterations that actually contain items.
17. Historical sprints must be played forward in chronological order: create → start → add issues → transition issues to final statuses → complete. Issues can only be moved into open or active sprints **(verify)**, so closed sprints can't be backfilled later.

**E. Optional second project:** business project (`projectTypeKey: business` + project-management template) for Risk, Change Request, Release, Situation Report, Objective, Requirement. Skip if AIE's 3.5% PMO volume is acceptable inside the Scrum project.

**F. Service account**
18. A dedicated migration user, with permissions in `7.4; treat its credentials like the PATs (environment variable only).
19. Run the validation calls in `7.3 and fix every reported gap before the first import.

---

## 7. Jira API surface for the clothed-stability Jira adapter

Endpoints below are for Jira **Data Center 9.x (REST v2)** unless noted; Cloud differences are in [`8](#8-data-center-vs-cloud). All requests need a bearer token or basic credentials; keep them in an environment variable like the existing `tokenEnvVar` pattern.

### 7.1 Write operations

| Purpose | Endpoint |
|---|---|
| Create project | `POST /rest/api/2/project` (body: `key`, `name`, `projectTypeKey`, `projectTemplateKey`, `lead`, `assigneeType`, optional `permissionScheme`, `notificationScheme`, `workflowScheme`, `issueTypeScheme`…) — normally done manually, see `6 |
| Create issue | `POST /rest/api/2/issue` |
| Bulk create | `POST /rest/api/2/issue/bulk` (`issueUpdates` array; Cloud caps at 50 per call **(verify for DC)**). Not transactional: check the per-item results |
| Update issue | `PUT /rest/api/2/issue/{key}` |
| Transition status | `GET /rest/api/2/issue/{key}/transitions` then `POST …/transitions` with `transition.id` and optional `fields.resolution` |
| Link issues | `POST /rest/api/2/issueLink` |
| Remote link (URLs, GitLab objects) | `POST /rest/api/2/issue/{key}/remotelink` |
| Comment | `POST /rest/api/2/issue/{key}/comment` |
| Attachment | `POST /rest/api/2/issue/{key}/attachments` with header `X-Atlassian-Token: no-check` and multipart form data |
| Worklog | `POST /rest/api/2/issue/{key}/worklog` |
| Components / versions | `POST /rest/api/2/component`, `POST /rest/api/2/version` |
| Create sprint | `POST /rest/agile/1.0/sprint` (`name`, `originBoardId`, `startDate`, `endDate`) |
| Start / close sprint | `PUT /rest/agile/1.0/sprint/{id}` with `state` `active` / `closed` (set `startDate`/`endDate` on start) |
| Move issues into a sprint | `POST /rest/agile/1.0/sprint/{id}/issue` (`issues` array; Cloud limit 50 per call) |
| Epic children | `POST /rest/agile/1.0/epic/{epicKey}/issue` or set the Epic Link field at creation |
| Rank | `PUT /rest/agile/1.0/issue/rank` (`rankBeforeIssue`/`rankAfterIssue`) |
| Create custom field | `POST /rest/api/2/field` **(verify for your DC version)** |

### 7.2 Read operations (discovery, ID resolution, idempotent re-runs)

| Purpose | Endpoint |
|---|---|
| Instance info | `GET /rest/api/2/serverInfo` |
| Who am I / auth check | `GET /rest/api/2/myself` |
| Search (resume checks, existence of ADO ID) | `GET|POST /rest/api/2/search` with JQL (`"ADO Work Item ID" = 1234`); paginate with `startAt`/`maxResults` |
| Issue types, fields, statuses, priorities, resolutions, link types | `GET /rest/api/2/issuetype`, `/field`, `/status`, `/priority`, `/resolution`, `/issueLinkType` |
| Create metadata (required fields per type) | `GET /rest/api/2/issue/createmeta/{projectKey}/issuetypes` and `…/{issueTypeId}` (8.4+) — the older `createmeta?expand=projects.issuetypes.fields` is deprecated **(verify)** |
| Project, components, versions | `GET /rest/api/2/project/{key}`, `/components`, `/versions` |
| Per-issue-type statuses of a project | `GET /rest/api/2/project/{key}/statuses` |
| Workflow scheme / workflows | `GET /rest/api/2/project/{key}/workflowscheme`, `GET /rest/api/2/workflow` **(verify)** |
| Transitions available now | `GET /rest/api/2/issue/{key}/transitions?expand=transitions.fields` |
| Permissions of the migration user | `GET /rest/api/2/mypermissions?projectKey=KEY&permissions=CREATE_ISSUES,EDIT_ISSUES,TRANSITION_ISSUES,…` |
| Users | `GET /rest/api/2/user/search` |
| Boards, config, sprints | `GET /rest/agile/1.0/board?projectKeyOrId=KEY`, `/board/{id}/configuration`, `/board/{id}/sprint`, `/sprint/{id}`, `/sprint/{id}/issue` |

### 7.3 Preflight validation the adapter should run (read-only)

Each check should report a clear pass/fail line, like the existing `validate` command does for ADO.

1. `serverInfo` reachable; version >= the minimum the guide was tested against; record `deploymentType`.
2. `myself` returns the expected service account (not anonymous).
3. `mypermissions` includes: BROWSE_PROJECTS, CREATE_ISSUES, EDIT_ISSUES, TRANSITION_ISSUES, ADD_COMMENTS, CREATE_ATTACHMENTS, LINK_ISSUES, ASSIGN_ISSUES, SCHEDULE_ISSUES, MANAGE_SPRINTS_PERMISSION, MODIFY_REPORTER (names per Jira permission keys; **verify** against the instance).
4. Project exists and `projectTypeKey` is `software` (and the board type is Scrum).
5. Every mapped issue type exists in `project/{key}/statuses`; every mapped ADO state has a Jira status and a transition path (walk `transitions` on a probe issue, or inspect the workflow).
6. Every custom field referenced by the field map exists and appears on the create screen (`createmeta`).
7. Priority, resolution, link type names resolve.
8. Components exist for every mapped area path (or the adapter is allowed to create them).
9. Boards exist for sprint-owning teams; sprints named in the iteration map exist or can be created.
10. Rate-limit probe: issue a few requests and read the `X-RateLimit-*` headers.

### 7.4 Permissions

Administrators perform schemes/workflows/custom fields (global **Administer Jira**). The migration account needs, in the project: Browse Projects, Create Issues, Edit Issues, Transition Issues, Assign Issues, Add Comments, Create Attachments, Link Issues, Schedule Issues, Manage Sprints, Modify Reporter (to set reporter), Delete Issues (only for rollback tests) **(assumption)**. Project/scheme creation via API requires **Administer Jira** (global) **(verify)**.

### 7.5 Rate limits and volume

| | Data Center | Cloud |
|---|---|---|
| Mechanism | Optional admin-enabled token-bucket limit on external REST requests (Basic auth, OAuth, JSESSIONID) with per-user buckets | Per-endpoint burst limits (per second), plus points-based hourly quotas for Forge/Connect/OAuth 3LO apps from 2 March 2026 |
| Signal | HTTP **429**; headers `X-RateLimit-Limit`, `-Remaining`, `-Interval-Seconds`, `-FillRate` | HTTP **429** with `Retry-After`, `X-RateLimit-*` |
| Action | Respect headers; ask the admin to exempt the migration account or raise limits | Backoff and retry on `Retry-After` |

Rough volume for AIE (all items): about 64,455 create calls (about 1,300 bulk calls at 50 per call), about 55,000 status transitions (43,000 completed, 3,500 in progress, 8,300 removed — more if the workflow needs several hops), about 120,600 comments, thousands of links, about 9,000 items with attachments **(assumption)**. Order of magnitude: **300,000+ requests**; at 3–5 requests per second that is roughly 16–28 hours of wall time. The existing `runWithConcurrency` helper and a `withRetry` wrapper honouring 429 are prerequisites (the architecture doc notes the ADO client does not yet use `withRetry`).

---

## 8. Data Center vs Cloud

| Topic | Data Center | Cloud |
|---|---|---|
| Team-managed projects | Not available | Available (avoid for AIE) |
| REST version | `/rest/api/2` (rich text = wiki markup) | `/rest/api/3` (rich text = Atlassian Document Format); `/rest/api/2` also exists |
| User identifier | username (e.g. `assignee: {name: "jdoe"}`) | accountId only (`assignee: {accountId: "…"}`) |
| Parent/Epic link | Epic Link custom field; sub-task `parent`; Advanced Roadmaps Parent Link custom field | Unified `parent` field for Epic, Story and Sub-task relationships |
| Create project templates | Scrum `gh-scrum-template`, Kanban `gh-kanban-template` | Scrum `gh-simplified-scrum-classic` (company-managed), `gh-simplified-agility-scrum` (team-managed) |
| Admin APIs for schemes/workflows | Limited: many scheme/workflow creation tasks are UI or app-based **(verify per version)** | Rich REST support for issue type schemes, workflow schemes, screens, field configurations |
| Search endpoint | `/rest/api/2/search` | `/rest/api/3/search` is being replaced by the token-paginated `/search/jql` **(verify)** |
| Bulk create | `/rest/api/2/issue/bulk` | `/rest/api/3/issue/bulk`, max 50 issues per call |
| Rate limiting | Admin-configurable, off by default **(verify)** | Platform-enforced |
| Auth | Personal access tokens or basic auth; OAuth 2.0 | API token (basic), OAuth 2.0 (3LO) |
| Network | On the Army network: custom CAs, proxies, no internet at runtime | Needs internet — likely unsuitable **(assumption)** |

The adapter should isolate these differences behind one interface (field formats for rich text and users, parent handling, search paging), consistent with the plugin design in `DYNAMIC_TARGET_PROMPT.md`.

---

## 9. Gaps and risks

1. **Original timestamps and authors.** The standard REST API does not let you set Created/Updated dates or impersonate authors **(verify)**. Mitigations: store originals in custom fields and in the description; for exact dates use Jira's CSV/JSON import run by an administrator, or a supported admin script. Decide before the first import because it changes the architecture.
2. **Workflow hops.** Each completed item needs at least one transition, often several; transitions add history entries dated *now*.
3. **Hierarchy depth.** Five ADO levels (Checkpoint, Epic, Feature, Story/Technical Enabler, Task) vs Jira's three. Advanced Roadmaps is assumed for the fourth level; Checkpoint/Interface need decisions.
4. **Non-nestable pairs** (Technical Enabler/User Story under their own type, about 415 items) and orphan Tasks (about 1,000) need fallback handling.
5. **Test management** (11,731 items) has no native Jira equivalent; see `5.2.
6. **Sprint history.** Issues can only be added to open/active sprints; past sprints must be replayed in order. Open items on past iterations (open items with a past iteration were not counted in this discovery) need a policy: carry into the current sprint, or leave in the backlog.
7. **Boards and queries.** 51 teams, 117 shared queries and 185 dashboards are not migrated by work-item copying. Plan manual or scripted recreation.
8. **ArtifactLinks** depend on the GitLab repository migration being done first and on a commit/PR id mapping.
9. **Attachment size limits** (Jira default is commonly 10 MB **(verify)**) and Army file-type restrictions.
10. **Rich text.** ADO HTML (including inline images in `Custom.Image` and description) must be converted; embedded images need re-uploading.
11. **Identity mapping** is unavoidable and may need the Army identity team.
12. **Notification storm** during import: disable notifications or use a scheme with no recipients.
13. **Permissions and lead time.** Scheme, workflow and field creation requires Jira administrators on the Army network; plan lead time.
14. **Process drift.** The org has 11 processes (including four forks of the AIE process); settings measured for AIE do not carry over to other projects.
15. **Idempotency.** Jira keys cannot be chosen. Re-runs must find existing issues by the ADO Work Item ID field (`search`) or by the ID-mapping store (the repo's unmerged ID-mapping branch, as noted in `DYNAMIC_TARGET_PROMPT.md`).
16. **Data currency.** Figures are from 2026-12-14; the project is still active (8,515 items created in the last 90 days). Re-run discovery before the migration.

---

## 10. Open questions for Nathan

1. Is the Army Jira **Data Center** (and which version), and is **Advanced Roadmaps / Plans** licensed? That decides Initiative vs fallback hierarchy.
2. Which test-management app (Xray, Zephyr, other) exists, if any, for the 11,731 test items?
3. One Scrum project for everything, or a second business project for Risk/Change Request/Release/Objective/Situation Report?
4. Shared sprints per iteration (recommended) or sprints per team board?
5. **Scope:** migrate all 64,455 items, or only open items (13,217), or open plus items changed in the last N months (14,319 changed in 90 days)? Should the 8,251 Removed items be dropped?
6. Must the original created/updated dates and authors be preserved (affects whether an administrator-run import is needed)?
7. How are users identified on the Army Jira (username, email domain), and who provides the mapping?
8. Should ArtifactLinks (commits, PRs, builds) be recreated as remote links to GitLab, and in which order relative to the repo migration?
9. Who administers schemes and workflows on the Army instance, and what is the lead time? Can clothed-stability be given project-level rights only?
10. Disposition of Checkpoint (16), Interface (25), Objective (1,755), Release (106), Case (705) and Migration Step (489).
11. Keep the "Technical Solution" board split as its own status?
12. Is the earlier `Custom.ReflectedWorkItemId` evidence from a previous migration, and should those references be preserved?

---

## Appendix A — Read-only ADO discovery calls

Run with a PAT that has read scope, api-version 7.1 (processes API uses `7.1-preview.2` in some org shapes). These are the calls used for this guide; the same calls profile any future source project. Analytics base: `https://analytics.dev.azure.com/{org}/{project}/_odata/v4.0-preview/`.

| Signal | Call |
|---|---|
| Project + process template | `GET {org}/_apis/projects/{project}?includeCapabilities=true` |
| Processes and inheritance | `GET {org}/_apis/work/processes` |
| Types, states, behaviours of the process | `GET {org}/_apis/work/processes/{processTypeId}/workitemtypes` and `…/behaviors` |
| Types with states (project) | `GET {org}/{project}/_apis/wit/workitemtypes` |
| Fields | `GET {org}/{project}/_apis/wit/fields` (custom = `Custom.*`) |
| Teams | `GET {org}/_apis/projects/{project}/teams?$top=200` |
| Per team: settings, iterations, backlog levels, boards | `GET {org}/{project}/{teamId}/_apis/work/teamsettings`, `…/teamsettings/iterations`, `…/backlogs`, `…/boards` (+ `boards/{id}` for columns/rows) |
| Area / iteration trees | `GET {org}/{project}/_apis/wit/classificationnodes/areas?$depth=6` and `/iterations` |
| Link types | `GET {org}/_apis/wit/workitemrelationtypes` |
| Queries, dashboards, wikis, test plans | `…/_apis/wit/queries?$depth=2`, `…/_apis/dashboard/dashboards`, `…/_apis/wiki/wikis`, `…/_apis/testplan/plans` |
| Counts by type/state/category | Analytics: `WorkItems?$apply=groupby((WorkItemType,StateCategory,State),aggregate($count as Count))` |
| Non-root iteration usage | Analytics: `filter(Iteration/IterationPath ne '{project}')/groupby((WorkItemType),aggregate($count as Count))` |
| Estimation fields | Analytics: `filter(StoryPoints ne null)/groupby((WorkItemType),…)` (also RemainingWork, Effort) |
| Parent/child pairs | Analytics: `filter(ParentWorkItemId ne null)/groupby((WorkItemType,Parent/WorkItemType),…)` |
| Relation types, attachments (sample) | `GET {org}/_apis/wit/workitems?ids=…&$expand=relations` (WIQL via `POST …/_apis/wit/wiql` to pick ids — read-only) |

*Proposal (not implemented):* add a `discover` command to the CLI that runs these calls, prints the signals in [`3](#3-decision-matrix-for-future-projects) and suggests a template.

## Appendix B — Sources

- Atlassian Support, "Creating Projects via REST API in Jira Server and Data Center" — template keys for software and business projects.
- Atlassian Developer, Jira Cloud platform REST API v3, "Projects" (Create project) — Cloud template keys and project types.
- Atlassian Developer, Jira Cloud rate limiting — burst limits, points-based quota, 429 handling.
- Atlassian Administering Jira (Data Center 11.3), "Improving instance stability with rate limiting" — token-bucket limits and `X-RateLimit-*` headers.
- Atlassian, Jira Software Data Center 9.17 REST API reference (agile) — board, sprint, epic, backlog and rank endpoints.
- Atlassian Developer, Jira Software Cloud REST API, Sprint — move-issues limit of 50 per request.
