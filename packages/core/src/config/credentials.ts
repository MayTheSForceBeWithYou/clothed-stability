import { readFileSync } from 'node:fs';
import type { AuthConfigV2 } from './v2-schema.js';
import type { NormalizedSystem } from './normalized.js';

/**
 * Credential resolution.
 *
 * Config holds references only -- an environment variable name or a path to a
 * mounted secret. Resolution happens at preflight rather than at load, so a run
 * fails before any domain starts instead of dying part-way because the fourth
 * system's token was absent.
 *
 * Nothing here returns a token inside a structure that gets logged, reported or
 * journalled. `describeCredentialSource` is what those surfaces use.
 */

/** Human-readable description of where a credential comes from, never its value. */
export function describeCredentialSource(auth: AuthConfigV2): string {
  if (auth.tokenEnvVar !== undefined) return `env:${auth.tokenEnvVar}`;
  if (auth.tokenFile !== undefined) return `file:${auth.tokenFile}`;
  // Unreachable: the schema requires exactly one. Kept total rather than thrown
  // so a reporting path can never crash.
  return 'unknown';
}

export interface CredentialProblem {
  readonly systemName: string;
  readonly message: string;
}

/**
 * Resolves one system's credential.
 *
 * @returns the token, or `undefined` with a problem describing what is missing.
 */
export function resolveCredential(
  system: NormalizedSystem,
  env: NodeJS.ProcessEnv = process.env,
): { token: string } | { problem: CredentialProblem } {
  const { auth, name } = system;

  if (auth.tokenEnvVar !== undefined) {
    const value = env[auth.tokenEnvVar];
    if (value === undefined || value.length === 0) {
      return {
        problem: {
          systemName: name,
          message:
            `systems."${name}".auth.tokenEnvVar "${auth.tokenEnvVar}" is not set in ` +
            'the environment.',
        },
      };
    }
    return { token: value };
  }

  if (auth.tokenFile !== undefined) {
    try {
      // Trailing newlines are the normal shape of a mounted secret file.
      const contents = readFileSync(auth.tokenFile, 'utf-8').trim();
      if (contents.length === 0) {
        return {
          problem: {
            systemName: name,
            message: `systems."${name}".auth.tokenFile "${auth.tokenFile}" is empty.`,
          },
        };
      }
      return { token: contents };
    } catch {
      return {
        problem: {
          systemName: name,
          message: `systems."${name}".auth.tokenFile "${auth.tokenFile}" cannot be read.`,
        },
      };
    }
  }

  return {
    problem: {
      systemName: name,
      message: `systems."${name}".auth: no credential reference is configured.`,
    },
  };
}

export interface CredentialCheckResult {
  readonly resolved: ReadonlyMap<string, string>;
  readonly problems: readonly CredentialProblem[];
}

/**
 * Resolves every system's credential, collecting problems rather than stopping
 * at the first. An operator fixing four missing environment variables should be
 * told about all four in one run.
 */
export function resolveAllCredentials(
  systems: Iterable<NormalizedSystem>,
  env: NodeJS.ProcessEnv = process.env,
): CredentialCheckResult {
  const resolved = new Map<string, string>();
  const problems: CredentialProblem[] = [];

  for (const system of systems) {
    const outcome = resolveCredential(system, env);
    if ('token' in outcome) {
      resolved.set(system.name, outcome.token);
    } else {
      problems.push(outcome.problem);
    }
  }

  return { resolved, problems };
}
