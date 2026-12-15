import {
  noCapabilities,
  parseWorkItemMapping,
  resolutionFor,
  resolveIssueType,
  resolveStatus,
  resolveUser,
  userMappingKey,
} from '@clothed-stability/core';
import type {
  AdapterContext,
  CanonicalLink,
  CanonicalWorkItem,
  LinkPassEntry,
  LinkPassResult,
  TargetIdResolver,
  DomainCapabilities,
  PreflightReport,
  TargetAdapter,
  UpsertOutcome,
  WorkItemMapping,
} from '@clothed-stability/core';
import { JiraClient } from './client.js';
import { isArtifactLink } from '@clothed-stability/core';
import type { IJiraClient } from './types.js';

/**
 * Jira Data Center work-item target.
 *
 * The constraint that shapes this adapter: **Jira cannot create an issue in an
 * arbitrary status.** An issue is created in its workflow's initial status and
 * must then be *transitioned*. A target status the workflow cannot reach is
 * therefore a configuration error, and one that must be found at preflight --
 * discovering it on item 4,000 of 49,063 would leave thousands of issues in the
 * wrong status with no bulk fix.
 */

export interface JiraWorkItemTargetOptions {
  /** Test seam. Production builds the client from the adapter context. */
  readonly clientFactory?: (ctx: AdapterContext) => IJiraClient;
}

/**
 * Capabilities describe **this adapter**.
 *
 * `history` stays false: Jira's changelog is system-generated and cannot be
 * recreated, so revisions are reported as dropped rather than claimed.
 */
function targetCapabilities(): DomainCapabilities {
  return {
    ...noCapabilities(),
    comments: true,
    attachments: true,
    links: true,
    hierarchy: true,
    customFields: true,
    idempotentUpsert: true,
    dryRunPreflight: true,
  };
}

/**
 * Jira's default attachment limit on Data Center. Oversized files are skipped
 * with a report entry rather than failing the item: one 60 MB video should not
 * stop a 49,063-item migration.
 */
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

/**
 * Canonical link kinds to Jira link type names.
 *
 * Hierarchy is deliberately absent: parent/child is a *field* in Jira
 * (`parent`), not a link, and the shapes do not correspond -- Jira's hierarchy is
 * three levels where ADO's is arbitrary. Hierarchy beyond what Jira models is
 * reported as flattened, per SPEC.md section 11.1.
 */
const LINK_KIND_TO_JIRA: Readonly<Record<string, string>> = {
  related: 'Relates',
  duplicate: 'Duplicate',
  blocks: 'Blocks',
  'blocked-by': 'Blocks',
  predecessor: 'Blocks',
  successor: 'Blocks',
  tests: 'Tests',
  'tested-by': 'Tests',
};

/** Kinds where the canonical direction is the reverse of Jira's inward/outward. */
const REVERSED_KINDS = new Set(['blocked-by', 'predecessor', 'tested-by']);

function clientFromContext(ctx: AdapterContext): IJiraClient {
  const auth =
    ctx.connection.authScheme === 'basic'
      ? {
          type: 'basic' as const,
          username: ctx.connection.username ?? '',
          token: ctx.connection.token,
        }
      : { type: 'bearer' as const, token: ctx.connection.token };

  return new JiraClient({
    baseUrl: ctx.connection.baseUrl,
    auth,
    fetchFn: ctx.fetchFn,
    logger: ctx.logger,
  });
}

function projectKeyFromContext(ctx: AdapterContext): string {
  const key = ctx.connection.settings['projectKey'];
  if (key === undefined || key.length === 0) {
    throw new Error(`systems."${ctx.systemName}": "projectKey" is required for a Jira system.`);
  }
  return key;
}

function mappingFromContext(ctx: AdapterContext): WorkItemMapping {
  const parsed = parseWorkItemMapping(ctx.mapping);
  if (parsed.mapping === undefined) {
    throw new Error(
      `config.domains.workItems.mapping is invalid: ` +
        parsed.problems.map((p) => p.message).join('; '),
    );
  }
  return parsed.mapping;
}

