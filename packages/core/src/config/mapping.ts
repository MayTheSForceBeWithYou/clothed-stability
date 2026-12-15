import { z } from 'zod';

/**
 * Per-domain mapping options.
 *
 * Lives under the *domain*, not the system, because the same Jira instance can be
 * the target of two migrations with different type maps. See SPEC.md section 9.3.
 *
 * The defaults are deliberately strict. Silently inventing a Jira issue type is
 * worse than stopping: a wrong type cannot be fixed in bulk afterwards, and at
 * the measured source size a mistake lands on thousands of issues before anyone
 * notices.
 */

/** What to do with an ADO area or iteration path on the target. */
export const CLASSIFICATION_STRATEGIES = ['component', 'label', 'sprint', 'ignore'] as const;
export type ClassificationStrategy = (typeof CLASSIFICATION_STRATEGIES)[number];

/** What to do when a source user has no mapping. */
const UnmappedUserSchema = z.union([
  z.literal('leave-unassigned'),
  z.literal('fail'),
  // `assign-to:<identity>` pins everything unmapped to one account.
  z.string().regex(/^assign-to:.+$/, 'must be "leave-unassigned", "fail", or "assign-to:<id>"'),
]);

export const WorkItemMappingSchema = z
  .object({
    /** ADO work item type to target issue type. */
    types: z.record(z.string().min(1), z.string().min(1)).default({}),
    /** ADO state to target status name. */
    states: z.record(z.string().min(1), z.string().min(1)).default({}),
    /** ADO field reference name to target field id. */
    fields: z.record(z.string().min(1), z.string().min(1)).default({}),
    areaPathStrategy: z.enum(CLASSIFICATION_STRATEGIES).default('component'),
    iterationPathStrategy: z.enum(CLASSIFICATION_STRATEGIES).default('label'),
    /** Source identity (uniqueName, then email) to target account name. */
    users: z.record(z.string().min(1), z.string().min(1)).default({}),
    unmappedUser: UnmappedUserSchema.default('leave-unassigned'),
    /**
     * Strict by default: an unmapped type or state stops the run rather than
     * guessing. Set to "warn" to migrate the rest and report the gap.
     */
    onUnmappedType: z.enum(['fail', 'warn']).default('fail'),
    onUnmappedState: z.enum(['fail', 'warn']).default('fail'),
    /**
     * Resolution to set when transitioning into a Done-category status. Jira
     * requires it on the transition screen for Done statuses.
     */
    doneResolution: z.string().min(1).default('Done'),
    /**
     * Source states whose resolution should be the "rejected" one rather than
     * `doneResolution` -- ADO `Removed` maps to Jira "Won't Do", not "Done".
     */
    rejectedStates: z.array(z.string().min(1)).default(['Removed']),
    rejectedResolution: z.string().min(1).default("Won't Do"),
  })
  .default({});

export type WorkItemMapping = z.infer<typeof WorkItemMappingSchema>;

export interface MappingProblem {
  readonly path: string;
  readonly message: string;
}

/**
 * Parses a domain's opaque `mapping` record into the work-item mapping.
 *
 * Returns problems rather than throwing so the caller can report every mapping
 * error in one pass, consistent with the rest of config validation.
 */
export function parseWorkItemMapping(
  raw: Readonly<Record<string, unknown>>,
  pathPrefix = 'config.domains.workItems.mapping',
): { readonly mapping?: WorkItemMapping; readonly problems: readonly MappingProblem[] } {
  const parsed = WorkItemMappingSchema.safeParse(raw);
  if (parsed.success) return { mapping: parsed.data, problems: [] };

  return {
    problems: parsed.error.issues.map((issue) => ({
      path: issue.path.length > 0 ? `${pathPrefix}.${issue.path.join('.')}` : pathPrefix,
      message: issue.message,
    })),
  };
}

/**
 * Resolves a source work item type to a target issue type.
 *
 * The set of types in use is not knowable from config alone, so an unmapped type
 * surfaces at extract time rather than at load. The message names the item it was
 * seen on, because "some type is unmapped" is not actionable at 64,455 items.
 */
export function resolveIssueType(
  mapping: WorkItemMapping,
  sourceType: string,
  sourceId: string,
): { readonly issueType: string } | { readonly problem: string } {
  const mapped = mapping.types[sourceType];
  if (mapped !== undefined) return { issueType: mapped };

  return {
    problem:
      `no mapping for source work item type "${sourceType}" (seen on source item ${sourceId}). ` +
      'Add it to mapping.types or set onUnmappedType to "warn".',
  };
}

/** Resolves a source state to a target status name. */
export function resolveStatus(
  mapping: WorkItemMapping,
  sourceState: string,
  sourceId: string,
): { readonly status: string } | { readonly problem: string } {
  const mapped = mapping.states[sourceState];
  if (mapped !== undefined) return { status: mapped };

  return {
    problem:
      `no mapping for source state "${sourceState}" (seen on source item ${sourceId}). ` +
      'Add it to mapping.states or set onUnmappedState to "warn".',
  };
}

/**
 * Resolves a source identity to a target account.
 *
 * Keyed on the source side so one map serves whichever identity the source
 * supplied. Returns `undefined` when the policy is to leave the field unset.
 */
export function resolveUser(
  mapping: WorkItemMapping,
  sourceKey: string | undefined,
): { readonly user?: string } | { readonly problem: string } {
  if (sourceKey === undefined) {
    return mapping.unmappedUser === 'fail'
      ? { problem: 'source identity has no unique name or email to map on' }
      : {};
  }

  const mapped = mapping.users[sourceKey];
  if (mapped !== undefined) return { user: mapped };

  if (mapping.unmappedUser === 'fail') {
    return { problem: `no user mapping for "${sourceKey}". Add it to mapping.users.` };
  }
  if (mapping.unmappedUser.startsWith('assign-to:')) {
    return { user: mapping.unmappedUser.slice('assign-to:'.length) };
  }
  return {};
}

/** The resolution to set when moving into a Done-category status. */
export function resolutionFor(mapping: WorkItemMapping, sourceState: string): string {
  return mapping.rejectedStates.includes(sourceState)
    ? mapping.rejectedResolution
    : mapping.doneResolution;
}
