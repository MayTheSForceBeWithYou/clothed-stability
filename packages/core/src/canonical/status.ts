/**
 * Outcome of migrating one entity.
 *
 * This is the single run-status vocabulary. It replaces three overlapping enums
 * that existed before: `MigrationStatus` in core, `UpdateResultStatus` in
 * bulk-updater, and `MappingStatus` on the `journal-reference` tag — which used
 * `migrated` and `completed` for the same concept.
 *
 * Two invariants the orchestrator enforces:
 *   - a dry run never emits `created` or `updated`;
 *   - a live run never emits `would-create` or `would-update`.
 *
 * `skipped` means *deliberately not migrated* and always carries a reason. It no
 * longer doubles as "would have been migrated", which is what made dry-run
 * output ambiguous. See SPEC.md section 12.2.
 */
export type RunItemStatus =
  | 'created'
  | 'updated'
  | 'unchanged'
  | 'would-create'
  | 'would-update'
  | 'skipped'
  | 'failed';

export const RUN_ITEM_STATUSES: readonly RunItemStatus[] = [
  'created',
  'updated',
  'unchanged',
  'would-create',
  'would-update',
  'skipped',
  'failed',
];

/** Statuses that may only appear in a dry run. */
export const DRY_RUN_ONLY_STATUSES: readonly RunItemStatus[] = ['would-create', 'would-update'];

/** Statuses that may only appear in a live run. */
export const LIVE_RUN_ONLY_STATUSES: readonly RunItemStatus[] = ['created', 'updated'];

export function isDryRunOnlyStatus(status: RunItemStatus): boolean {
  return DRY_RUN_ONLY_STATUSES.includes(status);
}

export function isLiveRunOnlyStatus(status: RunItemStatus): boolean {
  return LIVE_RUN_ONLY_STATUSES.includes(status);
}

/**
 * True when `status` is permitted for a run of this mode. Used by the
 * orchestrator and asserted by the adapter contract suites, so an adapter
 * cannot report a write during a dry run.
 */
export function isStatusAllowedForMode(status: RunItemStatus, dryRun: boolean): boolean {
  return dryRun ? !isLiveRunOnlyStatus(status) : !isDryRunOnlyStatus(status);
}

/** A zero-filled tally, so report counts always carry every key. */
export function emptyStatusCounts(): Record<RunItemStatus, number> {
  return {
    created: 0,
    updated: 0,
    unchanged: 0,
    'would-create': 0,
    'would-update': 0,
    skipped: 0,
    failed: 0,
  };
}
