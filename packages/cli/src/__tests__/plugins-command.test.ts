import { describe, expect, it } from 'vitest';
import { buildRegistry } from '@clothed-stability/core';
import type { RegistrableAdapter } from '@clothed-stability/core';
import {
  createFakeWorkItemSource,
  createFakeWorkItemTarget,
} from '@clothed-stability/core/testing';
import { collectPluginRows, renderPluginTable } from '../commands/plugins.js';

/**
 * Phase 2 exit criterion: `plugins list` output matches the registry.
 *
 * The rendering is tested against a populated registry even though this build
 * registers nothing, so the command is already correct when phase 3 adds the
 * Azure DevOps adapters rather than being discovered to be wrong then.
 */

function populatedRegistry(): ReturnType<typeof buildRegistry> {
  return buildRegistry([
    createFakeWorkItemSource({
      kind: 'azure-devops-cloud',
      capabilities: { incremental: true, attachments: true },
    }),
    createFakeWorkItemTarget({
      kind: 'jira',
      capabilities: { comments: true, attachments: true },
    }),
  ] as readonly RegistrableAdapter[]);
}

describe('collectPluginRows', () => {
  it('returns one row per registration, matching the registry', () => {
    const registry = populatedRegistry();
    const rows = collectPluginRows(registry);

    expect(rows).toHaveLength(registry.list().length);
    expect(rows.map((r) => `${r.domain}/${r.role}/${r.kind}`)).toEqual(
      registry.list().map((d) => `${d.domain}/${d.role}/${d.kind}`),
    );
  });

  it("reports each adapter's declared capabilities", () => {
    const rows = collectPluginRows(populatedRegistry());

    const source = rows.find((r) => r.role === 'source');
    expect(source?.capabilities).toContain('incremental');
    expect(source?.capabilities).toContain('attachments');
    // The fake source does not claim idempotent upsert; that is a target concern.
    expect(source?.capabilities).not.toContain('idempotentUpsert');

    const target = rows.find((r) => r.role === 'target');
    expect(target?.capabilities).toContain('idempotentUpsert');
    expect(target?.capabilities).toContain('comments');
  });

  it('is empty for an empty registry', () => {
    expect(collectPluginRows(buildRegistry([]))).toEqual([]);
  });
});

describe('renderPluginTable', () => {
  it('renders a header and one aligned row per adapter', () => {
    const output = renderPluginTable(collectPluginRows(populatedRegistry()));
    const lines = output.split('\n');

    expect(lines[0]).toMatch(/^DOMAIN\s+ROLE\s+KIND\s+CAPABILITIES$/);
    expect(lines).toHaveLength(3);
    expect(output).toContain('azure-devops-cloud');
    expect(output).toContain('jira');
  });

  it('aligns the columns', () => {
    const lines = renderPluginTable(collectPluginRows(populatedRegistry())).split('\n');
    const kindColumn = lines.map((line) => line.indexOf(line.trim().split(/\s{2,}/)[2] ?? ''));
    expect(new Set(kindColumn).size).toBe(1);
  });

  // An empty build is the normal state until phase 3, so it must not render as
  // a bare header that looks like a bug.
  it('explains an empty build instead of printing an empty table', () => {
    const output = renderPluginTable([]);
    expect(output).toContain('No adapters are registered in this build.');
    expect(output).toContain('compiled in rather than loaded at runtime');
    expect(output).not.toContain('DOMAIN');
  });
});
