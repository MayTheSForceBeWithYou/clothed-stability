import type { MigrationConfig } from '../config.js';
import type { NormalizedConfig, NormalizedSystem } from './normalized.js';

/**
 * v1 to v2 conversion.
 *
 * v1 configs are never rewritten on disk. They are converted in memory on every
 * load, so an existing `migration-config.json` keeps working untouched.
 */

/** Fixed names for the two systems a v1 config implies. */
export const V1_SOURCE_SYSTEM_NAME = 'Azure DevOps (source)';
export const V1_TARGET_SYSTEM_NAME = 'Azure DevOps (target)';

export type ConfigVersion = 1 | 2;

/**
 * Decides which version a parsed JSON document is, before either schema runs.
 *
 * `version` is the discriminant. When it is absent the document is v1 -- which
 * is every v1 file that exists today, since the key was introduced by v2. An
 * explicit `"version": 1` is also accepted so a file can be made unambiguous
 * without changing anything else.
 *
 * Returns `undefined` for a version this build does not support, so the caller
 * can produce the error in SPEC.md section 9.6 rather than guessing.
 */
export function detectConfigVersion(raw: unknown): ConfigVersion | undefined {
  if (typeof raw !== 'object' || raw === null) {
    // Let the v1 schema produce the shape error; it has the better message.
    return 1;
  }

  const version = (raw as { version?: unknown }).version;
  if (version === undefined) return 1;
  if (version === 1) return 1;
  if (version === 2) return 2;
  return undefined;
}

/** The declared version as written, for the "unsupported version" message. */
export function declaredVersion(raw: unknown): unknown {
  if (typeof raw !== 'object' || raw === null) return undefined;
  return (raw as { version?: unknown }).version;
}

/**
 * Converts a validated v1 config into the normalized v2 shape.
 *
 * Produces exactly one domain, `workItems`, because that is the only domain a v1
 * config could ever run. **This is what preserves existing behaviour as the
 * default when no domain or system selection is given.**
 *
 * The two generated system names are fixed strings so error messages and journal
 * keys stay stable across runs of the same file.
 */
export function upconvertV1(config: MigrationConfig): NormalizedConfig {
  const source: NormalizedSystem = {
    name: V1_SOURCE_SYSTEM_NAME,
    kind: 'azure-devops-cloud',
    baseUrl: config.source.organizationUrl,
    auth: { type: 'pat', tokenEnvVar: config.source.auth.tokenEnvVar },
    settings: { project: config.source.project },
  };

  const target: NormalizedSystem = {
    name: V1_TARGET_SYSTEM_NAME,
    kind: 'azure-devops-cloud',
    baseUrl: config.target.organizationUrl,
    auth: { type: 'pat', tokenEnvVar: config.target.auth.tokenEnvVar },
    settings: { project: config.target.project },
  };

  return {
    sourceVersion: 1,
    systems: new Map([
      [source.name, source],
      [target.name, target],
    ]),
    domains: [
      {
        domain: 'workItems',
        source: source.name,
        target: target.name,
        mapping: {},
      },
    ],
    execution: {
      dryRun: config.execution.dryRun,
      logLevel: config.execution.logLevel,
      concurrency: config.execution.concurrency,
      // v1 had no equivalents; take the v2 defaults.
      continueOnError: true,
      onCapabilityGap: 'warn',
      journalPath: './output/migration-journal.jsonl',
      reportPath: './output/migration-report.json',
    },
  };
}

/**
 * Renders a normalized config back as a v2 document.
 *
 * Used to show a user what their v1 file means in v2 terms, and by the tests
 * that assert the conversion in SPEC.md section 15.2.
 */
export function toV2Document(config: NormalizedConfig): Record<string, unknown> {
  const systems: Record<string, unknown> = {};
  for (const system of config.systems.values()) {
    systems[system.name] = {
      kind: system.kind,
      baseUrl: system.baseUrl,
      ...(system.deployment !== undefined ? { deployment: system.deployment } : {}),
      ...Object.fromEntries(Object.entries(system.settings).filter(([, v]) => v !== undefined)),
      auth: system.auth,
    };
  }

  const domains: Record<string, unknown> = {};
  for (const domain of config.domains) {
    domains[domain.domain] = {
      source: domain.source,
      target: domain.target,
      ...(Object.keys(domain.mapping).length > 0 ? { mapping: domain.mapping } : {}),
    };
  }

  return { version: 2, systems, domains, execution: config.execution };
}
