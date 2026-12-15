import type { Command } from 'commander';
import { runMigrateAction } from './migrate.js';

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
    .description('Preview a migration without writing anything (alias for "migrate --dry-run")')
    .requiredOption('-c, --config <path>', 'Path to the migration config JSON file')
    .option(
      '--domain <name>',
      'Restrict the preview to this domain (repeatable)',
      (value: string, previous: string[]) => [...previous, value],
      [] as string[],
    )
    .option('--report <path>', 'Where to write the JSON run report')
    .action(async (options: { config: string; domain: string[]; report?: string }) => {
      await runMigrateAction({
        config: options.config,
        dryRun: true,
        ...(options.domain.length > 0 ? { domain: options.domain } : {}),
        ...(options.report !== undefined ? { report: options.report } : {}),
      });
    });
}
