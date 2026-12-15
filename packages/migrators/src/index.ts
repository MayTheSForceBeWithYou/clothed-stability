export type { IMigrator, IExtractor } from './types.js';
export { WorkItemMigrator } from './work-item-migrator.js';
export { WorkItemTypeExtractor } from './extractors/work-item-types.js';
export type { WorkItemTypeExtractorOptions } from './extractors/work-item-types.js';

export { runMigration, capabilityGaps, MigrationAbortedError } from './orchestrator.js';
export type { RunMigrationOptions } from './orchestrator.js';

export { buildRunReport, printRunSummary, writeRunReport, countStatuses } from './report.js';
export type {
  RunReport,
  RunSummary,
  RunItemResult,
  DomainReport,
  SystemReport,
  BuildRunReportInput,
} from './report.js';
