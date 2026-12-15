import type {
  AdoComment,
  AdoProject,
  AdoRelation,
  AdoWorkItem,
  AdoWorkItemType,
} from './work-item.js';
import type { IAdoClient, AdoClientOptions, CreateAdoClientOptions } from './types.js';
import type { Logger } from '@clothed-stability/utils';
import { createLogger } from '@clothed-stability/utils';

const API_VERSION = '7.1';
/**
 * The work item comments endpoint is still preview in 7.1, so it carries its
 * own version rather than silently sending an unsupported one.
 */
const COMMENTS_API_VERSION = '7.1-preview.4';
const BATCH_SIZE = 200;

interface AdoWorkItemRef {
  id: number;
  url: string;
}

interface AdoWiqlResponse {
  workItems: AdoWorkItemRef[];
}

interface AdoWorkItemFields {
  /** ADO returns far more fields than the tool names; keep them all. */
  [referenceName: string]: unknown;
  'System.Id': number;
  'System.Title': string;
  'System.WorkItemType': string;
  'System.State': string;
  'System.AssignedTo'?: { displayName: string } | string;
  'System.AreaPath'?: string;
  'System.IterationPath'?: string;
  'System.Description'?: string;
  'System.Tags'?: string;
}

interface AdoWorkItemDetail {
  id: number;
  fields: AdoWorkItemFields;
  /** Present because every read uses `$expand=all`. */
  relations?: AdoRelation[];
}

interface AdoBatchResponse {
  value: AdoWorkItemDetail[];
}

interface AdoListResponse<T> {
  value: T[];
}

interface AdoWorkItemTypeResponse {
  name: string;
  referenceName: string;
  description?: string;
}

function ensureTrailingSlash(value: string): string {
  return value.endsWith('/') ? value : `${value}/`;
}

function formatErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

async function readResponseBody(response: Response): Promise<string | undefined> {
  try {
    const body = await response.text();
    return body.length > 0 ? body : undefined;
  } catch {
    return undefined;
  }
}

function mapFields(item: AdoWorkItemDetail): AdoWorkItem {
  const f = item.fields;
  const assignedTo = f['System.AssignedTo'];
  const assignedToStr = typeof assignedTo === 'object' ? assignedTo.displayName : assignedTo;

  const tagsRaw = f['System.Tags'];
  const tags = tagsRaw
    ? tagsRaw
        .split(';')
        .map((t) => t.trim())
        .filter(Boolean)
    : undefined;

  return {
    id: item.id,
    title: f['System.Title'],
    type: f['System.WorkItemType'],
    state: f['System.State'],
    ...(assignedToStr !== undefined ? { assignedTo: assignedToStr } : {}),
    ...(f['System.AreaPath'] !== undefined ? { areaPath: f['System.AreaPath'] } : {}),
    ...(f['System.IterationPath'] !== undefined
      ? { iterationPath: f['System.IterationPath'] }
      : {}),
    ...(f['System.Description'] !== undefined ? { description: f['System.Description'] } : {}),
    ...(tags !== undefined ? { tags } : {}),
    // Every field ADO returned, keyed by reference name. Callers driven by a
    // user-supplied field list must read this, not the camelCase view above.
    fields: { ...f },
    ...(item.relations !== undefined ? { relations: item.relations } : {}),
  };
}

/**
 * Azure DevOps REST API client using PAT authentication.
 */
export class AdoClient implements IAdoClient {
  private readonly logger: Logger;
  private readonly fetchFn: typeof fetch;
  private readonly organizationUrl: string;
  private readonly authorizationHeader: string;

  constructor(options: AdoClientOptions) {
    this.logger = options.logger ?? createLogger({ name: 'ado-client' });
    this.fetchFn = options.fetchFn ?? fetch;
    this.organizationUrl = ensureTrailingSlash(options.organizationUrl);
    this.authorizationHeader = `Basic ${Buffer.from(`:${options.pat}`).toString('base64')}`;

    this.logger.debug({ organizationUrl: this.organizationUrl }, 'AdoClient initialized');
  }

