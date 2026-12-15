/**
 * Migration domains. A domain is one class of data that moves from a source
 * system to a target system, selected independently in configuration.
 *
 * Variable groups, secrets and service connections are deliberately absent:
 * they have no representation in a target apart from the pipelines that consume
 * them, so they are extracted and reported as part of `pipelines`.
 * See SPEC.md section 6.1.
 */
export const DOMAIN_NAMES = [
  'workItems',
  'wiki',
  'repos',
  'pipelines',
  'artifacts',
  'testPlans',
] as const;

export type DomainName = (typeof DOMAIN_NAMES)[number];

export function isDomainName(value: string): value is DomainName {
  return (DOMAIN_NAMES as readonly string[]).includes(value);
}

/**
 * Adapter implementations. A *kind* is an implementation; a system *name* is an
 * instance of one, as named by the config author — two ADO organizations are two
 * names sharing one kind. See SPEC.md section 6.3.
 *
 * `azure-devops-server` is defined but not implemented: configuration naming it
 * is rejected by the registry with an actionable message. See SPEC.md section 6.2.
 */
export const SYSTEM_KINDS = [
  'azure-devops-cloud',
  'azure-devops-server',
  'jira',
  'confluence',
  'gitlab',
] as const;

export type SystemKind = (typeof SYSTEM_KINDS)[number];

export function isSystemKind(value: string): value is SystemKind {
  return (SYSTEM_KINDS as readonly string[]).includes(value);
}

/**
 * Canonical system names whose `kind` can be inferred, so the configuration in
 * SPEC.md section 9.1 works without an explicit `kind`. Any other system name
 * requires one.
 */
export const CANONICAL_SYSTEM_NAMES: Readonly<Record<string, SystemKind>> = {
  'Azure DevOps Cloud': 'azure-devops-cloud',
  'Azure DevOps Server': 'azure-devops-server',
  Jira: 'jira',
  Confluence: 'confluence',
  GitLab: 'gitlab',
};

export function inferSystemKind(systemName: string): SystemKind | undefined {
  return CANONICAL_SYSTEM_NAMES[systemName];
}

export type AdapterRole = 'source' | 'target';

export const ADAPTER_ROLES: readonly AdapterRole[] = ['source', 'target'];
