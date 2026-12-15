export { parseBulkUpdateSpec, loadSpecFromFile, BulkUpdateSpecSchema } from './spec.js';
export type { BulkUpdateSpec, BulkUpdateOptions } from './spec.js';

export type {
  UpdateChange,
  UpdatePlanStatus,
  UpdatePlan,
  UpdateResultStatus,
  UpdateResult,
  BulkUpdateSummary,
  BulkUpdateReport,
} from './types.js';

export { selectWorkItems } from './selector.js';
export { planUpdates } from './planner.js';
export { buildFieldsFromChange, mergeTags } from './field-builder.js';
export { executeUpdates } from './executor.js';
export type { ExecuteOptions } from './executor.js';
export { buildReport, printSummary, writeReport } from './reporter.js';
