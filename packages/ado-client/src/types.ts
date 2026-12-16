import type { AdoComment, AdoProject, AdoWorkItem, AdoWorkItemType } from './work-item.js';
import type { Logger } from '@clothed-stability/utils';

export interface AdoCredentials {
  pat: string;
}

export interface AdoConnectionOptions {
  organizationUrl: string;
  credentials: AdoCredentials;
}

export interface AdoClientOptions {
  organizationUrl: string;
  pat: string;
  fetchFn?: typeof fetch;
  logger?: Logger;
}

export interface CreateAdoClientOptions {
  organizationUrl: string;
  patEnvVar: string;
  fetchFn?: typeof fetch;
  logger?: Logger;
}

/**
 * Interface for the Azure DevOps client.
 * All ADO API interactions must go through this interface.
 */
export interface IAdoClient {
  /** Performs a cheap authenticated request to confirm the endpoint and credentials work */
  validateConnection(): Promise<void>;

  listProjects(): Promise<AdoProject[]>;
  getWorkItem(projectName: string, id: number): Promise<AdoWorkItem>;
  getWorkItemsByIds(projectName: string, ids: number[]): Promise<AdoWorkItem[]>;

  /** Lists work item types in a project */
  listWorkItemTypes(projectName: string): Promise<AdoWorkItemType[]>;

  /**
   * Comments on one work item.
   *
   * A separate endpoint, so this is one request per item. Callers should skip
   * items whose `System.CommentCount` is 0.
   */
  getWorkItemComments(projectName: string, id: number): Promise<AdoComment[]>;

  /** Lists work items matching a WIQL query */
  queryWorkItems(projectName: string, wiql: string): Promise<AdoWorkItem[]>;

  /**
   * Returns up to `top` work item ids greater than `afterId`, ascending.
   *
   * The primitive streaming extract is built on. A single project-wide WIQL
   * query cannot work at the measured source size (64,455 items) and ADO caps
   * WIQL result sets, so callers walk the id space in chunks instead.
   */
  queryWorkItemIdsAfter(projectName: string, afterId: number, top: number): Promise<number[]>;
  createWorkItem(
    projectName: string,
    type: string,
    fields: Record<string, unknown>,
  ): Promise<AdoWorkItem>;
  updateWorkItem(
    projectName: string,
    id: number,
    fields: Record<string, string | number | boolean | null>,
  ): Promise<AdoWorkItem>;
}
