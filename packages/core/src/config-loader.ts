import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseMigrationConfig } from './config.js';
import type { MigrationConfig } from './config.js';
import { detectConfigVersion } from './config/upconvert.js';

/**
 * Loads a v1 MigrationConfig from a JSON file on disk.
 *
 * Callers that understand both versions should use `loadConfig` from
 * `./config/load.js`, which returns a `NormalizedConfig`. This entry point
 * remains for the commands still wired to the v1 shape (`migrate`,
 * `bulk-update`), which are rewired when the orchestrator lands in phase 3.
 *
 * @param filePath  Path to the JSON configuration file.
 * @returns         Validated MigrationConfig.
 */
export function loadConfigFromFile(filePath: string): MigrationConfig {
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

  // A v2 document would otherwise be reported as missing `source` and `target`
  // -- keys the author deliberately did not write. Say what is actually wrong.
  if (detectConfigVersion(raw) === 2) {
    throw new Error(
      `Config file "${absolutePath}" is version 2, which this command does not support yet. ` +
        'Use "ado-migrate validate" to check a v2 config; `migrate` and `bulk-update` ' +
        'accept version 1 for now.',
    );
  }

  try {
    return parseMigrationConfig(raw);
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`${detail}\n  (in ${absolutePath})`, { cause: error });
  }
}
