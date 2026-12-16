import { createLogger } from '@clothed-stability/utils';
import type { Logger } from '@clothed-stability/utils';
import type {
  IJiraClient,
  JiraAuthScheme,
  JiraClientOptions,
  JiraCreateMeta,
  JiraCreateMetaField,
  JiraCreatedIssue,
  JiraIssue,
  JiraProject,
  JiraIssueLinkType,
  JiraServerInfo,
  JiraTransition,
} from './types.js';

/**
 * Jira Data Center REST v2 client.
 *
 * Thin by design: it speaks HTTP and nothing else. Type and status mapping,
 * transition-path resolution and canonical translation all live in the adapter,
 * so this file stays the single place Jira's wire format is known.
 */

const API_BASE = 'rest/api/2';

/** Response bodies are truncated in errors: an auth failure can echo headers. */
const MAX_ERROR_BODY = 2048;

function ensureTrailingSlash(value: string): string {
  return value.endsWith('/') ? value : `${value}/`;
}

function authorizationHeader(auth: JiraAuthScheme): string {
  if (auth.type === 'bearer') {
    // Data Center personal access tokens are bearer tokens.
    return `Bearer ${auth.token}`;
  }
  return `Basic ${Buffer.from(`${auth.username}:${auth.token}`).toString('base64')}`;
}

interface RawIssueType {
  id?: unknown;
  name?: unknown;
  subtask?: unknown;
}

function toIssueTypes(value: unknown): JiraIssueTypeList {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): JiraIssueTypeList => {
    const raw = entry as RawIssueType;
    if (typeof raw.id !== 'string' || typeof raw.name !== 'string') return [];
    return [{ id: raw.id, name: raw.name, subtask: raw.subtask === true }];
  });
}

type JiraIssueTypeList = JiraProject['issueTypes'][number][];

export class JiraClient implements IJiraClient {
  private readonly logger: Logger;
  private readonly fetchFn: typeof fetch;
  private readonly baseUrl: string;
  private readonly authorization: string;

  constructor(options: JiraClientOptions) {
    this.logger = options.logger ?? createLogger({ name: 'jira-client' });
    this.fetchFn = options.fetchFn ?? fetch;
    this.baseUrl = ensureTrailingSlash(options.baseUrl);
    this.authorization = authorizationHeader(options.auth);
  }

  async serverInfo(): Promise<JiraServerInfo> {
    const raw = await this.request<{
      version?: unknown;
      deploymentType?: unknown;
      versionNumbers?: unknown;
    }>('GET', `${API_BASE}/serverInfo`);

    return {
      version: typeof raw.version === 'string' ? raw.version : 'unknown',
      deploymentType: typeof raw.deploymentType === 'string' ? raw.deploymentType : 'unknown',
      ...(Array.isArray(raw.versionNumbers)
        ? { versionNumbers: raw.versionNumbers.filter((n): n is number => typeof n === 'number') }
        : {}),
    };
  }

  async getProject(projectKey: string): Promise<JiraProject> {
    const raw = await this.request<{
      id?: unknown;
      key?: unknown;
      name?: unknown;
      issueTypes?: unknown;
    }>('GET', `${API_BASE}/project/${encodeURIComponent(projectKey)}`);

    return {
      id: typeof raw.id === 'string' ? raw.id : '',
      key: typeof raw.key === 'string' ? raw.key : projectKey,
      name: typeof raw.name === 'string' ? raw.name : projectKey,
      issueTypes: toIssueTypes(raw.issueTypes),
    };
  }

