import type { AdoWorkItem, AdoWorkItemType, AdoProject } from './work-item.js';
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

  /** Lists work items matching a WIQL query */
  queryWorkItems(projectName: string, wiql: string): Promise<AdoWorkItem[]>;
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
