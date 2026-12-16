import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import { Command } from 'commander';

/** The `preflight` command's wiring and exit codes; the checks are tested in migrators. */

const { runPreflight, writePreflightReport } = vi.hoisted(() => ({
  runPreflight: vi.fn(),
  writePreflightReport: vi.fn((_r: unknown, path: string, _text: string) =>
    Promise.resolve({ json: path, text: path.replace(/\.json$/, '.txt') }),
  ),
}));

vi.mock('@clothed-stability/migrators', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@clothed-stability/migrators')>()),
  runPreflight,
  writePreflightReport,
}));

import { registerPreflightCommand } from '../commands/preflight.js';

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

function report(ok: boolean): Record<string, unknown> {
  return {
    configPath: 'c.json',
    generatedAt: '2026-12-15T00:00:00.000Z',
    ok,
    checks: [],
    summary: { passed: ok ? 2 : 1, failed: ok ? 0 : 1 },
    environment: {},
  };
}

let dir: string | undefined;
let stdout: MockInstance<typeof process.stdout.write> | undefined;

function writeConfig(content: unknown): string {
  dir = mkdtempSync(join(tmpdir(), 'cli-preflight-test-'));
  const filePath = join(dir, 'config.json');
  writeFileSync(filePath, JSON.stringify(content), 'utf-8');
  return filePath;
}

function run(filePath: string, ...extra: string[]): Promise<Command> {
  const program = new Command();
  program.name('ado-migrate').exitOverride();
  registerPreflightCommand(program);
  return program.parseAsync(['node', 'ado-migrate', 'preflight', '--config', filePath, ...extra], {
    from: 'node',
  });
}

beforeEach(() => {
  runPreflight.mockReset();
  writePreflightReport.mockClear();
  runPreflight.mockResolvedValue(report(true));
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

describe('preflight command', () => {
  it('exits 0 and writes the report when every check passes', async () => {
    await run(writeConfig(V1_CONFIG));
    expect(process.exitCode).toBeUndefined();
    expect(writePreflightReport.mock.calls[0]?.[1]).toBe('./output/preflight-report.json');
  });

  it('exits 3 when any check fails', async () => {
    runPreflight.mockResolvedValue(report(false));
    await run(writeConfig(V1_CONFIG));
    expect(process.exitCode).toBe(3);
  });

  it('exits 2 on an invalid config without running any check', async () => {
    const bad = writeConfig({
      ...V1_CONFIG,
      source: { ...V1_CONFIG.source, organizationUrl: 'x' },
    });
    await expect(run(bad)).rejects.toThrow(/source\.organizationUrl/);
    expect(process.exitCode).toBe(2);
    expect(runPreflight).not.toHaveBeenCalled();
  });

  it('still runs, and reports, when a credential is missing', async () => {
    delete process.env['ADO_TARGET_PAT'];
    runPreflight.mockResolvedValue(report(false));
    await run(writeConfig(V1_CONFIG));
    const passed = runPreflight.mock.calls[0]?.[0] as {
      credentialProblems: { message: string }[];
    };
    expect(passed.credentialProblems).toHaveLength(1);
    expect(passed.credentialProblems[0]?.message).toContain('ADO_TARGET_PAT');
    expect(process.exitCode).toBe(3);
  });

  it('honours --report and --domain and applies a request timeout by default', async () => {
    await run(writeConfig(V1_CONFIG), '--report', './x/pf.json', '--domain', 'workItems');
    expect(writePreflightReport.mock.calls[0]?.[1]).toBe('./x/pf.json');
    const passed = runPreflight.mock.calls[0]?.[0] as { domains: string[]; fetchFn: unknown };
    expect(passed.domains).toEqual(['workItems']);
    expect(typeof passed.fetchFn).toBe('function');
  });
});
