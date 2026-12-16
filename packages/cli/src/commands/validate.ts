import type { Command } from 'commander';
import { createRegistry, isEmptyBuild } from '@clothed-stability/adapters';
import {
  describeCredentialSource,
  loadConfig,
  resolveAllCredentials,
} from '@clothed-stability/core';
import type { NormalizedConfig, NormalizedSystem } from '@clothed-stability/core';
import { createAdoClient } from '@clothed-stability/ado-client';
import { createLogger } from '@clothed-stability/utils';
import type { Logger } from '@clothed-stability/utils';

/**
 * `ado-migrate validate`.
 *
 * No longer Azure-DevOps-specific: it validates whatever systems the config
 * declares, of whatever kind, for either config version. Three stages, in
 * increasing order of cost -- config shape and semantics, then credential
 * references, then live connections. `--offline` stops before the last.
 */

/** Kinds this build can make a live connection check for. */
const CONNECTION_CHECKABLE_KINDS = new Set(['azure-devops-cloud']);

function reportConfig(config: NormalizedConfig, logger: Logger): void {
  logger.info(
    {
      configVersion: config.sourceVersion,
      systems: [...config.systems.values()].map((s) => ({
        name: s.name,
        kind: s.kind,
        baseUrl: s.baseUrl,
        ...(s.deployment !== undefined ? { deployment: s.deployment } : {}),
        // The credential's *source*, never its value.
        credential: describeCredentialSource(s.auth),
      })),
      domains: config.domains.map((d) => ({
        domain: d.domain,
        source: d.source,
        target: d.target,
      })),
    },
    'Config is structurally valid',
  );
}

/**
 * Reports what each domain would lose, for domains whose adapters both resolve.
 * Silent when the registry cannot resolve them -- the availability warnings
 * already said why.
 */
function reportCapabilityGaps(config: NormalizedConfig, logger: Logger): void {
  const registry = createRegistry();

  for (const domain of config.domains) {
    const sourceSystem = config.systems.get(domain.source);
    const targetSystem = config.systems.get(domain.target);
    if (sourceSystem === undefined || targetSystem === undefined) continue;

    const source = registry.getSource(sourceSystem.kind, domain.domain);
    const target = registry.getTarget(targetSystem.kind, domain.domain);
    if (source === undefined || target === undefined) continue;

    const gaps = (Object.keys(source.capabilities) as (keyof typeof source.capabilities)[]).filter(
      (key) => source.capabilities[key] && !target.capabilities[key],
    );

    if (gaps.length === 0) {
      logger.info({ domain: domain.domain }, 'No capability gaps between source and target');
      continue;
    }

    logger.warn(
      { domain: domain.domain, source: domain.source, target: domain.target, gaps },
      'Target cannot represent everything the source provides',
    );
  }
}

async function checkConnection(system: NormalizedSystem, logger: Logger): Promise<void> {
  if (!CONNECTION_CHECKABLE_KINDS.has(system.kind)) {
    logger.warn(
      { system: system.name, kind: system.kind },
      'No connection check available for this kind in this build; skipped',
    );
    return;
  }

  const envVar = system.auth.tokenEnvVar;
  if (envVar === undefined) {
    logger.warn(
      { system: system.name },
      'Connection check needs an env-var credential in this build; skipped',
    );
    return;
  }

  const client = createAdoClient({ organizationUrl: system.baseUrl, patEnvVar: envVar });
  try {
    await client.validateConnection();
    logger.info({ system: system.name, baseUrl: system.baseUrl }, 'Connection validated');
  } catch (error: unknown) {
    logger.error(
      {
        system: system.name,
        baseUrl: system.baseUrl,
        error: error instanceof Error ? error.message : String(error),
      },
      'Connection validation failed',
    );
    throw error;
  }
}

export function registerValidateCommand(program: Command): void {
  program
    .command('validate')
    .description(
      'Validate a migration config file without running a migration: config shape, credential ' +
        'references, and (unless --offline) a live connection check on each Azure DevOps system. ' +
        'For a connectivity check of every system, including Jira, use "preflight".',
    )
    .requiredOption('-c, --config <path>', 'Path to the migration config JSON file')
    .option('--offline', 'Validate config and credentials only; make no network calls', false)
    .addHelpText(
      'after',
      `
Stages, in order of cost (each stops the command if it fails):
  1. config shape and semantics
  2. credential references: every tokenEnvVar is set, every tokenFile is readable
  3. live connections (skipped with --offline)

Examples:
  Check a config on a machine with no network access yet:
    ado-migrate validate -c migration-config.json --offline
  Check the config and the Azure DevOps connections:
    ado-migrate validate -c migration-config.json

Exit code: 0 when valid; non-zero (with the problem printed) otherwise.`,
    )
    .action(async (options: { config: string; offline: boolean }) => {
      const logger = createLogger({ name: 'cli:validate' });

      // Availability problems are tolerated while no adapters are compiled in;
      // they are reported as warnings rather than dropped.
      const { config, warnings } = loadConfig(options.config, {
        registry: createRegistry(),
        tolerateMissingAdapters: isEmptyBuild(),
      });

      logger.info({ configPath: options.config }, 'Loaded and validated migration config');
      reportConfig(config, logger);

      for (const warning of warnings) {
        logger.warn({ path: warning.path }, warning.message);
      }
      if (isEmptyBuild()) {
        logger.warn(
          'No adapters are registered in this build, so adapter resolution was not enforced. ' +
            'Run "ado-migrate plugins list" to confirm.',
        );
      }

      reportCapabilityGaps(config, logger);

      const credentials = resolveAllCredentials(config.systems.values());
      for (const problem of credentials.problems) {
        logger.error({ system: problem.systemName }, problem.message);
      }
      if (credentials.problems.length > 0) {
        throw new Error(
          `preflight: ${String(credentials.problems.length)} credential problem(s):\n` +
            credentials.problems.map((p) => `  - ${p.message}`).join('\n'),
        );
      }
      logger.info(
        { systems: [...credentials.resolved.keys()] },
        'All referenced credentials resolved',
      );

      if (options.offline) {
        logger.info('Offline validation complete; no network calls were made');
        return;
      }

      for (const system of config.systems.values()) {
        await checkConnection(system, logger);
      }

      logger.info('All configured system connections are valid');
    });
}