  /**
   * Fields required at create time for one issue type.
   *
   * Needed because Data Center makes **Epic Name** a create-time required field:
   * creating an Epic without it fails, and the failure message does not make the
   * cause obvious.
   */
  async getCreateMeta(projectKey: string, issueTypeName: string): Promise<JiraCreateMeta> {
    const raw = await this.request<{ projects?: unknown }>(
      'GET',
      `${API_BASE}/issue/createmeta?projectKeys=${encodeURIComponent(projectKey)}` +
        `&issuetypeNames=${encodeURIComponent(issueTypeName)}&expand=projects.issuetypes.fields`,
    );

    const projects: unknown[] = Array.isArray(raw.projects) ? raw.projects : [];
    const issueTypes: unknown[] = projects.flatMap((project): unknown[] => {
      const types = (project as { issuetypes?: unknown }).issuetypes;
      return Array.isArray(types) ? (types as unknown[]) : [];
    });

    const fields: JiraCreateMetaField[] = [];
    for (const issueType of issueTypes) {
      const fieldMap = (issueType as { fields?: unknown }).fields;
      if (typeof fieldMap !== 'object' || fieldMap === null) continue;
      for (const [fieldId, definition] of Object.entries(fieldMap as Record<string, unknown>)) {
        const def = definition as { name?: unknown; required?: unknown };
        fields.push({
          fieldId,
          name: typeof def.name === 'string' ? def.name : fieldId,
          required: def.required === true,
        });
      }
    }

    return { issueTypeName, fields };
  }

  async createIssue(fields: Record<string, unknown>): Promise<JiraCreatedIssue> {
    const raw = await this.request<{ id?: unknown; key?: unknown; self?: unknown }>(
      'POST',
      `${API_BASE}/issue`,
      { fields },
    );

    if (typeof raw.key !== 'string' || raw.key.length === 0) {
      throw new Error('Jira created an issue but returned no key');
    }

    return {
      id: typeof raw.id === 'string' ? raw.id : raw.key,
      key: raw.key,
      ...(typeof raw.self === 'string' ? { self: raw.self } : {}),
    };
  }

  async updateIssue(issueKey: string, fields: Record<string, unknown>): Promise<void> {
    await this.request<unknown>(
      'PUT',
      `${API_BASE}/issue/${encodeURIComponent(issueKey)}`,
      { fields },
      { expectEmpty: true },
    );
  }

  async getIssue(issueKey: string): Promise<JiraIssue> {
    const raw = await this.request<{ id?: unknown; key?: unknown; fields?: unknown }>(
      'GET',
      `${API_BASE}/issue/${encodeURIComponent(issueKey)}`,
    );

    return {
      id: typeof raw.id === 'string' ? raw.id : '',
      key: typeof raw.key === 'string' ? raw.key : issueKey,
      fields:
        typeof raw.fields === 'object' && raw.fields !== null
          ? (raw.fields as Record<string, unknown>)
          : {},
    };
  }

  async getTransitions(issueKey: string): Promise<readonly JiraTransition[]> {
    const raw = await this.request<{ transitions?: unknown }>(
      'GET',
      `${API_BASE}/issue/${encodeURIComponent(issueKey)}/transitions?expand=transitions.fields`,
    );

    const transitions = Array.isArray(raw.transitions) ? raw.transitions : [];
    return transitions.flatMap((entry): JiraTransition[] => {
      const t = entry as { id?: unknown; name?: unknown; to?: unknown };
      const to = t.to as { id?: unknown; name?: unknown } | undefined;
      if (typeof t.id !== 'string' || typeof to?.name !== 'string') return [];
      return [
        {
          id: t.id,
          name: typeof t.name === 'string' ? t.name : t.id,
          to: { id: typeof to.id === 'string' ? to.id : '', name: to.name },
        },
      ];
    });
  }

  async transitionIssue(
    issueKey: string,
    transitionId: string,
    fields?: Record<string, unknown>,
  ): Promise<void> {
    await this.request<unknown>(
      'POST',
      `${API_BASE}/issue/${encodeURIComponent(issueKey)}/transitions`,
      {
        transition: { id: transitionId },
        ...(fields !== undefined ? { fields } : {}),
      },
      { expectEmpty: true },
    );
  }

  async addComment(issueKey: string, body: string): Promise<void> {
    await this.request<unknown>(
      'POST',
      `${API_BASE}/issue/${encodeURIComponent(issueKey)}/comment`,
      { body },
    );
  }

