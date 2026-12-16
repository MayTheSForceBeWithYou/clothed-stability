import type { Command } from 'commander';
import {
  DEFAULT_REQUEST_TIMEOUT_SECONDS,
  EXIT_CODES_HELP,
  parseNonNegativeInt,
  parsePositiveInt,
  runMigrateAction,
} from './migrate.js';

/**
 * `ado-migrate dry-run`.
 *
 * A documented alias for `migrate --dry-run`, so there is exactly one execution
 * path. It was previously a stub that logged "not implemented", which meant the
 * obvious command for a safe preview did nothing at all.
 */
export function registerDryRunCommand(program: Command): void {
  program
    .command('dry-run')
    .description(
      'Preview a migration without writing anything (alias for "migrate --dry-run"). ' +
        'Checks connectivity and credentials, reads the source, and reports what it found and ' +
        'what it would create in the target.',
    )
    .requiredOption('-c, --config <path>', 'Path to the migration config JSON file')
    .option(
      '--domain <name>',
      'Restrict the preview to this domain (repeatable)',
      (value: string, previous: string[]) => [...previous, value],
      [] as string[],
    )
    .option(
      '--limit <n>',
      'Stop after n items per domain, for a quick smoke test before a full preview',
      parsePositiveInt,
    )
    .option(
      '--request-timeout <seconds>',
      `Fail a request that gets no answer after this many seconds; 0 disables (default: ${String(DEFAULT_REQUEST_TIMEOUT_SECONDS)})`,
      parseNonNegativeInt,
    )
    .option(
      '--report <path>',
      'JSON report path; a summary and two CSVs are written beside it (default: ./output/dry-run-report.json)',
    )
    .addHelpText(
      'after',
      `
Writes (next to the JSON report):
  dry-run-report.json          full record, one entry per item
  dry-run-report.summary.txt   readable summary: counts by type and state, data loss
  dry-run-report.inventory.csv one row per item type
  dry-run-report.items.csv     one row per item and its would-create / would-update status

Examples:
  Check the network and credentials first (fast, reads one record per system):
    ado-migrate preflight -c migration-config.json
  Smoke test with 50 items:
    ado-migrate dry-run -c migration-config.json --limit 50
  Full preview, keeping the log:
    ado-migrate dry-run -c migration-config.json 2>&1 | tee dry-run.log
${EXIT_CODES_HELP}`,
    )
    .action(
      async (options: {
        config: string;
        domain: string[];
        report?: string;
        limit?: number;
        requestTimeout?: number;
      }) => {
        await runMigrateAction({
          config: options.config,
          dryRun: true,
          ...(options.domain.length > 0 ? { domain: options.domain } : {}),
          ...(options.report !== undefined ? { report: options.report } : {}),
          ...(options.limit !== undefined ? { limit: options.limit } : {}),
          ...(options.requestTimeout !== undefined
            ? { requestTimeout: options.requestTimeout }
            : {}),
        });
      },
    );
}
