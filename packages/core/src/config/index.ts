export { ConfigV2Schema } from './v2-schema.js';
export type {
  ConfigV2,
  SystemConfigV2,
  DomainConfigV2,
  AuthConfigV2,
  ExecutionConfigV2,
  AuthScheme,
} from './v2-schema.js';

export { REQUIRED_SETTINGS, ALLOWED_AUTH_SCHEMES, SETTING_KEYS } from './normalized.js';
export type { NormalizedConfig, NormalizedSystem, NormalizedDomain } from './normalized.js';

export { validateConfigV2, formatProblems } from './validate.js';
export type { ValidationProblem, ValidationOutcome } from './validate.js';

export {
  detectConfigVersion,
  declaredVersion,
  upconvertV1,
  toV2Document,
  V1_SOURCE_SYSTEM_NAME,
  V1_TARGET_SYSTEM_NAME,
} from './upconvert.js';
export type { ConfigVersion } from './upconvert.js';

export { parseConfig, loadConfig } from './load.js';
export type { LoadOptions, LoadResult } from './load.js';

export {
  describeCredentialSource,
  resolveCredential,
  resolveAllCredentials,
} from './credentials.js';
export type { CredentialProblem, CredentialCheckResult } from './credentials.js';

export {
  WorkItemMappingSchema,
  CLASSIFICATION_STRATEGIES,
  parseWorkItemMapping,
  resolveIssueType,
  resolveStatus,
  resolveUser,
  resolutionFor,
} from './mapping.js';
export type { WorkItemMapping, ClassificationStrategy, MappingProblem } from './mapping.js';
