import {
  CANONICAL_SYSTEM_NAMES,
  DOMAIN_NAMES,
  SYSTEM_KINDS,
  inferSystemKind,
  isDomainName,
} from '../canonical/names.js';
import type { AdapterRole, DomainName, SystemKind } from '../canonical/names.js';
import type { AdapterRegistry } from '../registry.js';
import { rolesSupporting } from '../registry.js';
import { ALLOWED_AUTH_SCHEMES, REQUIRED_SETTINGS, SETTING_KEYS } from './normalized.js';
import type { NormalizedConfig, NormalizedDomain, NormalizedSystem } from './normalized.js';
import type { ConfigV2 } from './v2-schema.js';

/**
 * Stage two of config validation: everything the Zod schema cannot express.
 *
 * Kind inference, per-kind required settings, auth-scheme compatibility, system
 * name resolution, and adapter availability for each (domain, role). Every
 * message names the config path, what was wrong, and the allowed values, because
 * a validation error that does not say what to type instead is only half an
 * error. See SPEC.md section 9.6.
 */

export interface ValidationProblem {
  /** Dotted config path, e.g. `config.domains.wiki.target`. */
  readonly path: string;
  readonly message: string;
  /**
   * `adapter-availability` problems are the ones that depend on which adapters
   * this build registered. A caller running against an empty registry can
   * downgrade just these rather than suppressing real config errors.
   */
  readonly kind: 'shape' | 'adapter-availability';
}

export interface ValidationOutcome {
  readonly config?: NormalizedConfig;
  readonly problems: readonly ValidationProblem[];
}

function quoteList(values: readonly string[]): string {
  return values
    .map((v) => `"${v}"`)
    .sort((a, b) => a.localeCompare(b))
    .join(', ');
}

function problem(path: string, message: string): ValidationProblem {
  return { path, message, kind: 'shape' };
}

function availability(path: string, message: string): ValidationProblem {
  return { path, message, kind: 'adapter-availability' };
}

/** Renders problems in the same one-line-per-issue form the v1 loader uses. */
export function formatProblems(problems: readonly ValidationProblem[]): string {
  return problems.map((p) => `  - ${p.path}: ${p.message}`).join('\n');
}

function normalizeSystem(
  name: string,
  raw: ConfigV2['systems'][string],
  problems: ValidationProblem[],
  registry: AdapterRegistry | undefined,
): NormalizedSystem | undefined {
  const path = `config.systems."${name}"`;

  const kind: SystemKind | undefined = raw.kind ?? inferSystemKind(name);
  if (kind === undefined) {
    problems.push(
      problem(
        path,
        `"kind" is required because "${name}" is not a known system name. ` +
          `Known names: ${quoteList(Object.keys(CANONICAL_SYSTEM_NAMES))}. ` +
          `Valid kinds: ${quoteList([...SYSTEM_KINDS])}.`,
      ),
    );
    return undefined;
  }

  if (registry !== undefined && !registry.hasKind(kind)) {
    problems.push(
      availability(
        path,
        `kind "${kind}" is defined but not implemented in this build. ` +
          'Run "ado-migrate plugins list" to see available adapters.',
      ),
    );
  }

  for (const required of REQUIRED_SETTINGS[kind]) {
    const value = raw[required as 'project' | 'projectKey' | 'spaceKey' | 'group'];
    if (value === undefined) {
      problems.push(problem(path, `"${required}" is required for kind "${kind}".`));
    }
  }

  const allowedSchemes = ALLOWED_AUTH_SCHEMES[kind];
  if (!allowedSchemes.includes(raw.auth.type)) {
    problems.push(
      problem(
        `${path}.auth`,
        `auth type "${raw.auth.type}" is not valid for kind "${kind}". ` +
          `Allowed: ${quoteList([...allowedSchemes])}.`,
      ),
    );
  }

  const settings: Record<string, string | undefined> = {};
  for (const key of SETTING_KEYS) {
    const value = raw[key];
    if (value !== undefined) settings[key] = value;
  }

  return {
    name,
    kind,
    baseUrl: raw.baseUrl,
    ...(raw.deployment !== undefined ? { deployment: raw.deployment } : {}),
    auth: raw.auth,
    settings,
  };
}

