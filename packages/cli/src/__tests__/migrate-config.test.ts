import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import { Command } from 'commander';

/**
 * The `migrate` command's wiring: it loads config, resolves credentials, hands
 * off to the orchestrator and writes the report. The migration behaviour itself
 * is tested in `@clothed-stability/migrators`, against the real adapters.
 */

const { info, warn, error, runMigration, writeRunArtifacts, printRunSummary, createAdoClient } =
  vi.hoisted(() => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    runMigration: vi.fn(),
    // Declared with its real signature so `mock.calls[n][1]` is typed as the path.
    writeRunArtifacts: vi.fn((_report: unknown, path: string) =>
      Promise.resolve({
        json: path,
        summary: path,
        inventoryCsv: path,
        itemsCsv: path,
      }),
    ),
    printRunSummary: vi.fn(),
    createAdoClient: vi.fn(),
  }));

vi.mock('@clothed-stability/utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@clothed-stability/utils')>()),
  createLogger: (): { info: typeof info; warn: typeof warn; error: typeof error } => ({
    info,
    warn,
    error,
  }),
}));

// Only the client factory is replaced: `@clothed-stability/adapters` imports the
// real adapter factories from this package, and the registry must stay real.
vi.mock('@clothed-stability/ado-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@clothed-stability/ado-client')>()),
  createAdoClient,
}));

vi.mock('@clothed-stability/migrators', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@clothed-stability/migrators')>()),
  runMigration,
  writeRunArtifacts,
  printRunSummary,
}));

import { registerMigrateCommand } from '../commands/migrate.js';

const V1_CONFIG = {
  source: {
    organizationUrl: 'https://dev.azure.com/example-source',
    project: 'SourceProject',
    auth: { type: 'pat', tokenEnvVar: 'ADO_SOURCE_PAT' },
  },
  target: {
    organizationUrl: 'https://dev.azure.com/example-target',
    project: 'TargetProject',
    auth: { type: 'pat', tokenEnvVar: 'ADO_TARGET_PAT' },
  },
};

function emptyReport(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    configPath: 'c.json',
    configVersion: 1,
    dryRun: false,
    startedAt: '2026-12-15T00:00:00.000Z',
    completedAt: '2026-12-15T00:00:01.000Z',
    durationMs: 1000,
    systems: [],
    domains: [],
    summary: { totalItems: 0, counts: {}, domainsRun: 1, failed: 0 },
    ...overrides,
  };
}

let dir: string | undefined;
let stdout: MockInstance<typeof process.stdout.write> | undefined;

function writeConfig(content: unknown): string {
  dir = mkdtempSync(join(tmpdir(), 'cli-migrate-test-'));
  const filePath = join(dir, 'config.json');
  writeFileSync(filePath, JSON.stringify(content), 'utf-8');
  return filePath;
}

function run(filePath: string, ...extra: string[]): Promise<Command> {
  const program = new Command();
  program.name('ado-migrate').exitOverride();
  registerMigrateCommand(program);
  return program.parseAsync(['node', 'ado-migrate', 'migrate', '--config', filePath, ...extra], {
    from: 'node',
  });
}

beforeEach(() => {
  info.mockReset();
  warn.mockReset();
  error.mockReset();
  runMigration.mockReset();
  writeRunArtifacts.mockReset();
  printRunSummary.mockReset();
  runMigration.mockResolvedValue(emptyReport());
  writeRunArtifacts.mockImplementation((_report: unknown, path: string) =>
    Promise.resolve({ json: path, summary: path, inventoryCsv: path, itemsCsv: path }),
  );
  stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  process.env['ADO_SOURCE_PAT'] = 'fake-source-pat';
  process.env['ADO_TARGET_PAT'] = 'fake-target-pat';
  process.exitCode = undefined;
});

afterEach(() => {
  stdout?.mockRestore();
  delete process.env['ADO_SOURCE_PAT'];
  delete process.env['ADO_TARGET_PAT'];
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  process.exitCode = undefined;
});

