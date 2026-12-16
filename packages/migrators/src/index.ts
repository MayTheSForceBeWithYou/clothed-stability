export type { IMigrator, IExtractor } from './types.js';
export { WorkItemMigrator } from './work-item-migrator.js';
export { WorkItemTypeExtractor } from './extractors/work-item-types.js';
export type { WorkItemTypeExtractorOptions } from './extractors/work-item-types.js';

export { runMigration, capabilityGaps, MigrationAbortedError } from './orchestrator.js';
export type { RunMigrationOptions } from './orchestrator.js';

export {
  buildInventory,
  buildRunReport,
  countStatuses,
  describeEntity,
  printRunSummary,
  writeRunReport,
} from './report.js';
export {
  artifactPathsFor,
  csvField,
  renderInventoryCsv,
  renderItemsCsv,
  renderSummaryText,
  writeRunArtifacts,
} from './report-files.js';
export type { RunArtifactPaths } from './report-files.js';
export {
  describeEnvironment,
  renderPreflightText,
  runPreflight,
  writePreflightReport,
} from './preflight.js';
export type {
  CredentialIssue,
  PreflightCheck,
  PreflightRunReport,
  RunPreflightOptions,
} from './preflight.js';
export type {
  DomainInventory,
  TypeInventory,
  RunReport,
  RunSummary,
  RunItemResult,
  DomainReport,
  SystemReport,
  BuildRunReportInput,
} from './report.js';