/** Content this adapter genuinely cannot write, reported rather than dropped silently. */
function droppedContentWarnings(item: CanonicalWorkItem): string[] {
  const warnings: string[] = [];

  if (item.revisions.length > 0) {
    warnings.push(
      `dropped ${String(item.revisions.length)} revision(s): Jira's changelog is ` +
        'system-generated and cannot be recreated',
    );
  }

  // Commits, pull requests, builds and branches have no Jira equivalent. They are
  // the dominant relation in the measured source, so saying so matters.
  const artifactLinks = item.links.filter(isArtifactLink).length;
  if (artifactLinks > 0) {
    warnings.push(
      `dropped ${String(artifactLinks)} source-control link(s): commits, pull requests ` +
        'and builds have no Jira equivalent',
    );
  }

  return warnings;
}

/** Jira link type for a canonical kind, with the direction Jira expects. */
export function jiraLinkFor(
  link: CanonicalLink,
): { readonly type: string; readonly reversed: boolean } | undefined {
  const type = LINK_KIND_TO_JIRA[link.kind];
  if (type === undefined) return undefined;
  return { type, reversed: REVERSED_KINDS.has(link.kind) };
}

/**
 * Builds the Jira field map for one canonical item.
 *
 * `description` is passed through as-is: Data Center accepts wiki markup and
 * HTML, and converting ADO HTML is a separate concern from field mapping.
 */
export function toJiraFields(
  item: CanonicalWorkItem,
  mapping: WorkItemMapping,
  projectKey: string,
  issueType: string,
): Record<string, unknown> {
  const fields: Record<string, unknown> = {
    project: { key: projectKey },
    issuetype: { name: issueType },
    summary: item.title,
  };

  if (item.description !== undefined) fields['description'] = item.description.value;

  const labels: string[] = [...item.tags];

  // Area path: the leaf is the meaningful node; the root is the ADO project.
  if (item.areaPath !== undefined && item.areaPath.length > 1) {
    const leaf = item.areaPath[item.areaPath.length - 1];
    if (leaf !== undefined) {
      if (mapping.areaPathStrategy === 'component') {
        fields['components'] = [{ name: leaf }];
      } else if (mapping.areaPathStrategy === 'label') {
        labels.push(leaf.replace(/\s+/g, '-'));
      }
    }
  }

  // Iteration: sprints belong to a board and need ids, so the default is a label.
  if (item.iterationPath !== undefined && item.iterationPath.length > 1) {
    const leaf = item.iterationPath[item.iterationPath.length - 1];
    if (leaf !== undefined && mapping.iterationPathStrategy === 'label') {
      labels.push(leaf.replace(/\s+/g, '-'));
    }
  }

  if (labels.length > 0) fields['labels'] = [...new Set(labels)];

  if (item.assignedTo !== undefined) {
    const resolved = resolveUser(mapping, userMappingKey(item.assignedTo));
    // `{}` means "leave unassigned"; the `user` key is present only when mapped.
    if ('user' in resolved) {
      // Data Center identifies users by name, not accountId.
      fields['assignee'] = { name: resolved.user };
    }
  }

  if (item.priority !== undefined) fields['priority'] = { id: String(item.priority) };

  // Routed custom fields, by ADO reference name.
  for (const [sourceField, targetField] of Object.entries(mapping.fields)) {
    const value = item.extensions?.[sourceField];
    if (value !== undefined) fields[targetField] = value;
  }

  return fields;
}

