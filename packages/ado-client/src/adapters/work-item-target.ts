import { noCapabilities } from '@clothed-stability/core';
import type {
  AdapterContext,
  CanonicalWorkItem,
  DomainCapabilities,
  PreflightReport,
  TargetAdapter,
  UpsertOutcome,
} from '@clothed-stability/core';
import type { IAdoClient } from '../types.js';
import { toAdoFields, toCanonicalUser } from './mapping.js';
import { readAdoField } from '../work-item.js';
import { clientFromContext, projectFromContext } from './context.js';
import type { AdoWorkItem } from '../work-item.js';

/**
 * Azure DevOps work-item target adapter.
 *
 * Preserves the behaviour of the previous ADO-to-ADO path exactly: the same
 * fields, mapped from the same source values, written with one `createWorkItem`
 * per item. The differences are that paths are rewritten segment-wise, identities
 * prefer `uniqueName`, and a dry run reports rather than writes.
 */

export interface AdoWorkItemTargetOptions {
  /**
   * Test seam. Production builds the client from the adapter context, which is
   * what keeps the adapter stateless and registerable.
   */
  readonly clientFactory?: (ctx: AdapterContext) => IAdoClient;
}

/**
 * Capabilities describe **this adapter**, not Azure DevOps. `idempotentUpsert`
 * is true because `upsert` updates when given an existing target id -- the
 * journal that supplies one arrives in phase 4.
 */
function targetCapabilities(): DomainCapabilities {
  return {
    ...noCapabilities(),
    customFields: true,
    idempotentUpsert: true,
    dryRunPreflight: true,
  };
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
      `dropped ${String(item.revisions.length)} revision(s): history cannot be recreated`,
    );
  }
  return warnings;
}

/**
 * Compares one field we would write against the target's current value.
 *
 * Identity fields need normalising: ADO *returns* `System.AssignedTo` as an
 * object but *accepts* a unique name string, so a raw comparison would report
 * every assigned item as changed and issue a pointless revision.
 */
function fieldMatches(current: AdoWorkItem, key: string, desired: unknown): boolean {
  const actual = readAdoField(current, key);

  if (key === 'System.AssignedTo') {
    const user = toCanonicalUser(actual);
    if (user === undefined) return desired === undefined;
    return desired === user.uniqueName || desired === user.displayName;
  }

  if (key === 'System.Tags') {
    const split = (value: unknown): string[] =>
      typeof value === 'string'
        ? value
            .split(';')
            .map((t) => t.trim())
            .filter(Boolean)
            .sort((a, b) => a.localeCompare(b))
        : [];
    return JSON.stringify(split(actual)) === JSON.stringify(split(desired));
  }

  return actual === desired;
}

export function createAdoWorkItemTarget(
  options: AdoWorkItemTargetOptions = {},
): TargetAdapter<CanonicalWorkItem> {
  const clientFor = options.clientFactory ?? clientFromContext;

  return {
    descriptor: { kind: 'azure-devops-cloud', domain: 'workItems', role: 'target' },
    capabilities: targetCapabilities(),

    async preflight(ctx: AdapterContext): Promise<PreflightReport> {
      if (ctx.connection.token.length === 0) {
        return {
          ok: false,
          problems: [`systems."${ctx.systemName}": no credential was resolved`],
          warnings: [],
        };
      }

      try {
        projectFromContext(ctx);
        await clientFor(ctx).validateConnection();
        return { ok: true, problems: [], warnings: [], detectedVersion: 'Azure DevOps Cloud' };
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
    },

    async upsert(
      ctx: AdapterContext,
      item: CanonicalWorkItem,
      existingTargetId: string | undefined,
    ): Promise<UpsertOutcome> {
      const warnings = droppedContentWarnings(item);
      const project = projectFromContext(ctx);
      const client = clientFor(ctx);
      const fields = toAdoFields(item, project);

      if (ctx.dryRun) {
        ctx.logger.info(
          { sourceId: item.ref.id, title: item.title, type: item.type },
          existingTargetId === undefined
            ? '[dry-run] Would create work item'
            : '[dry-run] Would update work item',
        );
        return {
          action: existingTargetId === undefined ? 'would-create' : 'would-update',
          targetId: existingTargetId ?? `<new ${item.type}>`,
          ...(warnings.length > 0 ? { warnings } : {}),
        };
      }

      if (existingTargetId !== undefined) {
        const numericId = Number(existingTargetId);
        if (!Number.isInteger(numericId)) {
          throw new Error(
            `Azure DevOps target id "${existingTargetId}" is not a work item id. ` +
              'The journal may hold a mapping from a different target system.',
          );
        }

        // What `idempotentUpsert` actually promises: a re-run that changes
        // nothing must issue no write. One read is cheaper than a redundant
        // revision on every item of a re-run, and ADO revisions are permanent.
        const current = await client.getWorkItem(project, numericId);
        const unchanged = Object.entries(fields).every(([key, value]) =>
          fieldMatches(current, key, value),
        );
        if (unchanged) {
          return {
            action: 'unchanged',
            targetId: existingTargetId,
            ...(warnings.length > 0 ? { warnings } : {}),
          };
        }

        // updateWorkItem takes scalars only; the canonical mapping produces them.
        const scalarFields: Record<string, string | number | boolean | null> = {};
        for (const [key, value] of Object.entries(fields)) {
          scalarFields[key] =
            typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
              ? value
              : null;
        }

        const updated = await client.updateWorkItem(project, numericId, scalarFields);
        return {
          action: 'updated',
          targetId: String(updated.id),
          ...(warnings.length > 0 ? { warnings } : {}),
        };
      }

      const created = await client.createWorkItem(project, item.type, fields);
      return {
        action: 'created',
        targetId: String(created.id),
        ...(warnings.length > 0 ? { warnings } : {}),
      };
    },
  };
}
