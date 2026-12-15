export { parseMigrationConfig, resolveAuth, MigrationConfigSchema } from './config.js';
export type { MigrationConfig, AuthConfig, OrgConfig } from './config.js';
export { loadConfigFromFile } from './config-loader.js';
export type { WorkItem, Project, WorkItemType, MigrationStatus, MigrationResult } from './types.js';

export * from './canonical/index.js';
export { buildRegistry, rolesSupporting } from './registry.js';
export type { AdapterRegistry, RegistrableAdapter } from './registry.js';