export function createJiraWorkItemTarget(
  options: JiraWorkItemTargetOptions = {},
): TargetAdapter<CanonicalWorkItem> {
  const clientFor = options.clientFactory ?? clientFromContext;

  /**
   * Writes comments.
   *
   * Jira attributes every comment to the authenticating account, so the original
   * author and timestamp are prefixed into the body. That is ugly, and it is the
   * only faithful option without impersonation rights.
   */
  async function writeComments(
    client: IJiraClient,
    issueKey: string,
    item: CanonicalWorkItem,
    warnings: string[],
  ): Promise<void> {
    for (const comment of item.comments) {
      const who = comment.author.uniqueName ?? comment.author.displayName;
      const when = comment.createdAt.toISOString().slice(0, 10);
      try {
        await client.addComment(
          issueKey,
          `_Migrated from Azure DevOps — ${who}, ${when}_\n\n${comment.body.value}`,
        );
      } catch (error: unknown) {
        warnings.push(
          `comment ${comment.sourceId} could not be added: ` +
            (error instanceof Error ? error.message : String(error)),
        );
      }
    }
  }

  /**
   * Uploads attachments, fetching each from the source through the context.
   *
   * A failure here never fails the item: the issue already exists, and losing one
   * file is better than aborting a run and leaving the rest unmigrated.
   */
  async function writeAttachments(
    client: IJiraClient,
    ctx: AdapterContext,
    issueKey: string,
    item: CanonicalWorkItem,
    warnings: string[],
  ): Promise<void> {
    if (item.attachments.length === 0) return;

    if (ctx.fetchAttachment === undefined) {
      warnings.push(
        `dropped ${String(item.attachments.length)} attachment(s): the source cannot supply ` +
          'attachment content in this run',
      );
      return;
    }

    for (const attachment of item.attachments) {
      if (attachment.sizeBytes !== undefined && attachment.sizeBytes > MAX_ATTACHMENT_BYTES) {
        warnings.push(
          `skipped attachment "${attachment.name}" (${String(attachment.sizeBytes)} bytes): ` +
            `over the ${String(MAX_ATTACHMENT_BYTES)}-byte limit`,
        );
        continue;
      }

      try {
        const content = await ctx.fetchAttachment(attachment);
        if (content.bytes.byteLength > MAX_ATTACHMENT_BYTES) {
          warnings.push(
            `skipped attachment "${attachment.name}" (${String(content.bytes.byteLength)} bytes): ` +
              'over the limit',
          );
          continue;
        }
        await client.addAttachment(issueKey, content.name, content.bytes, content.contentType);
      } catch (error: unknown) {
        warnings.push(
          `attachment "${attachment.name}" could not be migrated: ` +
            (error instanceof Error ? error.message : String(error)),
        );
      }
    }
  }

  /**
   * Moves an issue into its mapped status.
   *
   * Only transitions reachable from the issue's *current* status are offered, so
   * an unreachable target status is reported rather than silently skipped --
   * leaving an issue in the initial status while the report claims success would
   * be worse than failing.
   */
  async function applyStatus(
    client: IJiraClient,
    issueKey: string,
    item: CanonicalWorkItem,
    mapping: WorkItemMapping,
    warnings: string[],
  ): Promise<void> {
    const target = resolveStatus(mapping, item.state, item.ref.id);
    if ('problem' in target) {
      if (mapping.onUnmappedState === 'fail') throw new Error(target.problem);
      warnings.push(target.problem);
      return;
    }

    const transitions = await client.getTransitions(issueKey);
    const match = transitions.find((t) => t.to.name.toLowerCase() === target.status.toLowerCase());

    if (match === undefined) {
      const available = transitions.map((t) => t.to.name).join(', ');
      throw new Error(
        `cannot transition ${issueKey} to "${target.status}": the workflow offers ` +
          `${available.length > 0 ? available : '(no transitions)'}. ` +
          'Add an "all statuses to X" global transition, or use a migration workflow scheme.',
      );
    }

    // Jira requires a resolution on the transition screen for Done statuses.
    const needsResolution =
      match.to.name.toLowerCase().includes('clos') || match.to.name.toLowerCase().includes('done');
    await client.transitionIssue(
      issueKey,
      match.id,
      needsResolution ? { resolution: { name: resolutionFor(mapping, item.state) } } : undefined,
    );
  }

  return {
    descriptor: { kind: 'jira', domain: 'workItems', role: 'target' },
    capabilities: targetCapabilities(),

    async preflight(ctx: AdapterContext): Promise<PreflightReport> {
      const problems: string[] = [];
      const warnings: string[] = [];

      if (ctx.connection.token.length === 0) {
        return {
          ok: false,
          problems: [`systems."${ctx.systemName}": no credential was resolved`],
          warnings: [],
        };
      }

      if (ctx.connection.deployment === 'cloud') {
        return {
          ok: false,
          problems: [
            `systems."${ctx.systemName}": Jira Cloud is not implemented in this build. ` +
              'Cloud needs REST v3, Atlassian Document Format for rich text and accountId ' +
              'identities; this build targets Data Center (REST v2, wiki markup, named users). ' +
              'Set deployment to "datacenter", or raise it as work.',
          ],
          warnings: [],
        };
      }

      let projectKey: string;
      let mapping: WorkItemMapping;
      try {
        projectKey = projectKeyFromContext(ctx);
        mapping = mappingFromContext(ctx);
      } catch (error: unknown) {
        return {
          ok: false,
          problems: [error instanceof Error ? error.message : String(error)],
          warnings: [],
        };
      }

      const client = clientFor(ctx);

      let detectedVersion = 'unknown';
      try {
        const info = await client.serverInfo();
        detectedVersion = `Jira ${info.version} (${info.deploymentType})`;

        // Declared vs actual: a wrong declaration silently selects the wrong API.
        if (info.deploymentType.toLowerCase() === 'cloud') {
          problems.push(
            `systems."${ctx.systemName}": declared deployment is Data Center but the server ` +
              'reports Cloud. Jira Cloud is not implemented in this build.',
          );
        }
      } catch (error: unknown) {
        return {
          ok: false,
          problems: [
            `systems."${ctx.systemName}": connection failed: ` +
              (error instanceof Error ? error.message : String(error)),
          ],
          warnings: [],
        };
      }

      try {
        const project = await client.getProject(projectKey);
        const available = new Set(project.issueTypes.map((t) => t.name.toLowerCase()));

        // Every mapped issue type must exist, or the first item of that type fails.
        for (const issueType of new Set(Object.values(mapping.types))) {
          if (!available.has(issueType.toLowerCase())) {
            problems.push(
              `config.domains.workItems.mapping.types: issue type "${issueType}" does not ` +
                `exist in Jira project "${projectKey}". Available: ` +
                `${project.issueTypes.map((t) => t.name).join(', ')}.`,
            );
          }
        }

        if (Object.keys(mapping.types).length === 0) {
          warnings.push(
            'config.domains.workItems.mapping.types is empty; every source type will be ' +
              'unmapped. With onUnmappedType "fail" the run will stop on the first item.',
          );
        }
        if (Object.keys(mapping.states).length === 0) {
          warnings.push('config.domains.workItems.mapping.states is empty; no status will be set.');
        }
      } catch (error: unknown) {
        problems.push(
          `systems."${ctx.systemName}": cannot read project "${projectKey}": ` +
            (error instanceof Error ? error.message : String(error)),
        );
      }

      return {
        ok: problems.length === 0,
        detectedVersion,
        problems,
        warnings,
      };
    },

    /**
     * Creates issue links, once every issue exists.
     *
     * A second pass is unavoidable: a link's target may not have been migrated
     * when its source was, so resolving inline would drop every forward
     * reference. Unresolvable targets are counted and reported, never silently
     * dropped -- a link to an item outside the migration scope is a real loss the
     * operator should see.
     */
    async linkPass(
      ctx: AdapterContext,
      entries: readonly LinkPassEntry[],
      resolve: TargetIdResolver,
    ): Promise<LinkPassResult> {
      const client = clientFor(ctx);
      const warnings: string[] = [];
      let created = 0;
      let skipped = 0;

      const unmappedKinds = new Set<string>();
      let outOfScope = 0;

      for (const entry of entries) {
        for (const link of entry.links) {
          // Source-control artifacts have no Jira equivalent; already reported
          // per item by droppedContentWarnings.
          if (isArtifactLink(link)) {
            skipped += 1;
            continue;
          }

          const jiraLink = jiraLinkFor(link);
          if (jiraLink === undefined) {
            // parent/child are a field in Jira, not a link.
            unmappedKinds.add(link.kind);
            skipped += 1;
            continue;
          }

          const otherKey = resolve(link.target);
          if (otherKey === undefined) {
            outOfScope += 1;
            skipped += 1;
            continue;
          }

          const [inward, outward] = jiraLink.reversed
            ? [otherKey, entry.targetId]
            : [entry.targetId, otherKey];

          if (ctx.dryRun) {
            created += 1;
            continue;
          }

          try {
            await client.createIssueLink(jiraLink.type, inward, outward, link.comment);
            created += 1;
          } catch (error: unknown) {
            skipped += 1;
            warnings.push(
              `link ${entry.targetId} -> ${otherKey} (${jiraLink.type}) failed: ` +
                (error instanceof Error ? error.message : String(error)),
            );
          }
        }
      }

      if (unmappedKinds.size > 0) {
        warnings.push(
          `skipped link kinds with no Jira equivalent: ${[...unmappedKinds].sort().join(', ')}. ` +
            'Parent/child is a field in Jira, not a link, and Jira models three ' +
            'hierarchy levels where Azure DevOps allows more.',
        );
      }
      if (outOfScope > 0) {
        warnings.push(
          `skipped ${String(outOfScope)} link(s) whose target was not migrated; ` +
            'they point outside the scope of this run.',
        );
      }

      return { created, skipped, warnings };
    },

    async upsert(
      ctx: AdapterContext,
      item: CanonicalWorkItem,
      existingTargetId: string | undefined,
    ): Promise<UpsertOutcome> {
      const warnings = droppedContentWarnings(item);
      const projectKey = projectKeyFromContext(ctx);
      const mapping = mappingFromContext(ctx);
      const client = clientFor(ctx);

      const typeResult = resolveIssueType(mapping, item.type, item.ref.id);
      if ('problem' in typeResult) {
        if (mapping.onUnmappedType === 'fail') throw new Error(typeResult.problem);
        warnings.push(typeResult.problem);
        return {
          action: ctx.dryRun ? 'would-create' : 'unchanged',
          targetId: existingTargetId ?? `<unmapped ${item.type}>`,
          warnings,
        };
      }

      const fields = toJiraFields(item, mapping, projectKey, typeResult.issueType);

      if (ctx.dryRun) {
        ctx.logger.info(
          { sourceId: item.ref.id, issueType: typeResult.issueType, summary: item.title },
          existingTargetId === undefined
            ? '[dry-run] Would create Jira issue'
            : '[dry-run] Would update Jira issue',
        );
        return {
          action: existingTargetId === undefined ? 'would-create' : 'would-update',
          targetId: existingTargetId ?? `<new ${typeResult.issueType}>`,
          ...(warnings.length > 0 ? { warnings } : {}),
        };
      }

      if (existingTargetId !== undefined) {
        const current = await client.getIssue(existingTargetId);
        const unchanged =
          current.fields['summary'] === item.title &&
          (item.description === undefined ||
            current.fields['description'] === item.description.value);

        if (unchanged) {
          return {
            action: 'unchanged',
            targetId: existingTargetId,
            ...(warnings.length > 0 ? { warnings } : {}),
          };
        }

        // project and issuetype cannot be changed by an update.
        const updatable = Object.fromEntries(
          Object.entries(fields).filter(([key]) => key !== 'project' && key !== 'issuetype'),
        );
        await client.updateIssue(existingTargetId, updatable);
        await applyStatus(client, existingTargetId, item, mapping, warnings);

        return {
          action: 'updated',
          targetId: existingTargetId,
          ...(warnings.length > 0 ? { warnings } : {}),
        };
      }

      const created = await client.createIssue(fields);
      // Created in the workflow's initial status; move it to the mapped one.
      await applyStatus(client, created.key, item, mapping, warnings);
      await writeComments(client, created.key, item, warnings);
      await writeAttachments(client, ctx, created.key, item, warnings);

      return {
        action: 'created',
        targetId: created.key,
        ...(created.self !== undefined ? { targetUrl: created.self } : {}),
        ...(warnings.length > 0 ? { warnings } : {}),
      };
    },
  };
}
