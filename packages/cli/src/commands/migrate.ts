import type { Command } from 'commander';
import { createRegistry } from '@clothed-stability/adapters';
import { loadConfig, resolveAllCredentials } from '@clothed-stability/core';
import {
  MigrationAbortedError,
  printRunSummary,
  runMigration,
  writeRunReport,
} from '@clothed-stability/migrators';
import { createLogger } from '@clothed-stability/utils';

/**
 * `ado-migrate migrate` and its `dry-run` alias.
 *
 * The CLI holds no business logic: it loads config, resolves credentials,
 * delegates to the orchestrator, and writes the report.
 */

export interface MigrateOptions {
  readonly config: string;
  readonly dryRun: boolean;
  readonly domain?: string[];
  readonly since?: string;
  readonly report?: string;
}

/** Exit codes, per SPEC.md section 12.4. */
const EXIT_ITEM_FAILURES = 1;
const EXIT_CONFIG_INVALID = 2;
const EXIT_PREFLIGHT_FAILED = 3;

export async function runMigrateAction(options: MigrateOptions): Promise<void> {
  const registry = createRegistry();

  let loaded;
  try {
    loaded = loadConfig(options.config, { registry });
  } catch (error: unknown) {
    process.exitCode = EXIT_CONFIG_INVALID;
    throw error;
  }

  const { config, warnings } = loaded;
  const dryRun = options.dryRun || config.execution.dryRun;
  const logger = createLogger({ name: 'cli:migrate', level: config.execution.logLevel });

  for (const warning of warnings) {
    logger.warn({ path: warning.path }, warning.message);
  }

  logger.info(
    {
      configVersion: config.sourceVersion,
      dryRun,
      domains: config.domains.map((d) => `${d.domain}: ${d.source} -> ${d.target}`),
      concurrency: config.execution.concurrency,
    },
    'Starting migration',
  );

  const credentials = resolveAllCredentials(config.systems.values());
  if (credentials.problems.length > 0) {
    for (const problem of credentials.problems) {
      logger.error({ system: problem.systemName }, problem.message);
    }
    process.exitCode = EXIT_PREFLIGHT_FAILED;
    throw new Error(
      `preflight: ${String(credentials.problems.length)} credential problem(s):\n` +
        credentials.problems.map((p) => `  - ${p.message}`).join('\n'),
    );
  }

  let since: Date | undefined;
  if (options.since !== undefined) {
    const parsed = new Date(options.since);
    if (Number.isNaN(parsed.getTime())) {
      process.exitCode = EXIT_CONFIG_INVALID;
      throw new Error(`--since "${options.since}" is not a valid ISO 8601 timestamp.`);
    }
    since = parsed;
  }

  let report;
  try {
    report = await runMigration({
      config,
      configPath: options.config,
      registry,
      credentials: credentials.resolved,
      logger,
      dryRun,
      ...(options.domain !== undefined ? { domains: options.domain } : {}),
      ...(since !== undefined ? { since } : {}),
    });
  } catch (error: unknown) {
    // Capability and preflight failures abort before any write.
    if (error instanceof MigrationAbortedError) {
      process.exitCode = EXIT_PREFLIGHT_FAILED;
    }
    throw error;
  }

  printRunSummary(report, logger);

  const reportPath = options.report ?? config.execution.reportPath;
  await writeRunReport(report, reportPath);
  logger.info({ path: reportPath }, 'Report written');

  if (report.summary.failed > 0) {
    process.exitCode = EXIT_ITEM_FAILURES;
  }
}

function collectDomain(value: string, previous: string[]): string[] {
  return [...previous, value];
}

export function registerMigrateCommand(program: Command): void {
  program
    .command('migrate')
    .description('Run the configured migration from each source system to its target')
    .requiredOption('-c, --config <path>', 'Path to the migration config JSON file')
    .option('--dry-run', 'Preview the migration without writing anything', false)
    .option(
      '--domain <name>',
      'Restrict the run to this domain (repeatable)',
      collectDomain,
      [] as string[],
    )
    .option('--since <iso8601>', 'Only entities changed at or after this instant')
    .option('--report <path>', 'Where to write the JSON run report')
    .action(async (options: MigrateOptions & { domain: string[] }) => {
      await runMigrateAction({
        config: options.config,
        dryRun: options.dryRun,
        // Commander always supplies the accumulator; an empty list means "all".
        ...(options.domain.length > 0 ? { domain: options.domain } : {}),
        ...(options.since !== undefined ? { since: options.since } : {}),
        ...(options.report !== undefined ? { report: options.report } : {}),
      });
    });
}
