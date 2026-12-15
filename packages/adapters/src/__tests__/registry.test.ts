import { describe, expect, it } from 'vitest';
import { BUILT_IN_ADAPTERS, createRegistry, isEmptyBuild } from '../index.js';

describe('built-in adapter registration', () => {
  it('builds a registry without throwing', () => {
    expect(() => createRegistry()).not.toThrow();
  });

  it('registers each (kind, domain, role) at most once', () => {
    // buildRegistry throws on a duplicate, so this is really a guard against a
    // future copy-paste in BUILT_IN_ADAPTERS.
    const slots = BUILT_IN_ADAPTERS.map(
      (a) => `${a.descriptor.kind}|${a.descriptor.domain}|${a.descriptor.role}`,
    );
    expect(new Set(slots).size).toBe(slots.length);
  });

  it('reports an empty build consistently with the registry', () => {
    expect(isEmptyBuild()).toBe(createRegistry().list().length === 0);
  });
});
