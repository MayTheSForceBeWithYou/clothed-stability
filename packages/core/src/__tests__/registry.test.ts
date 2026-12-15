import { describe, expect, it } from 'vitest';
import { buildRegistry, rolesSupporting } from '../registry.js';
import { noCapabilities } from '../canonical/adapter.js';
import type {
  AdapterContext,
  AdapterDescriptor,
  ExtractOptions,
  PreflightReport,
  SourceAdapter,
  TargetAdapter,
  UpsertOutcome,
} from '../canonical/adapter.js';
import type { CanonicalWorkItem } from '../canonical/entities.js';

function okPreflight(): Promise<PreflightReport> {
  return Promise.resolve({ ok: true, problems: [], warnings: [] });
}

function emptyAsyncIterable<T>(): AsyncIterable<T> {
  return {
    [Symbol.asyncIterator](): AsyncIterator<T, undefined> {
      return {
        next(): Promise<IteratorResult<T, undefined>> {
          return Promise.resolve({ done: true, value: undefined });
        },
      };
    },
  };
}

function stubSource(descriptor: AdapterDescriptor): SourceAdapter<CanonicalWorkItem> {
  return {
    descriptor,
    capabilities: { ...noCapabilities(), links: true },
    preflight: okPreflight,
    extract(_ctx: AdapterContext, _options: ExtractOptions): AsyncIterable<CanonicalWorkItem> {
      // Yields nothing: the registry only resolves adapters, it never runs them.
      return emptyAsyncIterable<CanonicalWorkItem>();
    },
  };
}

function stubTarget(descriptor: AdapterDescriptor): TargetAdapter<CanonicalWorkItem> {
  return {
    descriptor,
    capabilities: { ...noCapabilities(), idempotentUpsert: true },
    preflight: okPreflight,
    upsert(): Promise<UpsertOutcome> {
      return Promise.resolve({ action: 'created', targetId: 'STUB-1' });
    },
  };
}

const adoWorkItemSource = stubSource({
  kind: 'azure-devops-cloud',
  domain: 'workItems',
  role: 'source',
});
const adoWorkItemTarget = stubTarget({
  kind: 'azure-devops-cloud',
  domain: 'workItems',
  role: 'target',
});
const jiraWorkItemTarget = stubTarget({ kind: 'jira', domain: 'workItems', role: 'target' });
const confluenceWikiTarget = stubTarget({ kind: 'confluence', domain: 'wiki', role: 'target' });

function fullRegistry(): ReturnType<typeof buildRegistry> {
  return buildRegistry([
    adoWorkItemSource,
    adoWorkItemTarget,
    jiraWorkItemTarget,
    confluenceWikiTarget,
  ]);
}

describe('buildRegistry', () => {
  // Phase 1 exit criterion: the registry resolves a registered stub adapter.
  it('resolves a registered source adapter', () => {
    const resolved = fullRegistry().getSource<CanonicalWorkItem>('azure-devops-cloud', 'workItems');
    expect(resolved).toBeDefined();
    expect(resolved?.descriptor).toEqual({
      kind: 'azure-devops-cloud',
      domain: 'workItems',
      role: 'source',
    });
  });

  it('resolves a registered target adapter', () => {
    const resolved = fullRegistry().getTarget<CanonicalWorkItem>('jira', 'workItems');
    expect(resolved).toBeDefined();
    expect(resolved?.capabilities.idempotentUpsert).toBe(true);
  });

  it('does not resolve a source when only a target is registered', () => {
    expect(fullRegistry().getSource('jira', 'workItems')).toBeUndefined();
  });

  it('returns undefined for an unregistered kind', () => {
    expect(fullRegistry().getTarget('gitlab', 'repos')).toBeUndefined();
  });

  it('returns undefined for a domain the kind does not serve', () => {
    expect(fullRegistry().getTarget('jira', 'repos')).toBeUndefined();
  });

  it('rejects two adapters claiming the same kind, domain and role', () => {
    const duplicate = stubTarget({ kind: 'jira', domain: 'workItems', role: 'target' });
    expect(() => buildRegistry([jiraWorkItemTarget, duplicate])).toThrow(
      /Duplicate adapter registration for kind "jira", domain "workItems", role "target"/,
    );
  });

  it('allows the same kind to serve several domains and roles', () => {
    const registry = fullRegistry();
    expect(registry.getSource('azure-devops-cloud', 'workItems')).toBeDefined();
    expect(registry.getTarget('azure-devops-cloud', 'workItems')).toBeDefined();
  });

  it('is empty but usable with no adapters', () => {
    const registry = buildRegistry([]);
    expect(registry.list()).toEqual([]);
    expect(registry.getSource('jira', 'workItems')).toBeUndefined();
    expect(registry.kindsSupporting('workItems', 'target')).toEqual([]);
    expect(registry.hasKind('jira')).toBe(false);
  });
});

describe('list', () => {
  it('reports every registration, deterministically ordered', () => {
    // Ordered by domain, then role, then kind.
    expect(fullRegistry().list()).toEqual([
      { kind: 'confluence', domain: 'wiki', role: 'target' },
      { kind: 'azure-devops-cloud', domain: 'workItems', role: 'source' },
      { kind: 'azure-devops-cloud', domain: 'workItems', role: 'target' },
      { kind: 'jira', domain: 'workItems', role: 'target' },
    ]);
  });
});

describe('kindsSupporting', () => {
  // This is what turns an unknown-system error into an actionable one.
  it('lists the kinds that can serve a domain in a role', () => {
    expect(fullRegistry().kindsSupporting('workItems', 'target')).toEqual([
      'azure-devops-cloud',
      'jira',
    ]);
  });

  it('distinguishes source from target support', () => {
    expect(fullRegistry().kindsSupporting('wiki', 'target')).toEqual(['confluence']);
    expect(fullRegistry().kindsSupporting('wiki', 'source')).toEqual([]);
  });

  it('is empty for a domain with no adapters', () => {
    expect(fullRegistry().kindsSupporting('artifacts', 'target')).toEqual([]);
  });
});

describe('hasKind', () => {
  it('distinguishes a registered kind from a declared-but-unimplemented one', () => {
    const registry = fullRegistry();
    expect(registry.hasKind('jira')).toBe(true);
    // Declared in SYSTEM_KINDS but intentionally not registered.
    expect(registry.hasKind('azure-devops-server')).toBe(false);
  });
});

describe('rolesSupporting', () => {
  it('tells "no adapter for this domain" apart from "wrong role"', () => {
    const registry = fullRegistry();
    // Jira serves workItems, but only as a target.
    expect(rolesSupporting(registry, 'jira', 'workItems')).toEqual(['target']);
    // Jira serves repos in no role at all.
    expect(rolesSupporting(registry, 'jira', 'repos')).toEqual([]);
  });
});
