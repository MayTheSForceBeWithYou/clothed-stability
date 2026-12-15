/* eslint-disable @typescript-eslint/no-deprecated --
 * MigrationStatus and MigrationResult are deprecated in favour of RunItemStatus
 * and the run report. They stay until IMigrator is retired with the orchestrator
 * (SPEC.md section 15.3, phase 3). Suppressed here rather than un-deprecated, so
 * the warning keeps firing for any NEW use.
 */
import type { MigrationResult } from '@clothed-stability/core';
import type { AdoWorkItem, IAdoClient } from '@clothed-stability/ado-client';
import { runWithConcurrency, type Logger } from '@clothed-stability/utils';
import type { IMigrator } from './types.js';

const SOURCE_WIQL =
  'SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project ORDER BY [System.Id] ASC';

export class WorkItemMigrator implements IMigrator {
  readonly name = 'WorkItemMigrator';

  constructor(
    private readonly source: IAdoClient,
    private readonly sourceProject: string,
    private readonly target: IAdoClient,
    private readonly targetProject: string,
    private readonly logger: Logger,
    private readonly concurrency: number = 1,
  ) {}

  async run(dryRun: boolean): Promise<MigrationResult[]> {
    this.logger.info({ sourceProject: this.sourceProject }, 'Querying source work items');
    const workItems = await this.source.queryWorkItems(this.sourceProject, SOURCE_WIQL);
    this.logger.info({ count: workItems.length }, 'Found work items to migrate');

    if (workItems.length === 0) {
      return [];
    }

    const results: MigrationResult[] = [];
    await runWithConcurrency(workItems, this.concurrency, async (item) => {
      const result = await this.migrateOne(item, dryRun);
      results.push(result);
    });

    const succeeded = results.filter((r) => r.status === 'completed').length;
    const failed = results.filter((r) => r.status === 'failed').length;
    const skipped = results.filter((r) => r.status === 'skipped').length;
    this.logger.info({ total: results.length, succeeded, failed, skipped }, 'Migration complete');

    return results;
  }

  private async migrateOne(item: AdoWorkItem, dryRun: boolean): Promise<MigrationResult> {
    if (dryRun) {
      this.logger.info(
        { sourceId: item.id, title: item.title, type: item.type },
        '[dry-run] Would migrate work item',
      );
      return { sourceId: item.id, status: 'skipped' };
    }

    try {
      const fields = buildFields(item, this.sourceProject, this.targetProject);
      const created = await this.target.createWorkItem(this.targetProject, item.type, fields);
      this.logger.info(
        { sourceId: item.id, targetId: created.id, title: item.title },
        'Migrated work item',
      );
      return { sourceId: item.id, targetId: created.id, status: 'completed' };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      this.logger.error({ sourceId: item.id, error }, 'Failed to migrate work item');
      return { sourceId: item.id, status: 'failed', error };
    }
  }
}

function buildFields(
  item: AdoWorkItem,
  sourceProject: string,
  targetProject: string,
): Record<string, unknown> {
  const fields: Record<string, unknown> = {
    'System.Title': item.title,
  };

  if (item.state) fields['System.State'] = item.state;
  if (item.description) fields['System.Description'] = item.description;
  if (item.tags && item.tags.length > 0) fields['System.Tags'] = item.tags.join('; ');
  if (item.assignedTo) fields['System.AssignedTo'] = item.assignedTo;
  if (item.areaPath)
    fields['System.AreaPath'] = rewriteProjectPath(item.areaPath, sourceProject, targetProject);
  if (item.iterationPath)
    fields['System.IterationPath'] = rewriteProjectPath(
      item.iterationPath,
      sourceProject,
      targetProject,
    );

  return fields;
}

/**
 * Rewrites the leading project node of an Azure DevOps classification path.
 *
 * Area and iteration paths are backslash-delimited and always start with the
 * project name. A plain `String.replace` would rewrite the first *substring*
 * match anywhere in the path, so a project whose name also appears inside a
 * child node (e.g. project `AIE` in `AIE\AIE-Platform`) was rewritten wrongly.
 */
function rewriteProjectPath(path: string, sourceProject: string, targetProject: string): string {
  const segments = path.split('\\');
  if (segments[0] !== sourceProject) {
    return path;
  }
  segments[0] = targetProject;
  return segments.join('\\');
}