function checkDomainEndpoint(
  domain: DomainName,
  role: AdapterRole,
  systemName: string,
  systems: ReadonlyMap<string, NormalizedSystem>,
  registry: AdapterRegistry | undefined,
  problems: ValidationProblem[],
): void {
  const path = `config.domains.${domain}.${role}`;
  const system = systems.get(systemName);

  if (system === undefined) {
    problems.push(
      problem(
        path,
        `unknown system "${systemName}". Defined systems: ${quoteList([...systems.keys()])}.`,
      ),
    );
    return;
  }

  if (registry === undefined) return;

  const adapter =
    role === 'source'
      ? registry.getSource(system.kind, domain)
      : registry.getTarget(system.kind, domain);
  if (adapter !== undefined) return;

  const otherRoles = rolesSupporting(registry, system.kind, domain);
  if (otherRoles.length > 0) {
    problems.push(
      availability(
        path,
        `system "${systemName}" (kind "${system.kind}") has no ${role} adapter for ` +
          `domain "${domain}". It supports domain "${domain}" as: ${otherRoles.join(', ')}.`,
      ),
    );
    return;
  }

  // Name the systems the user actually configured that *could* do the job,
  // which is more useful than naming kinds they have not set up.
  const capableKinds = new Set(registry.kindsSupporting(domain, role));
  const capableSystems = [...systems.values()]
    .filter((s) => capableKinds.has(s.kind))
    .map((s) => s.name);

  const suffix =
    capableSystems.length > 0
      ? ` Systems configured with a kind that supports "${domain}" as ${role}: ` +
        `${quoteList(capableSystems)}.`
      : ` No configured system supports "${domain}" as ${role}.`;

  problems.push(
    availability(
      path,
      `system "${systemName}" (kind "${system.kind}") has no ${role} adapter for ` +
        `domain "${domain}".${suffix}`,
    ),
  );
}

/**
 * Validates a schema-valid v2 config and normalizes it.
 *
 * @param raw       Output of `ConfigV2Schema.parse`.
 * @param registry  Adapter registry. Omit to skip every adapter-availability
 *                  check -- used when validating a config in a build whose
 *                  adapters are not relevant.
 */
export function validateConfigV2(raw: ConfigV2, registry?: AdapterRegistry): ValidationOutcome {
  const problems: ValidationProblem[] = [];
  const systems = new Map<string, NormalizedSystem>();

  const systemNames = Object.keys(raw.systems);
  if (systemNames.length === 0) {
    problems.push(problem('config.systems', 'at least one system must be defined.'));
  }

  for (const name of systemNames) {
    const rawSystem = raw.systems[name];
    if (rawSystem === undefined) continue;
    const normalized = normalizeSystem(name, rawSystem, problems, registry);
    if (normalized !== undefined) systems.set(name, normalized);
  }

  const domainKeys = Object.keys(raw.domains);
  if (domainKeys.length === 0) {
    problems.push(problem('config.domains', 'at least one domain must be configured.'));
  }

  const domains: NormalizedDomain[] = [];
  // Iterate the canonical domain order, not the config's key order, so run order
  // and report order are stable regardless of how the file was written.
  for (const domain of DOMAIN_NAMES) {
    const rawDomain = raw.domains[domain];
    if (rawDomain === undefined) continue;

    checkDomainEndpoint(domain, 'source', rawDomain.source, systems, registry, problems);
    checkDomainEndpoint(domain, 'target', rawDomain.target, systems, registry, problems);

    if (rawDomain.source === rawDomain.target) {
      problems.push(
        problem(
          `config.domains.${domain}`,
          `source and target are both "${rawDomain.source}". A domain must move data ` +
            'between two different system instances; define a second system entry if ' +
            'both ends are the same kind.',
        ),
      );
    }

    domains.push({
      domain,
      source: rawDomain.source,
      target: rawDomain.target,
      mapping: rawDomain.mapping,
    });
  }

  for (const key of domainKeys) {
    if (!isDomainName(key)) {
      problems.push(
        problem(
          `config.domains.${key}`,
          `unknown domain "${key}". Known domains: ${quoteList([...DOMAIN_NAMES])}.`,
        ),
      );
    }
  }

  if (problems.length > 0) {
    return { problems };
  }

  return {
    config: {
      sourceVersion: 2,
      systems,
      domains,
      execution: raw.execution,
    },
    problems: [],
  };
}
