import type { IAdoClient } from '@clothed-stability/ado-client';
import type { Logger } from '@clothed-stability/utils';
import { runWithConcurrency } from '@clothed-stability/utils';
import { buildFieldsFromChange } from './field-builder.js';
import type { UpdatePlan, UpdateResult } from './types.js';

export interface ExecuteOptions {
  dryRun: boolean;
  concurrency: number;
  continueOnError: boolean;
}

export async function executeUpdates(
  client: IAdoClient,
  project: string,
  plans: UpdatePlan[],
  opts: ExecuteOptions,
  logger: Logger,
): Promise<UpdateResult[]> {
  const results: UpdateResult[] = [];

  await runWithConcurrency(plans, opts.concurrency, async (plan) => {
    const item = plan.workItem;

    if (plan.status === 'skipped') {
      const result: UpdateResult = {
        id: item.id,
        title: item.title,
        type: item.type,
        status: 'skipped',
      };
      if (plan.skipReason !== undefined) result.skipReason = plan.skipReason;
      results.push(result);
      return;
    }

    if (opts.dryRun) {
      logger.info({ id: item.id, title: item.title }, '[dry-run] Would update work item');
      // NOTE: dry-run deliberately still reports 'updated' here. Introducing a
      // distinct 'would-update' status changes the report schema, and the
      // source/target plugin spec defines the run-status vocabulary for every
      // domain — see audit item A5. Left unchanged so it is named once.
      results.push({ id: item.id, title: item.title, type: item.type, status: 'updated' });
      return;
    }

    try {
      const fields = buildFieldsFromChange(plan);
      await client.updateWorkItem(project, item.id, fields);
      logger.info({ id: item.id, title: item.title }, 'Updated work item');
      results.push({ id: item.id, title: item.title, type: item.type, status: 'updated' });
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      logger.error({ id: item.id, error }, 'Failed to update work item');

      if (!opts.continueOnError) {
        throw err;
      }

      results.push({ id: item.id, title: item.title, type: item.type, status: 'failed', error });
    }
  });

  return results;
}
