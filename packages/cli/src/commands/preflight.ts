import type { Command } from 'commander';
import { createRegistry } from '@clothed-stability/adapters';
import { loadConfig, resolveAllCredentials } from '@clothed-stability/core';
import {
  renderPreflightText,
  runPreflight,
  writePreflightReport,
} from '@clothed-stability/migrators';
import { createLogger, createTimeoutFetch } from '@clothed-stability/utils';
import { parseNonNegativeInt } from './migrate.js';

/**
 * `ado-migrate preflight`.
 *
 * Connectivity and credential check only: no extraction, no journal, no writes.
 * Built for the first run on a new network, where the useful answer is "can this
 * host reach and authenticate to every system?" in seconds rather than after a
 * full preview. Every system is checked even when one fails.
 */

const EXIT_CONFIG_INVALID = 2;
const EXIT_PREFLIGHT_FAILED = 3;
const DEFAULT_PREFLIGHT_TIMEOUT_SECONDS = 30;
const DEFAULT_PREFLIGHT_REPORT = './output/preflight-report.json';

export interface PreflightOptions {
  readonly config: string;
  readonly domain?: string[];
  readonly report?: string;
  readonly requestTimeout?: number;
}

export async function runPreflightAction(options: PreflightOptions): Promise<void> {
  const registry = createRegistry();

  let loaded;
  try {
    loaded = loadConfig(options.config, { registry });
  } catch (error: unknown) {
    process.exitCode = EXIT_CONFIG_INVALID;
    throw error;
  }

  const { config } = loaded;
  const logger = createLogger({ name: 'cli:preflight', level: config.execution.logLevel });
  const credentials = resolveAllCredentials(config.systems.values());

  const timeoutSeconds = options.requestTimeout ?? DEFAULT_PREFLIGHT_TIMEOUT_SECONDS;
  const fetchFn = timeoutSeconds > 0 ? createTimeoutFetch(fetch, timeoutSeconds * 1000) : undefined;

  const report = await runPreflight({
    config,
    configPath: options.config,
    registry,
    credentials: credentials.resolved,
    credentialProblems: credentials.problems.map((p) => ({
      systemName: p.systemName,
      message: p.message,
    })),
    logger,
    ...(options.domain !== undefined ? { domains: options.domain } : {}),
    ...(fetchFn !== undefined ? { fetchFn } : {}),
    env: process.env,
    nodeVersion: process.version,
  });

  const text = renderPreflightText(report);
  process.stdout.write(text);

  const paths = await writePreflightReport(
    report,
    options.report ?? DEFAULT_PREFLIGHT_REPORT,
    text,
  );
  process.stdout.write(`\nReport: ${paths.json}\n        ${paths.text}\n`);

  if (!report.ok) {
    process.exitCode = EXIT_PREFLIGHT_FAILED;
  }
}

export function registerPreflightCommand(program: Command): void {
  program
    .command('preflight')
    .description(
      'Check that this host can reach and authenticate to every configured system, and read ' +
        'what the migration needs. Read-only: nothing is extracted or written.',
    )
    .requiredOption('-c, --config <path>', 'Path to the migration config JSON file')
    .option(
      '--domain <name>',
      'Only check the systems used by this domain (repeatable)',
      (value: string, previous: string[]) => [...previous, value],
      [] as string[],
    )
    .option(
      '--request-timeout <seconds>',
      `Fail a request that gets no answer after this many seconds; 0 disables (default: ${String(DEFAULT_PREFLIGHT_TIMEOUT_SECONDS)})`,
      parseNonNegativeInt,
    )
    .option(
      '--report <path>',
      `JSON report path; a .txt copy is written beside it (default: ${DEFAULT_PREFLIGHT_REPORT})`,
    )
    .addHelpText(
      'after',
      `
What is checked, per system, in order:
  credential   the token variable or file named in the config resolves
  network      the host answers over HTTPS (proxy and CA trust apply)
  auth         the credential is accepted
  scope        Azure DevOps: the project exists and one work item id can be read
               Jira: the project exists and every mapped issue type is in it

Examples:
  ado-migrate preflight -c migration-config.json
  ado-migrate preflight -c migration-config.json --domain workItems --request-timeout 10

Exit codes:
  0  every check passed
  1  an unexpected error
  2  the config file or an option is invalid
  3  at least one check failed (the report lists which, and why)`,
    )
    .action(
      async (options: {
        config: string;
        domain: string[];
        report?: string;
        requestTimeout?: number;
      }) => {
        await runPreflightAction({
          config: options.config,
          ...(options.domain.length > 0 ? { domain: options.domain } : {}),
          ...(options.report !== undefined ? { report: options.report } : {}),
          ...(options.requestTimeout !== undefined
            ? { requestTimeout: options.requestTimeout }
            : {}),
        });
      },
    );
}
