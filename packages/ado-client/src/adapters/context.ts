import type { AdapterContext } from '@clothed-stability/core';
import { AdoClient } from '../client.js';
import type { IAdoClient } from '../types.js';

/**
 * Builds the client for one invocation from the adapter context.
 *
 * Adapters are **stateless**: `AdapterContext` already carries the base URL, the
 * resolved token, the per-kind settings and the injected `fetchFn` (which during
 * a dry run is the write guard). Constructing the client here rather than at
 * adapter-construction time means a single instance can be registered in the
 * registry and reused for any configured system -- which is what lets
 * `plugins list` and config validation see real capabilities.
 */
export function clientFromContext(ctx: AdapterContext): IAdoClient {
  return new AdoClient({
    organizationUrl: ctx.connection.baseUrl,
    pat: ctx.connection.token,
    fetchFn: ctx.fetchFn,
    logger: ctx.logger,
  });
}

/** The Azure DevOps project this context addresses. */
export function projectFromContext(ctx: AdapterContext): string {
  const project = ctx.connection.settings['project'];
  if (project === undefined || project.length === 0) {
    throw new Error(
      `systems."${ctx.systemName}": "project" is required for an Azure DevOps system.`,
    );
  }
  return project;
}