describe('migrate command', () => {
  it('loads a v1 config and hands the normalized form to the orchestrator', async () => {
    await run(writeConfig(V1_CONFIG));

    expect(runMigration).toHaveBeenCalledTimes(1);
    const passed = runMigration.mock.calls[0]?.[0] as {
      config: { sourceVersion: number; domains: { domain: string }[] };
      dryRun: boolean;
    };
    expect(passed.config.sourceVersion).toBe(1);
    expect(passed.config.domains.map((d) => d.domain)).toEqual(['workItems']);
    expect(passed.dryRun).toBe(false);
  });

  it('resolves credentials before the orchestrator is called', async () => {
    await run(writeConfig(V1_CONFIG));
    const passed = runMigration.mock.calls[0]?.[0] as { credentials: Map<string, string> };
    expect([...passed.credentials.keys()].sort()).toEqual([
      'Azure DevOps (source)',
      'Azure DevOps (target)',
    ]);
  });

  it('writes the report to the configured path', async () => {
    await run(writeConfig(V1_CONFIG));
    expect(writeRunArtifacts).toHaveBeenCalledTimes(1);
    expect(writeRunArtifacts.mock.calls[0]?.[1]).toBe('./output/migration-report.json');
  });

  // A preview must never replace the record of a live run.
  it('writes a dry run to its own default file, not the live report path', async () => {
    await run(writeConfig(V1_CONFIG), '--dry-run');
    expect(writeRunArtifacts.mock.calls[0]?.[1]).toBe('output/dry-run-report.json');
  });

  it('prints the readable summary to stdout', async () => {
    runMigration.mockResolvedValue(emptyReport({ dryRun: true }));
    await run(writeConfig(V1_CONFIG), '--dry-run');
    const printed = stdout?.mock.calls.map((c) => String(c[0])).join('') ?? '';
    expect(printed).toContain('Migration report: DRY RUN (nothing was written to any target)');
  });

  it('honours --report', async () => {
    await run(writeConfig(V1_CONFIG), '--report', './custom/report.json');
    expect(writeRunArtifacts.mock.calls[0]?.[1]).toBe('./custom/report.json');
  });

  it('passes --limit through on a dry run', async () => {
    await run(writeConfig(V1_CONFIG), '--dry-run', '--limit', '25');
    expect((runMigration.mock.calls[0]?.[0] as { limit: number }).limit).toBe(25);
  });

  it('refuses --limit without --dry-run, exiting 2 before any work', async () => {
    await expect(run(writeConfig(V1_CONFIG), '--limit', '25')).rejects.toThrow(
      /--limit is only allowed on a dry run/,
    );
    expect(process.exitCode).toBe(2);
    expect(runMigration).not.toHaveBeenCalled();
  });

  it('rejects a non-numeric --limit', async () => {
    await expect(run(writeConfig(V1_CONFIG), '--dry-run', '--limit', 'ten')).rejects.toThrow();
    expect(runMigration).not.toHaveBeenCalled();
  });

  it('bounds every request with a timeout unless it is switched off', async () => {
    const configPath = writeConfig(V1_CONFIG);
    await run(configPath, '--dry-run');
    expect(typeof (runMigration.mock.calls[0]?.[0] as { fetchFn?: unknown }).fetchFn).toBe(
      'function',
    );

    runMigration.mockClear();
    await run(configPath, '--dry-run', '--request-timeout', '0');
    expect(runMigration.mock.calls[0]?.[0]).not.toHaveProperty('fetchFn');
  });

  it('passes --dry-run through', async () => {
    await run(writeConfig(V1_CONFIG), '--dry-run');
    expect((runMigration.mock.calls[0]?.[0] as { dryRun: boolean }).dryRun).toBe(true);
  });

  it('passes repeated --domain through', async () => {
    await run(writeConfig(V1_CONFIG), '--domain', 'workItems', '--domain', 'wiki');
    expect((runMigration.mock.calls[0]?.[0] as { domains: string[] }).domains).toEqual([
      'workItems',
      'wiki',
    ]);
  });

  it('omits the domain filter when none is given, so all configured domains run', async () => {
    await run(writeConfig(V1_CONFIG));
    expect(runMigration.mock.calls[0]?.[0]).not.toHaveProperty('domains');
  });

  it('exits 1 when items failed', async () => {
    runMigration.mockResolvedValue(
      emptyReport({ summary: { totalItems: 3, counts: {}, domainsRun: 1, failed: 2 } }),
    );
    await run(writeConfig(V1_CONFIG));
    expect(process.exitCode).toBe(1);
  });

  it('exits 0 when nothing failed', async () => {
    await run(writeConfig(V1_CONFIG));
    expect(process.exitCode).toBeUndefined();
  });
});

describe('migrate command failure modes', () => {
  it('exits 2 on an invalid config and never calls the orchestrator', async () => {
    const bad = writeConfig({
      ...V1_CONFIG,
      source: { ...V1_CONFIG.source, organizationUrl: 'x' },
    });
    await expect(run(bad)).rejects.toThrow(/source\.organizationUrl/);
    expect(process.exitCode).toBe(2);
    expect(runMigration).not.toHaveBeenCalled();
  });

  it('exits 3 on a missing credential and never calls the orchestrator', async () => {
    delete process.env['ADO_TARGET_PAT'];
    await expect(run(writeConfig(V1_CONFIG))).rejects.toThrow(/ADO_TARGET_PAT/);
    expect(process.exitCode).toBe(3);
    expect(runMigration).not.toHaveBeenCalled();
  });

  it('rejects an unparseable --since before doing any work', async () => {
    await expect(run(writeConfig(V1_CONFIG), '--since', 'yesterday')).rejects.toThrow(
      /not a valid ISO 8601 timestamp/,
    );
    expect(process.exitCode).toBe(2);
    expect(runMigration).not.toHaveBeenCalled();
  });

  it('passes a valid --since through as a Date', async () => {
    await run(writeConfig(V1_CONFIG), '--since', '2026-01-02T03:04:05Z');
    const passed = runMigration.mock.calls[0]?.[0] as { since: Date };
    expect(passed.since.toISOString()).toBe('2026-01-02T03:04:05.000Z');
  });

  it('does not write a report when the orchestrator aborts', async () => {
    runMigration.mockRejectedValue(new Error('Preflight failed for domain "workItems"'));
    await expect(run(writeConfig(V1_CONFIG))).rejects.toThrow(/Preflight failed/);
    expect(writeRunArtifacts).not.toHaveBeenCalled();
  });
});
