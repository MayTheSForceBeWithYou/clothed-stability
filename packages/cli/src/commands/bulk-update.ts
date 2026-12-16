import type { Command } from 'commander';
import { loadConfigFromFile, resolveAuth } from '@clothed-stability/core';
import { AdoClient } from '@clothed-stability/ado-client';
import {
  loadSpecFromFile,
  selectWorkItems,
  planUpdates,
  executeUpdates,
  buildReport,
  printSummary,
  writeReport,
} from '@clothed-stability/bulk-updater';
import { createLogger } from '@clothed-stability/utils';

export function registerBulkUpdateCommand(program: Command): void {
  program
    .command('bulk-update')
    .description(
      'Bulk update work items in place within one Azure DevOps project (no cross-project copy). ' +
        'This is a separate tool from migrate: it reads the "source" connection of a version 1 config ' +
        'and edits that project. Always try --dry-run first.',
    )
    .requiredOption('-c, --config <path>', 'Path to the migration config JSON file')
    .requiredOption('-s, --spec <path>', 'Path to the bulk update spec JSON file')
    .option(
      '--dry-run',
      'Preview the updates without applying them; overrides the spec setting',
      false,
    )
    .option('--limit <n>', 'Maximum number of work items to process', parseInt)
    .option('--ids <ids>', 'Comma-separated work item IDs override, e.g. "101,102,103"')
    .option('--query <wiql>', "WIQL query override; replaces the spec's selection")
    .option('--report <path>', 'Output report path', './bulk-update-report.json')
    .addHelpText(
      'after',
      `
Examples:
  Preview what a spec would change:
    ado-migrate bulk-update -c migration-config.json -s bulk-update-spec.json --dry-run
  Apply it to the first 10 items only:
    ado-migrate bulk-update -c migration-config.json -s bulk-update-spec.json --limit 10
  Apply it to specific work items:
    ado-migrate bulk-update -c migration-config.json -s bulk-update-spec.json --ids 101,102

Exit code: 1 if any item failed to update, otherwise 0.`,
    )
    .action(
      async (options: {
        config: string;
        spec: string;
        dryRun: boolean;
        limit?: number;
        ids?: string;
        query?: string;
        report: string;
      }) => {
        const config = loadConfigFromFile(options.config);
        const spec = loadSpecFromFile(options.spec);

        const logger = createLogger({ name: 'cli:bulk-update', level: config.execution.logLevel });

        const dryRun = options.dryRun || spec.options.dryRun;

        logger.info({ spec: options.spec, dryRun }, 'Starting bulk update');

        const pat = resolveAuth(config.source.auth);
        const client = new AdoClient({
          organizationUrl: config.source.organizationUrl,
          pat,
        });

        const overrides: { limit?: number; ids?: number[]; wiql?: string } = {};
        if (options.limit !== undefined) overrides.limit = options.limit;
        if (options.ids) overrides.ids = options.ids.split(',').map((s) => parseInt(s.trim(), 10));
        if (options.query) overrides.wiql = options.query;

        const startedAt = new Date();

        const workItems = await selectWorkItems(client, spec.project, spec.selection, overrides);
        logger.info({ count: workItems.length }, 'Selected work items');

        const plans = planUpdates(workItems, spec);
        const plannedCount = plans.filter((p) => p.status === 'planned').length;
        const skippedCount = plans.filter((p) => p.status === 'skipped').length;
        logger.info({ planned: plannedCount, skipped: skippedCount }, 'Update plan computed');

        const results = await executeUpdates(
          client,
          spec.project,
          plans,
          {
            dryRun,
            concurrency: spec.options.batchSize,
            continueOnError: spec.options.continueOnError,
          },
          logger,
        );

        const completedAt = new Date();
        const report = buildReport(spec, dryRun, results, startedAt, completedAt);
        printSummary(report, logger);

        await writeReport(report, options.report);
        logger.info({ path: options.report }, 'Report written');

        if (report.summary.totalFailed > 0) {
          process.exitCode = 1;
        }
      },
    );
}
