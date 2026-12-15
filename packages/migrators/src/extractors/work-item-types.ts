import type { AdoWorkItemType, IAdoClient } from '@clothed-stability/ado-client';
import type { IExtractor } from '../types.js';

export interface WorkItemTypeExtractorOptions {
  adoClient: IAdoClient;
  projectName: string;
}

export class WorkItemTypeExtractor implements IExtractor<AdoWorkItemType> {
  readonly name = 'work-item-types';
  private readonly adoClient: IAdoClient;
  private readonly projectName: string;

  constructor(options: WorkItemTypeExtractorOptions) {
    this.adoClient = options.adoClient;
    this.projectName = options.projectName;
  }

  extract(): Promise<AdoWorkItemType[]> {
    return this.adoClient.listWorkItemTypes(this.projectName);
  }
}
