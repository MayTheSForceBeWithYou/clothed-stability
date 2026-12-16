import type { Command } from 'commander';
import { createRegistry } from '@clothed-stability/adapters';
import type { AdapterRegistry, DomainCapabilities } from '@clothed-stability/core';

/**
 * `ado-migrate plugins list`.
 *
 * On an air-gapped host there is no other way to discover what a build supports,
 * and the config validation errors point operators here by name. Output goes to
 * stdout rather than the log stream because it is the command's product, not a
 * diagnostic.
 */

const CAPABILITY_KEYS = [
  'attachments',
  'comments',
  'history',
  'links',
  'hierarchy',
  'customFields',
  'incremental',
  'idempotentUpsert',
  'dryRunPreflight',
] as const satisfies readonly (keyof DomainCapabilities)[];

function capabilitySummary(capabilities: DomainCapabilities): string {
  const present = CAPABILITY_KEYS.filter((key) => capabilities[key]);
  return present.length > 0 ? present.join(' ') : '(none)';
}

interface PluginRow {
  readonly domain: string;
  readonly role: string;
  readonly kind: string;
  readonly capabilities: string;
}

export function collectPluginRows(registry: AdapterRegistry): readonly PluginRow[] {
  return registry.list().map((descriptor) => {
    const adapter =
      descriptor.role === 'source'
        ? registry.getSource(descriptor.kind, descriptor.domain)
        : registry.getTarget(descriptor.kind, descriptor.domain);

    return {
      domain: descriptor.domain,
      role: descriptor.role,
      kind: descriptor.kind,
      capabilities:
        adapter === undefined ? '(unresolvable)' : capabilitySummary(adapter.capabilities),
    };
  });
}

export function renderPluginTable(rows: readonly PluginRow[]): string {
  if (rows.length === 0) {
    return [
      'No adapters are registered in this build.',
      '',
      'Adapters are compiled in rather than loaded at runtime, so an empty list',
      'means this build cannot migrate any domain yet. See packages/adapters.',
    ].join('\n');
  }

  const header: PluginRow = {
    domain: 'DOMAIN',
    role: 'ROLE',
    kind: 'KIND',
    capabilities: 'CAPABILITIES',
  };
  const all = [header, ...rows];
  const width = (pick: (row: PluginRow) => string): number =>
    Math.max(...all.map((row) => pick(row).length));

  const domainWidth = width((r) => r.domain);
  const roleWidth = width((r) => r.role);
  const kindWidth = width((r) => r.kind);

  return all
    .map((row) =>
      [
        row.domain.padEnd(domainWidth),
        row.role.padEnd(roleWidth),
        row.kind.padEnd(kindWidth),
        row.capabilities,
      ].join('  '),
    )
    .join('\n');
}

export function registerPluginsCommand(program: Command): void {
  const plugins = program
    .command('plugins')
    .description(
      'Inspect the adapters compiled into this build (adapters are not loaded at runtime, so ' +
        'this is the only way to see what a given install supports)',
    );

  plugins
    .command('list')
    .description('List every registered adapter with its domain, role and capabilities')
    .option('--json', 'Emit JSON instead of a table', false)
    .addHelpText(
      'after',
      `
Examples:
  ado-migrate plugins list
  ado-migrate plugins list --json

Columns: DOMAIN (e.g. workItems), ROLE (source or target), KIND (system type), and the
capabilities that adapter implements.`,
    )
    .action((options: { json: boolean }) => {
      const rows = collectPluginRows(createRegistry());
      if (options.json) {
        process.stdout.write(`${JSON.stringify(rows, null, 2)}\n`);
        return;
      }
      process.stdout.write(`${renderPluginTable(rows)}\n`);
    });
}
