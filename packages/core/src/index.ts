/* eslint-disable @typescript-eslint/no-deprecated --
 * MigrationStatus and MigrationResult are deprecated in favour of RunItemStatus
 * and the run report. They stay until IMigrator is retired with the orchestrator
 * (SPEC.md section 15.3, phase 3). Suppressed here rather than un-deprecated, so
 * the warning keeps firing for any NEW use.
 */
export { parseMigrationConfig, resolveAuth, MigrationConfigSchema } from './config.js';
export type { MigrationConfig, AuthConfig, OrgConfig } from './config.js';
export { loadConfigFromFile } from './config-loader.js';
export type { MigrationStatus, MigrationResult } from './types.js';

export * from './canonical/index.js';
export { buildRegistry, rolesSupporting } from './registry.js';
export type { AdapterRegistry, RegistrableAdapter } from './registry.js';
export * from './config/index.js';
export { MigrationJournal, MappingConflictError, contentHashOf, mappingKeyOf } from './journal.js';
export type { MappingKey, MappingRecord, JournalStats } from './journal.js';