  /**
   * Uploads one attachment as multipart/form-data.
   *
   * Data Center requires `X-Atlassian-Token: no-check` on this endpoint -- the
   * XSRF guard rejects the upload without it, with a message that does not say
   * so. The boundary is built by `FormData`, so Content-Type is deliberately not
   * set by hand.
   */
  async addAttachment(
    issueKey: string,
    name: string,
    bytes: Uint8Array,
    contentType?: string,
  ): Promise<void> {
    const form = new FormData();
    // Uint8Array<ArrayBufferLike> is not a BlobPart under this lib target; copy
    // into a plain ArrayBuffer-backed view, which is.
    const buffer = new Uint8Array(bytes.byteLength);
    buffer.set(bytes);
    form.append(
      'file',
      new Blob([buffer.buffer], contentType !== undefined ? { type: contentType } : {}),
      name,
    );

    await this.requestMultipart(
      `${API_BASE}/issue/${encodeURIComponent(issueKey)}/attachments`,
      form,
    );
  }

  async getIssueLinkTypes(): Promise<readonly JiraIssueLinkType[]> {
    const raw = await this.request<{ issueLinkTypes?: unknown }>(
      'GET',
      `${API_BASE}/issueLinkType`,
    );

    const types = Array.isArray(raw.issueLinkTypes) ? raw.issueLinkTypes : [];
    return types.flatMap((entry): JiraIssueLinkType[] => {
      const t = entry as { id?: unknown; name?: unknown; inward?: unknown; outward?: unknown };
      if (typeof t.name !== 'string') return [];
      return [
        {
          id: typeof t.id === 'string' ? t.id : '',
          name: t.name,
          inward: typeof t.inward === 'string' ? t.inward : '',
          outward: typeof t.outward === 'string' ? t.outward : '',
        },
      ];
    });
  }

  async createIssueLink(
    typeName: string,
    inwardIssueKey: string,
    outwardIssueKey: string,
    comment?: string,
  ): Promise<void> {
    await this.request<unknown>(
      'POST',
      `${API_BASE}/issueLink`,
      {
        type: { name: typeName },
        inwardIssue: { key: inwardIssueKey },
        outwardIssue: { key: outwardIssueKey },
        ...(comment !== undefined ? { comment: { body: comment } } : {}),
      },
      { expectEmpty: true },
    );
  }

  private async requestMultipart(path: string, form: FormData): Promise<void> {
    const url = new URL(path, this.baseUrl).toString();

    let response: Response;
    try {
      response = await this.fetchFn(url, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          Authorization: this.authorization,
          // Data Center's XSRF guard rejects the upload without this.
          'X-Atlassian-Token': 'no-check',
        },
        body: form,
      });
    } catch (error: unknown) {
      throw new Error(
        `Network error during POST ${url}: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }

    if (!response.ok) {
      let detail = '';
      try {
        detail = (await response.text()).slice(0, MAX_ERROR_BODY);
      } catch {
        detail = '';
      }
      throw new Error(
        `Jira request failed with status ${String(response.status)} during POST ${url}` +
          (detail.length > 0 ? `: ${detail}` : ''),
      );
    }
  }

  private async request<TResponse>(
    method: string,
    path: string,
    body?: unknown,
    options: { readonly expectEmpty?: boolean } = {},
  ): Promise<TResponse> {
    const url = new URL(path, this.baseUrl).toString();

    const headers: Record<string, string> = {
      Accept: 'application/json',
      Authorization: this.authorization,
    };
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    const init: RequestInit = { method, headers };
    if (body !== undefined) init.body = JSON.stringify(body);

    this.logger.debug({ method, url }, 'Jira API request');

    let response: Response;
    try {
      response = await this.fetchFn(url, init);
    } catch (error: unknown) {
      throw new Error(
        `Network error during ${method} ${url}: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }

    this.logger.debug({ method, url, status: response.status }, 'Jira API response');

    if (!response.ok) {
      let detail = '';
      try {
        detail = (await response.text()).slice(0, MAX_ERROR_BODY);
      } catch {
        detail = '';
      }
      throw new Error(
        `Jira request failed with status ${String(response.status)} during ${method} ${url}` +
          (detail.length > 0 ? `: ${detail}` : ''),
      );
    }

    // PUT and transition POST return 204 with no body.
    if (options.expectEmpty === true || response.status === 204) {
      return undefined as TResponse;
    }

    try {
      return (await response.json()) as TResponse;
    } catch {
      throw new Error(`Invalid JSON in Jira response for ${method} ${url}`);
    }
  }
}

export function createJiraClient(options: JiraClientOptions): JiraClient {
  return new JiraClient(options);
}
