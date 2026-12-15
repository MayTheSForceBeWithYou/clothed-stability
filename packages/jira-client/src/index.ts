export { JiraClient, createJiraClient } from './client.js';
export type {
  IJiraClient,
  JiraClientOptions,
  JiraAuthScheme,
  JiraServerInfo,
  JiraProject,
  JiraIssueType,
  JiraIssue,
  JiraCreatedIssue,
  JiraTransition,
  JiraStatus,
  JiraCreateMeta,
  JiraCreateMetaField,
  JiraIssueLinkType,
} from './types.js';

export { createJiraWorkItemTarget, toJiraFields } from './work-item-target.js';
export type { JiraWorkItemTargetOptions } from './work-item-target.js';
