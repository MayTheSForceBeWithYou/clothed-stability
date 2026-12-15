import { buildRegistry } from '@clothed-stability/core';
import { createAdoWorkItemSource, createAdoWorkItemTarget } from '@clothed-stability/ado-client';
import { createJiraWorkItemTarget } from '@clothed-stability/jira-client';
import type { AdapterRegistry, RegistrableAdapter } from '@clothed-stability/core';

/**
 * Built-in adapter registration.
 *
 * This is the single module with fan-out to every system client, and the only
 * place a new system has to be wired in. Registration is static and compiled in:
 * an air-gapped install has nothing to fetch a plugin from, loading arbitrary
 * code from disk in an accredited environment is a supply-chain problem rather
 * than a feature, and a fixed list lets the compiler prove every
 * (kind, domain, role) is wired. See SPEC.md section 7.4.
 *
 * To add a system: create `packages/<system>-client`, export its adapters, and
 * add them to `BUILT_IN_ADAPTERS` below. Nothing else changes -- not the
 * orchestrator, not the CLI, not any other adapter.
 */

/**
 * Every adapter compiled into this build.
 *
 * Adapters are stateless: each builds its client from the `AdapterContext` it is
 * given, so one instance serves every configured system of its kind. Confluence
 * arrives in phase 6, GitLab in phase 7.
 */
export const BUILT_IN_ADAPTERS: readonly RegistrableAdapter[] = [
  createAdoWorkItemSource(),
  createAdoWorkItemTarget(),
  createJiraWorkItemTarget(),
];

export function createRegistry(): AdapterRegistry {
  return buildRegistry(BUILT_IN_ADAPTERS);
}

/** True while no adapters are compiled in, which changes how callers report. */
export function isEmptyBuild(): boolean {
  return BUILT_IN_ADAPTERS.length === 0;
}
