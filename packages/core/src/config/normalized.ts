import type { DomainName, SystemKind } from '../canonical/names.js';
import type { AuthConfigV2, ExecutionConfigV2 } from './v2-schema.js';

/**
 * The shape the rest of the tool consumes, produced from either config version.
 *
 * Normalising means: every system has a resolved `kind`, per-kind settings are
 * collected into one bag, and domains are an ordered list rather than a record.
 * Nothing here holds a secret -- `auth` is still a reference, resolved at
 * preflight.
 */

export interface NormalizedSystem {
  /** Config key, e.g. "Azure DevOps Cloud". Used in errors, logs and the journal. */
  readonly name: string;
  readonly kind: SystemKind;
  readonly baseUrl: string;
  readonly deployment?: 'cloud' | 'datacenter';
  readonly auth: AuthConfigV2;
  /** Per-kind settings: project, projectKey, spaceKey, group, apiVersion. */
  readonly settings: Readonly<Record<string, string | undefined>>;
}

export interface NormalizedDomain {
  readonly domain: DomainName;
  /** System *name*, resolvable in `NormalizedConfig.systems`. */
  readonly source: string;
  readonly target: string;
  readonly mapping: Readonly<Record<string, unknown>>;
}

export interface NormalizedConfig {
  /** The version as authored, so the run report can record it. */
  readonly sourceVersion: 1 | 2;
  readonly systems: ReadonlyMap<string, NormalizedSystem>;
  /** Ordered by the fixed domain sequence, not by config key order. */
  readonly domains: readonly NormalizedDomain[];
  readonly execution: ExecutionConfigV2;
}

/**
 * Settings each kind requires, checked in stage two.
 *
 * Azure DevOps needs a project; Jira a project key; Confluence a space key;
 * GitLab a group to create projects under.
 */
export const REQUIRED_SETTINGS: Readonly<Record<SystemKind, readonly string[]>> = {
  'azure-devops-cloud': ['project'],
  'azure-devops-server': ['project'],
  jira: ['projectKey'],
  confluence: ['spaceKey'],
  gitlab: ['group'],
};

/**
 * Auth schemes each kind accepts.
 *
 * Azure DevOps takes a PAT as HTTP Basic with an empty username. Jira and
 * Confluence Data Center take a PAT as a bearer token, while their Cloud
 * editions take an email plus API token as Basic -- so both are allowed and the
 * `deployment` field decides which is correct. GitLab uses its own header.
 * See SPEC.md section 10.
 */
export const ALLOWED_AUTH_SCHEMES: Readonly<Record<SystemKind, readonly AuthConfigV2['type'][]>> = {
  'azure-devops-cloud': ['pat'],
  'azure-devops-server': ['pat'],
  jira: ['bearer', 'basic'],
  confluence: ['bearer', 'basic'],
  gitlab: ['private-token'],
};

/** Settings that are per-kind rather than structural, in config key order. */
export const SETTING_KEYS = ['project', 'projectKey', 'spaceKey', 'group', 'apiVersion'] as const;
