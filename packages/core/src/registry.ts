import type { AdapterDescriptor, SourceAdapter, TargetAdapter } from './canonical/adapter.js';
import type { AdapterRole, DomainName, SystemKind } from './canonical/names.js';

export interface AdapterRegistry {
  getSource<T>(kind: SystemKind, domain: DomainName): SourceAdapter<T> | undefined;
  getTarget<T>(kind: SystemKind, domain: DomainName): TargetAdapter<T> | undefined;
  /** Everything registered. Backs `ado-migrate plugins list`. */
  list(): readonly AdapterDescriptor[];
  /** Which kinds can serve this domain in this role. Builds validation errors. */
  kindsSupporting(domain: DomainName, role: AdapterRole): readonly SystemKind[];
  /** True when any adapter is registered for this kind in any domain or role. */
  hasKind(kind: SystemKind): boolean;
}

/**
 * Anything the registry accepts: a source or target adapter carrying its own
 * descriptor.
 *
 * `unknown` rather than a specific canonical type, so an adapter package can
 * register `SourceAdapter<CanonicalWorkItem>` without a cast at the call site.
 * `extract` returns its type parameter (covariant) and `upsert` takes it as a
 * method parameter (bivariant under TypeScript's method rules), so both concrete
 * adapters are assignable here. The concrete type is restored by the type
 * argument on `getSource` / `getTarget`.
 */
export type RegistrableAdapter = SourceAdapter<unknown> | TargetAdapter<unknown>;

function slot(kind: SystemKind, domain: DomainName, role: AdapterRole): string {
  return `${kind}|${domain}|${role}`;
}

/**
 * Builds the registry from a static list of adapters.
 *
 * Registration is deliberately static and compiled in: an air-gapped install has
 * nothing to fetch a plugin from, loading arbitrary code from disk in an
 * accredited environment is a supply-chain problem rather than a feature, and a
 * fixed list lets the compiler prove every (kind, domain, role) is wired.
 * See SPEC.md section 7.4.
 *
 * @throws if two adapters claim the same (kind, domain, role).
 */
export function buildRegistry(adapters: readonly RegistrableAdapter[]): AdapterRegistry {
  const bySlot = new Map<string, RegistrableAdapter>();
  const descriptors: AdapterDescriptor[] = [];

  for (const adapter of adapters) {
    const { kind, domain, role } = adapter.descriptor;
    const key = slot(kind, domain, role);

    const existing = bySlot.get(key);
    if (existing !== undefined) {
      throw new Error(
        `Duplicate adapter registration for kind "${kind}", domain "${domain}", role "${role}". ` +
          'Each (kind, domain, role) must be registered exactly once.',
      );
    }

    bySlot.set(key, adapter);
    descriptors.push(adapter.descriptor);
  }

  const sortedDescriptors = [...descriptors].sort(
    (a, b) =>
      a.domain.localeCompare(b.domain) ||
      a.role.localeCompare(b.role) ||
      a.kind.localeCompare(b.kind),
  );

  return {
    getSource<T>(kind: SystemKind, domain: DomainName): SourceAdapter<T> | undefined {
      const found = bySlot.get(slot(kind, domain, 'source'));
      return found as SourceAdapter<T> | undefined;
    },

    getTarget<T>(kind: SystemKind, domain: DomainName): TargetAdapter<T> | undefined {
      const found = bySlot.get(slot(kind, domain, 'target'));
      return found as TargetAdapter<T> | undefined;
    },

    list(): readonly AdapterDescriptor[] {
      return sortedDescriptors;
    },

    kindsSupporting(domain: DomainName, role: AdapterRole): readonly SystemKind[] {
      return sortedDescriptors
        .filter((d) => d.domain === domain && d.role === role)
        .map((d) => d.kind)
        .sort((a, b) => a.localeCompare(b));
    },

    hasKind(kind: SystemKind): boolean {
      return sortedDescriptors.some((d) => d.kind === kind);
    },
  };
}

/**
 * Roles a kind supports for a domain. Used by the config layer to tell
 * "this system has no adapter for that domain" apart from "it has one, but not
 * in that role" — two different errors with two different fixes.
 */
export function rolesSupporting(
  registry: AdapterRegistry,
  kind: SystemKind,
  domain: DomainName,
): readonly AdapterRole[] {
  return registry
    .list()
    .filter((d) => d.kind === kind && d.domain === domain)
    .map((d) => d.role);
}