  async validateConnection(): Promise<void> {
    await this.request<AdoListResponse<AdoProject>>(
      'GET',
      `_apis/projects?$top=1&api-version=${API_VERSION}`,
    );
  }

  async listProjects(): Promise<AdoProject[]> {
    const response = await this.request<AdoListResponse<AdoProject>>(
      'GET',
      `_apis/projects?api-version=${API_VERSION}`,
    );
    return response.value;
  }

  async getWorkItem(projectName: string, id: number): Promise<AdoWorkItem> {
    const enc = encodeURIComponent(projectName);
    const item = await this.request<AdoWorkItemDetail>(
      'GET',
      `${enc}/_apis/wit/workitems/${String(id)}?$expand=all&api-version=${API_VERSION}`,
    );
    return mapFields(item);
  }

  async getWorkItemsByIds(projectName: string, ids: number[]): Promise<AdoWorkItem[]> {
    if (ids.length === 0) return [];
    this.logger.info({ count: ids.length }, 'Fetching work items by IDs');
    const enc = encodeURIComponent(projectName);
    const workItems: AdoWorkItem[] = [];
    for (let i = 0; i < ids.length; i += BATCH_SIZE) {
      const batch = ids.slice(i, i + BATCH_SIZE);
      const data = await this.request<AdoBatchResponse>(
        'GET',
        `${enc}/_apis/wit/workitems?ids=${batch.join(',')}&$expand=all&api-version=${API_VERSION}`,
      );
      workItems.push(...data.value.map(mapFields));
    }
    return workItems;
  }

  async listWorkItemTypes(projectName: string): Promise<AdoWorkItemType[]> {
    const enc = encodeURIComponent(projectName);
    const response = await this.request<AdoListResponse<AdoWorkItemTypeResponse>>(
      'GET',
      `${enc}/_apis/wit/workitemtypes?api-version=${API_VERSION}`,
    );

    return response.value.map((wit): AdoWorkItemType => {
      const hasDescription = typeof wit.description === 'string' && wit.description.length > 0;
      return {
        name: wit.name,
        referenceName: wit.referenceName,
        ...(hasDescription ? { description: wit.description } : {}),
      };
    });
  }

  async queryWorkItems(projectName: string, wiql: string): Promise<AdoWorkItem[]> {
    const enc = encodeURIComponent(projectName);
    const wiqlResponse = await this.request<AdoWiqlResponse>(
      'POST',
      `${enc}/_apis/wit/wiql?api-version=${API_VERSION}`,
      { query: wiql },
    );

    const ids = wiqlResponse.workItems.map((w) => w.id);
    if (ids.length === 0) return [];

    this.logger.info({ count: ids.length }, 'Fetching work item details');
    return this.getWorkItemsByIds(projectName, ids);
  }

  async getWorkItemComments(projectName: string, id: number): Promise<AdoComment[]> {
    const enc = encodeURIComponent(projectName);
    const response = await this.request<{ comments?: unknown }>(
      'GET',
      `${enc}/_apis/wit/workItems/${String(id)}/comments` + `?api-version=${COMMENTS_API_VERSION}`,
    );

    const comments = Array.isArray(response.comments) ? response.comments : [];
    return comments.flatMap((entry): AdoComment[] => {
      const raw = entry as {
        id?: unknown;
        text?: unknown;
        createdBy?: unknown;
        createdDate?: unknown;
        modifiedDate?: unknown;
      };
      if (typeof raw.text !== 'string') return [];
      return [
        {
          id: typeof raw.id === 'number' ? raw.id : 0,
          text: raw.text,
          ...(typeof raw.createdBy === 'object' && raw.createdBy !== null
            ? { createdBy: raw.createdBy as Record<string, unknown> }
            : {}),
          ...(typeof raw.createdDate === 'string' ? { createdDate: raw.createdDate } : {}),
          ...(typeof raw.modifiedDate === 'string' ? { modifiedDate: raw.modifiedDate } : {}),
        },
      ];
    });
  }

