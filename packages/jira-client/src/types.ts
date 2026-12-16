import type { Logger } from '@clothed-stability/utils';

/**
 * Jira Data Center REST v2 wire shapes and the client interface.
 *
 * Data Center, not Cloud: REST v2 rather than v3, a PAT sent as a bearer token
 * rather than email-plus-API-token basic auth, and wiki markup / HTML rather
 * than Atlassian Document Format. The `deployment` switch exists in config and
 * `basic` auth is accepted, but a Cloud connection is refused at preflight --
 * see the phase 5 notes in docs/IMPLEMENTATION_PLAN.md.
 */

export interface JiraServerInfo {
  readonly version: string;
  /** "Server" on Data Center, "Cloud" on Atlassian Cloud. */
  readonly deploymentType: string;
  readonly versionNumbers?: readonly number[];
}

export interface JiraIssueType {
  readonly id: string;
  readonly name: string;
  readonly subtask: boolean;
}

export interface JiraProject {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly issueTypes: readonly JiraIssueType[];
}

export interface JiraStatus {
  readonly id: string;
  readonly name: string;
}

export interface JiraTransition {
  readonly id: string;
  readonly name: string;
  readonly to: JiraStatus;
}

export interface JiraCreatedIssue {
  readonly id: string;
  readonly key: string;
  readonly self?: string;
}

export interface JiraIssue {
  readonly id: string;
  readonly key: string;
  readonly fields: Readonly<Record<string, unknown>>;
}

/** A field required at create time for a given issue type, per create-meta. */
export interface JiraCreateMetaField {
  readonly fieldId: string;
  readonly name: string;
  readonly required: boolean;
}

export interface JiraCreateMeta {
  readonly issueTypeName: string;
  readonly fields: readonly JiraCreateMetaField[];
}

export type JiraAuthScheme =
  | { readonly type: 'bearer'; readonly token: string }
  | { readonly type: 'basic'; readonly username: string; readonly token: string };

export interface JiraClientOptions {
  readonly baseUrl: string;
  readonly auth: JiraAuthScheme;
  readonly fetchFn?: typeof fetch;
  readonly logger?: Logger;
}

/**
 * All Jira API access goes through this interface, mirroring the rule the repo
 * already applies to Azure DevOps.
 */
export interface JiraIssueLinkType {
  readonly id: string;
  readonly name: string;
  readonly inward: string;
  readonly outward: string;
}

export interface IJiraClient {
  /** Deployment type and version, read at preflight and recorded in the report. */
  serverInfo(): Promise<JiraServerInfo>;
  getProject(projectKey: string): Promise<JiraProject>;
  /** Fields required at create time, per issue type. Epic Name is the usual one. */
  getCreateMeta(projectKey: string, issueTypeName: string): Promise<JiraCreateMeta>;
  createIssue(fields: Record<string, unknown>): Promise<JiraCreatedIssue>;
  updateIssue(issueKey: string, fields: Record<string, unknown>): Promise<void>;
  getIssue(issueKey: string): Promise<JiraIssue>;
  /** Transitions available from the issue's *current* status. */
  getTransitions(issueKey: string): Promise<readonly JiraTransition[]>;
  transitionIssue(
    issueKey: string,
    transitionId: string,
    fields?: Record<string, unknown>,
  ): Promise<void>;

  /** Adds one comment. Jira attributes it to the authenticating account. */
  addComment(issueKey: string, body: string): Promise<void>;

  /** Uploads one attachment. Requires the XSRF-bypass header on Data Center. */
  addAttachment(
    issueKey: string,
    name: string,
    bytes: Uint8Array,
    contentType?: string,
  ): Promise<void>;

  /** Link types configured on the instance, validated at preflight. */
  getIssueLinkTypes(): Promise<readonly JiraIssueLinkType[]>;

  /**
   * Creates a link. `inward` is the issue the link points *from* in Jira's
   * wording, e.g. for "blocks": inward blocks outward.
   */
  createIssueLink(
    typeName: string,
    inwardIssueKey: string,
    outwardIssueKey: string,
    comment?: string,
  ): Promise<void>;
}
