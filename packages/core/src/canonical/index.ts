export {
  DOMAIN_NAMES,
  SYSTEM_KINDS,
  CANONICAL_SYSTEM_NAMES,
  ADAPTER_ROLES,
  isDomainName,
  isSystemKind,
  inferSystemKind,
} from './names.js';
export type { DomainName, SystemKind, AdapterRole } from './names.js';

export {
  RUN_ITEM_STATUSES,
  DRY_RUN_ONLY_STATUSES,
  LIVE_RUN_ONLY_STATUSES,
  isDryRunOnlyStatus,
  isLiveRunOnlyStatus,
  isStatusAllowedForMode,
  emptyStatusCounts,
} from './status.js';
export type { RunItemStatus } from './status.js';

export {
  ARTIFACT_LINK_KINDS,
  isArtifactLink,
  plainText,
  htmlText,
  userMappingKey,
  refKey,
} from './primitives.js';
export type {
  CanonicalRef,
  RichTextFormat,
  RichText,
  CanonicalUser,
  CanonicalAttachment,
  CanonicalComment,
  CanonicalLinkKind,
  CanonicalLink,
  CanonicalRevision,
  CanonicalEntity,
} from './primitives.js';

export { TEST_MANAGEMENT_WORK_ITEM_TYPES, isTestManagementWorkItemType } from './entities.js';
export type {
  CanonicalWorkItem,
  CanonicalWikiPage,
  CanonicalRepository,
  BranchPolicySummary,
  CanonicalPipeline,
  VariableGroupSummary,
  ServiceConnectionSummary,
  CanonicalArtifact,
  ArtifactProtocol,
  ArtifactVersion,
  CanonicalTestPlan,
  CanonicalTestSuite,
  CanonicalTestCase,
} from './entities.js';

export { noCapabilities } from './adapter.js';
export type {
  AttachmentContent,
  LinkPassEntry,
  LinkPassResult,
  TargetIdResolver,
  SystemConnection,
  AdapterContext,
  AdapterDescriptor,
  DomainCapabilities,
  PreflightReport,
  ExtractOptions,
  UpsertAction,
  UpsertOutcome,
  SourceAdapter,
  TargetAdapter,
} from './adapter.js';