  async queryWorkItemIdsAfter(
    projectName: string,
    afterId: number,
    top: number,
  ): Promise<number[]> {
    const enc = encodeURIComponent(projectName);
    const wiql =
      'SELECT [System.Id] FROM WorkItems ' +
      `WHERE [System.TeamProject] = @project AND [System.Id] > ${String(afterId)} ` +
      'ORDER BY [System.Id] ASC';

    const response = await this.request<AdoWiqlResponse>(
      'POST',
      `${enc}/_apis/wit/wiql?$top=${String(top)}&api-version=${API_VERSION}`,
      { query: wiql },
    );

    return response.workItems.map((w) => w.id);
  }

  async createWorkItem(
    projectName: string,
    type: string,
    fields: Record<string, unknown>,
  ): Promise<AdoWorkItem> {
    const enc = encodeURIComponent(projectName);
    const patch = Object.entries(fields).map(([key, value]) => ({
      op: 'add',
      path: `/fields/${key}`,
      value,
    }));

    const item = await this.request<AdoWorkItemDetail>(
      'POST',
      `${enc}/_apis/wit/workitems/$${encodeURIComponent(type)}?api-version=${API_VERSION}`,
      patch,
      'application/json-patch+json',
    );
    return mapFields(item);
  }

  async updateWorkItem(
    projectName: string,
    id: number,
    fields: Record<string, string | number | boolean | null>,
  ): Promise<AdoWorkItem> {
    const enc = encodeURIComponent(projectName);
    const patch = Object.entries(fields).map(([key, value]) => ({
      op: 'add',
      path: `/fields/${key}`,
      value,
    }));

    const item = await this.request<AdoWorkItemDetail>(
      'PATCH',
      `${enc}/_apis/wit/workitems/${String(id)}?api-version=${API_VERSION}`,
      patch,
      'application/json-patch+json',
    );
    return mapFields(item);
  }

  private async request<TResponse>(
    method: string,
    path: string,
    body?: unknown,
    contentType = 'application/json',
  ): Promise<TResponse> {
    const url = new URL(path, this.organizationUrl).toString();

    const headers: Record<string, string> = {
      Accept: 'application/json',
      Authorization: this.authorizationHeader,
    };
    if (body !== undefined) {
      headers['Content-Type'] = contentType;
    }

    const init: RequestInit = { method, headers };
    if (body !== undefined) {
      init.body = JSON.stringify(body);
    }

    this.logger.debug({ method, url }, 'ADO API request');

    let response: Response;
    try {
      response = await this.fetchFn(url, init);
    } catch (error: unknown) {
      this.logger.error({ method, url }, 'Azure DevOps request failed');
      throw new Error(`Network error during ${method} ${url}: ${formatErrorMessage(error)}`);
    }

    this.logger.debug({ method, url, status: response.status }, 'Azure DevOps request completed');

    if (!response.ok) {
      const responseBody = await readResponseBody(response);
      const responseSuffix = responseBody === undefined ? '' : `: ${responseBody}`;
      throw new Error(
        `Azure DevOps request failed with status ${String(response.status)} during ${method} ${url}${responseSuffix}`,
      );
    }

    try {
      return (await response.json()) as TResponse;
    } catch {
      throw new Error(`Invalid JSON in Azure DevOps response for ${method} ${url}`);
    }
  }
}

export function createAdoClient(options: CreateAdoClientOptions): AdoClient {
  const pat = process.env[options.patEnvVar];
  if (typeof pat !== 'string' || pat.length === 0) {
    throw new Error(`Missing required PAT environment variable: ${options.patEnvVar}`);
  }

  const clientOptions: AdoClientOptions = {
    organizationUrl: options.organizationUrl,
    pat,
  };

  if (options.fetchFn !== undefined) {
    clientOptions.fetchFn = options.fetchFn;
  }

  if (options.logger !== undefined) {
    clientOptions.logger = options.logger;
  }

  return new AdoClient(clientOptions);
}
