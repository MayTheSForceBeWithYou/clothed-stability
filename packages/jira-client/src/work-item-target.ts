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
  CanonicalWorkItem,
  DomainCapabilities,
  PreflightReport,
  TargetAdapter,
  UpsertOutcome,
  WorkItemMapping,
} from '@clothed-stability/core';
import { JiraClient } from './client.js';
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
 * Comments, attachments, links and history are not written yet -- and crucially
 * the ADO *source* does not extract them either, so there is nothing to write.
 * Claiming them would suppress the warning that content is being dropped.
 */
function targetCapabilities(): DomainCapabilities {
  return {
    ...noCapabilities(),
    hierarchy: true,
    customFields: true,
    idempotentUpsert: true,
    dryRunPreflight: true,
  };
}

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

/** Content this adapter cannot yet write, reported rather than dropped silently. */
function droppedContentWarnings(item: CanonicalWorkItem): string[] {
  const warnings: string[] = [];
  if (item.comments.length > 0) {
    warnings.push(`dropped ${String(item.comments.length)} comment(s): not yet implemented`);
  }
  if (item.attachments.length > 0) {
    warnings.push(`dropped ${String(item.attachments.length)} attachment(s): not yet implemented`);
  }
  if (item.links.length > 0) {
    warnings.push(`dropped ${String(item.links.length)} link(s): not yet implemented`);
  }
  if (item.revisions.length > 0) {
    warnings.push(
      `dropped ${String(item.revisions.length)} revision(s): Jira's changelog is ` +
        'system-generated and cannot be recreated',
    );
  }
  return warnings;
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

      return {
        action: 'created',
        targetId: created.key,
        ...(created.self !== undefined ? { targetUrl: created.self } : {}),
        ...(warnings.length > 0 ? { warnings } : {}),
      };
    },
  };
}
