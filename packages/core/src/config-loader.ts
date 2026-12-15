import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseMigrationConfig } from './config.js';
import type { MigrationConfig } from './config.js';

/**
 * Loads a MigrationConfig from a JSON file on disk.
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

  try {
    return parseMigrationConfig(raw);
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`${detail}\n  (in ${absolutePath})`, { cause: error });
  }
}
