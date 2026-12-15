/**
 * Legacy result types.
 *
 * `WorkItem`, `Project` and `WorkItemType` used to live here. They were Azure
 * DevOps wire shapes -- numeric ids, backslash-delimited paths, HTML in a bare
 * `string` -- exported from `core` as if they were system-neutral. They now live
 * in `@clothed-stability/ado-client` as `AdoWorkItem`, `AdoProject` and
 * `AdoWorkItemType`; `core` exports `CanonicalWorkItem` and friends instead.
 *
 * The two types below are still used by `IMigrator`, which is retired when the
 * orchestrator lands. They are superseded by `RunItemStatus` and the run report.
 */

/** @deprecated Superseded by `RunItemStatus`. Removed with `IMigrator`. */
export type MigrationStatus = 'pending' | 'in-progress' | 'completed' | 'failed' | 'skipped';

/** @deprecated Superseded by the run report's `RunItemResult`. */
export interface MigrationResult {
  sourceId: number;
  targetId?: number;
  status: MigrationStatus;
  error?: string;
}
