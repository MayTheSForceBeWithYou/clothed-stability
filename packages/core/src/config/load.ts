import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { parseMigrationConfig } from '../config.js';
import type { AdapterRegistry } from '../registry.js';
import type { NormalizedConfig } from './normalized.js';
import { declaredVersion, detectConfigVersion, upconvertV1 } from './upconvert.js';
import { ConfigV2Schema } from './v2-schema.js';
import { formatProblems, validateConfigV2 } from './validate.js';
import type { ValidationProblem } from './validate.js';

/**
 * Version-dispatching config loader.
 *
 * v1 files keep their existing behaviour and their existing error text exactly:
 * `parseMigrationConfig` already renders one readable line per Zod issue, and
 * `loadConfigFromFile` already distinguishes unreadable file, invalid JSON and
 * schema violation. v2 adds a second validation stage on top.
 */

export interface LoadOptions {
  /**
   * Adapter registry, used for the availability checks. Omit to validate shape
   * only -- `plugins list` and `validate --offline` both do that.
   */
  readonly registry?: AdapterRegistry;
  /**
   * Treat adapter-availability problems as warnings rather than errors.
   *
   * Needed while the registry is still empty: a build with no adapters would
   * otherwise reject every config, including the v1 files that must keep
   * working. Returned warnings are reported, never silently dropped.
   */
  readonly tolerateMissingAdapters?: boolean;
}

export interface LoadResult {
  readonly config: NormalizedConfig;
  /** Non-fatal problems, e.g. availability under `tolerateMissingAdapters`. */
  readonly warnings: readonly ValidationProblem[];
}

function formatZodIssues(error: z.ZodError, pathPrefix: string): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join('.') : '(root)';
      return `  - ${pathPrefix}${path}: ${issue.message}`;
    })
    .join('\n');
}

/**
 * Parses and normalizes a config document of either version.
 *
 * @throws with one readable line per problem when the document is invalid.
 */
export function parseConfig(raw: unknown, options: LoadOptions = {}): LoadResult {
  const version = detectConfigVersion(raw);

  if (version === undefined) {
    const declared = declaredVersion(raw);
    throw new Error(
      'Invalid migration config:\n' +
        `  - config.version: unsupported config version ${String(declared)}. ` +
        'This build supports versions 1 and 2.',
    );
  }

  if (version === 1) {
    // Unchanged path: same schema, same messages, same unprefixed Zod paths.
    return { config: upconvertV1(parseMigrationConfig(raw)), warnings: [] };
  }

  const parsed = ConfigV2Schema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Invalid migration config:\n${formatZodIssues(parsed.error, 'config.')}`);
  }

  const outcome = validateConfigV2(parsed.data, options.registry);

  const fatal =
    options.tolerateMissingAdapters === true
      ? outcome.problems.filter((p) => p.kind !== 'adapter-availability')
      : outcome.problems;
  const warnings =
    options.tolerateMissingAdapters === true
      ? outcome.problems.filter((p) => p.kind === 'adapter-availability')
      : [];

  if (fatal.length > 0) {
    throw new Error(`Invalid migration config:\n${formatProblems(fatal)}`);
  }

  // `validateConfigV2` only withholds a config when it found problems, so a
  // tolerated-availability run has to be re-validated without the registry to
  // obtain one.
  const config = outcome.config ?? validateConfigV2(parsed.data).config;
  if (config === undefined) {
    throw new Error(`Invalid migration config:\n${formatProblems(outcome.problems)}`);
  }

  return { config, warnings };
}

/** Loads and normalizes a config file of either version. */
export function loadConfig(filePath: string, options: LoadOptions = {}): LoadResult {
  const absolutePath = resolve(filePath);

  let contents: string;
  try {
    contents = readFileSync(absolutePath, 'utf-8');
  } catch (error: unknown) {
    throw new Error(`Cannot read config file "${absolutePath}"`, { cause: error });
  }

  let raw: unknown;
  try {
    raw = JSON.parse(contents);
  } catch (error: unknown) {
    throw new Error(`Config file "${absolutePath}" is not valid JSON`, { cause: error });
  }

  try {
    return parseConfig(raw, options);
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`${detail}\n  (in ${absolutePath})`, { cause: error });
  }
}
