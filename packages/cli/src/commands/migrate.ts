import { dirname, join } from 'node:path';
import { InvalidArgumentError } from 'commander';
import type { Command } from 'commander';
import { createRegistry } from '@clothed-stability/adapters';
import { loadConfig, resolveAllCredentials } from '@clothed-stability/core';
import {
  MigrationAbortedError,
  printRunSummary,
  renderSummaryText,
  runMigration,
  writeRunArtifacts,
} from '@clothed-stability/migrators';
import { createLogger, createTimeoutFetch } from '@clothed-stability/utils';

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
  /** Dry run only: stop after this many items per domain. */
  readonly limit?: number;
  /** Seconds before an unanswered request fails. Default ${DEFAULT_REQUEST_TIMEOUT_SECONDS}; 0 disables. */
  readonly requestTimeout?: number;
}

/** Long enough for a slow network, short enough that a blocked host fails visibly. */
export const DEFAULT_REQUEST_TIMEOUT_SECONDS = 120;

/** Where a dry run writes by default, so it can never overwrite a live run's report. */
const DRY_RUN_REPORT_NAME = 'dry-run-report.json';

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

  if (options.limit !== undefined && !dryRun) {
    process.exitCode = EXIT_CONFIG_INVALID;
    throw new Error(
      '--limit is only allowed on a dry run: a capped live run would leave the target looking ' +
        'complete when it is not. Add --dry-run, or remove --limit.',
    );
  }
  const logger = createLogger({ name: 'cli:migrate', level: config.execution.logLevel });

  for (const warning of warnings) {
    logger.warn({ path: warning.path }, warning.message);
  }

  logger.info(
    {
      configVersion: config.sourceVersion,
      dryRun,
      ...(options.limit !== undefined ? { limit: options.limit } : {}),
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

  const timeoutSeconds = options.requestTimeout ?? DEFAULT_REQUEST_TIMEOUT_SECONDS;
  const fetchFn = timeoutSeconds > 0 ? createTimeoutFetch(fetch, timeoutSeconds * 1000) : undefined;

  let report;
  try {
    report = await runMigration({
      config,
      configPath: options.config,
      registry,
      credentials: credentials.resolved,
      logger,
      dryRun,
      ...(fetchFn !== undefined ? { fetchFn } : {}),
      ...(options.limit !== undefined ? { limit: options.limit } : {}),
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

  // A dry run gets its own default file: the live report is the only record of a
  // one-way migration, and a preview must never replace it.
  const reportPath =
    options.report ??
    (dryRun
      ? join(dirname(config.execution.reportPath), DRY_RUN_REPORT_NAME)
      : config.execution.reportPath);
  const paths = await writeRunArtifacts(report, reportPath);
  logger.info(
    {
      json: paths.json,
      summary: paths.summary,
      inventoryCsv: paths.inventoryCsv,
      itemsCsv: paths.itemsCsv,
    },
    'Report written',
  );
  process.stdout.write(`\n${renderSummaryText(report)}`);

  if (report.summary.failed > 0) {
    process.exitCode = EXIT_ITEM_FAILURES;
  }
}

function collectDomain(value: string, previous: string[]): string[] {
  return [...previous, value];
}

/** Commander parser for a positive integer option such as --limit. */
export function parsePositiveInt(value: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new InvalidArgumentError('must be a whole number of 1 or more.');
  }
  return parsed;
}

/** Commander parser for a non-negative integer option such as --request-timeout. */
export function parseNonNegativeInt(value: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new InvalidArgumentError('must be a whole number of seconds, 0 or more.');
  }
  return parsed;
}

export const EXIT_CODES_HELP = `
Exit codes:
  0  success (every item migrated or previewed)
  1  one or more items failed, or an unexpected error (for example a network failure mid-run)
  2  the config file or an option is invalid
  3  preflight failed: a credential is missing, a system is unreachable, or a
     capability gap exists under "onCapabilityGap": "fail"`;

export function registerMigrateCommand(program: Command): void {
  program
    .command('migrate')
    .description(
      'Run the configured migration from each source system to its target. ' +
        'Use --dry-run to preview it first: the preview reads the source and checks the target ' +
        'but writes nothing.',
    )
    .requiredOption('-c, --config <path>', 'Path to the migration config JSON file')
    .option(
      '--dry-run',
      'Preview only: read the source, check the target, report what would be created. ' +
        'Every non-read request to the target is blocked at the HTTP layer. ' +
        'Also enabled by "execution.dryRun": true in the config',
      false,
    )
    .option(
      '--domain <name>',
      'Restrict the run to this domain (repeatable)',
      collectDomain,
      [] as string[],
    )
    .option(
      '--since <iso8601>',
      'Only entities changed at or after this instant (e.g. 2026-01-31T00:00:00Z). The Azure DevOps source in this build cannot do this and exits 3',
    )
    .option(
      '--limit <n>',
      'Dry run only: stop after n items per domain, for a quick smoke test',
      parsePositiveInt,
    )
    .option(
      '--request-timeout <seconds>',
      `Fail a request that gets no answer after this many seconds; 0 disables (default: ${String(DEFAULT_REQUEST_TIMEOUT_SECONDS)})`,
      parseNonNegativeInt,
    )
    .option(
      '--report <path>',
      'JSON report path; a summary and two CSVs are written beside it. ' +
        'Default: execution.reportPath (./output/migration-report.json), or ' +
        './output/dry-run-report.json for a dry run',
    )
    .addHelpText(
      'after',
      `
Examples:
  Preview everything (no writes):
    ado-migrate migrate -c migration-config.json --dry-run
  Smoke test the first 50 items of one domain:
    ado-migrate migrate -c migration-config.json --dry-run --domain workItems --limit 50
  Run the migration for real:
    ado-migrate migrate -c migration-config.json
  Only items changed since a date (fails with exit 3 if the source cannot do incremental):
    ado-migrate migrate -c migration-config.json --since 2026-01-31T00:00:00Z
${EXIT_CODES_HELP}`,
    )
    .action(async (options: MigrateOptions & { domain: string[] }) => {
      await runMigrateAction({
        config: options.config,
        dryRun: options.dryRun,
        // Commander always supplies the accumulator; an empty list means "all".
        ...(options.domain.length > 0 ? { domain: options.domain } : {}),
        ...(options.since !== undefined ? { since: options.since } : {}),
        ...(options.report !== undefined ? { report: options.report } : {}),
        ...(options.limit !== undefined ? { limit: options.limit } : {}),
        ...(options.requestTimeout !== undefined ? { requestTimeout: options.requestTimeout } : {}),
      });
    });
}
