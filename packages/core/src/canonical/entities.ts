import type {
  CanonicalAttachment,
  CanonicalComment,
  CanonicalEntity,
  CanonicalLink,
  CanonicalRef,
  CanonicalRevision,
  CanonicalUser,
  RichText,
} from './primitives.js';

/**
 * A work item, independent of any system's field vocabulary.
 *
 * `type` and `state` hold the SOURCE system's names ("Bug", "Active"); the
 * mapping layer translates them using per-domain configuration. Keeping the
 * source names here rather than a normalised enum is deliberate: the measured
 * source project uses 23 work item types and a 12-state workflow, so any fixed
 * enum would be wrong, and a lossy normalisation would hide the mismatch that
 * configuration is supposed to make explicit.
 */
export interface CanonicalWorkItem extends CanonicalEntity {
  readonly title: string;
  readonly type: string;
  readonly state: string;
  readonly description?: RichText;
  readonly assignedTo?: CanonicalUser;
  readonly createdBy?: CanonicalUser;
  readonly createdAt?: Date;
  readonly changedAt?: Date;
  readonly closedAt?: Date;
  readonly tags: readonly string[];
  /** Hierarchical, root first. Segment arrays, never a delimited string. */
  readonly areaPath?: readonly string[];
  /** Hierarchical, root first. Segment arrays, never a delimited string. */
  readonly iterationPath?: readonly string[];
  readonly parent?: CanonicalRef;
  readonly links: readonly CanonicalLink[];
  readonly comments: readonly CanonicalComment[];
  readonly attachments: readonly CanonicalAttachment[];
  readonly revisions: readonly CanonicalRevision[];
  readonly priority?: number;
}

export interface CanonicalWikiPage extends CanonicalEntity {
  readonly title: string;
  /** Path segments from the wiki root, excluding the page itself. */
  readonly path: readonly string[];
  readonly body: RichText;
  readonly parent?: CanonicalRef;
  /** Sibling order where the source defines one (ADO `.order` files). */
  readonly order?: number;
  readonly attachments: readonly CanonicalAttachment[];
  /** Outbound links, so they can be rewritten once target ids are known. */
  readonly links: readonly CanonicalLink[];
  readonly lastModifiedBy?: CanonicalUser;
  readonly lastModifiedAt?: Date;
}

/**
 * Summary of one branch policy. Inventory only: ADO policy types do not map
 * mechanically onto GitLab's split of protected branches, approval rules and CI
 * configuration, so these are reported as a checklist rather than translated.
 */
export interface BranchPolicySummary {
  readonly branch: string;
  readonly policyType: string;
  readonly isBlocking: boolean;
  readonly settings: Readonly<Record<string, unknown>>;
}

export interface CanonicalRepository extends CanonicalEntity {
  readonly name: string;
  readonly defaultBranch?: string;
  readonly cloneUrl: string;
  readonly sizeBytes?: number;
  readonly isDisabled?: boolean;
  readonly branchPolicies: readonly BranchPolicySummary[];
}

export interface VariableGroupSummary {
  readonly name: string;
  /** Non-secret variables only. */
  readonly variables: Readonly<Record<string, string>>;
  /** Names of secret variables. Azure DevOps never returns their values. */
  readonly secretNames: readonly string[];
}

export interface ServiceConnectionSummary {
  readonly name: string;
  readonly type: string;
  /** Never includes credentials. */
  readonly url?: string;
}

export interface CanonicalPipeline extends CanonicalEntity {
  readonly name: string;
  readonly folder?: string;
  readonly kind: 'yaml' | 'classic';
  readonly yamlPath?: string;
  readonly yaml?: string;
  readonly repository?: CanonicalRef;
  readonly variableGroups: readonly VariableGroupSummary[];
  readonly serviceConnections: readonly ServiceConnectionSummary[];
}

export type ArtifactProtocol = 'npm' | 'nuget' | 'maven' | 'pypi' | 'container' | 'universal';

export interface ArtifactVersion {
  readonly version: string;
  readonly publishedAt?: Date;
  readonly isDeleted?: boolean;
  readonly downloadUrl?: string;
}

export interface CanonicalArtifact extends CanonicalEntity {
  readonly feedName: string;
  readonly packageName: string;
  readonly protocol: ArtifactProtocol;
  readonly versions: readonly ArtifactVersion[];
}

export interface CanonicalTestCase {
  readonly sourceId: string;
  readonly title: string;
  readonly steps: readonly { readonly action: RichText; readonly expected?: RichText }[];
  readonly priority?: number;
  readonly automationStatus?: string;
  /** Work items this case validates. */
  readonly requirements: readonly CanonicalRef[];
}

export interface CanonicalTestSuite {
  readonly sourceId: string;
  readonly name: string;
  readonly parentSuiteId?: string;
  readonly testCases: readonly CanonicalTestCase[];
}

export interface CanonicalTestPlan extends CanonicalEntity {
  readonly name: string;
  readonly areaPath?: readonly string[];
  readonly iteration?: readonly string[];
  readonly suites: readonly CanonicalTestSuite[];
}

/**
 * Azure DevOps work item types that model test management.
 *
 * These are work item *types* in ADO but belong to the `testPlans` domain here,
 * so the `workItems` source adapter excludes them by default — migrating a Test
 * Case as an ordinary Jira issue is hard to undo. They account for roughly 18%
 * of items in the measured source project.
 *
 * Tracked as question Q15 in docs/IMPLEMENTATION_PLAN.md; confirm alongside Q10
 * before the test-plan work starts.
 */
export const TEST_MANAGEMENT_WORK_ITEM_TYPES: readonly string[] = [
  'Test Plan',
  'Test Suite',
  'Test Case',
  'Shared Steps',
  'Shared Parameter',
];

export function isTestManagementWorkItemType(type: string): boolean {
  return TEST_MANAGEMENT_WORK_ITEM_TYPES.includes(type);
}
