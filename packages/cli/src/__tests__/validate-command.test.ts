import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Command } from 'commander';

const { info, warn, error, validateConnection, createAdoClient } = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  validateConnection: vi.fn(() => Promise.resolve()),
  createAdoClient: vi.fn(),
}));

vi.mock('@clothed-stability/utils', () => ({
  createLogger: (): {
    info: typeof info;
    warn: typeof warn;
    error: typeof error;
  } => ({ info, warn, error }),
}));

vi.mock('@clothed-stability/ado-client', () => ({ createAdoClient }));

import { registerValidateCommand } from '../commands/validate.js';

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

const V2_CONFIG = {
  version: 2,
  systems: {
    'Azure DevOps Cloud': {
      baseUrl: 'https://dev.azure.com/gps-aie-devops',
      project: 'AIE',
      auth: { type: 'pat', tokenEnvVar: 'ADO_SOURCE_PAT' },
    },
    Jira: {
      baseUrl: 'https://jira.example.army.mil',
      deployment: 'datacenter',
      projectKey: 'AIE',
      auth: { type: 'bearer', tokenEnvVar: 'JIRA_TOKEN' },
    },
  },
  domains: { workItems: { source: 'Azure DevOps Cloud', target: 'Jira' } },
};

let dir: string | undefined;

function writeConfig(content: unknown): string {
  dir = mkdtempSync(join(tmpdir(), 'cli-validate-test-'));
  const filePath = join(dir, 'config.json');
  writeFileSync(filePath, JSON.stringify(content), 'utf-8');
  return filePath;
}

function createProgram(): Command {
  const program = new Command();
  program.name('ado-migrate').exitOverride();
  registerValidateCommand(program);
  return program;
}

function run(filePath: string, ...extra: string[]): Promise<Command> {
  return createProgram().parseAsync(
    ['node', 'ado-migrate', 'validate', '--config', filePath, ...extra],
    { from: 'node' },
  );
}

function messages(mock: typeof info): string[] {
  return mock.mock.calls.map((call) => (typeof call[0] === 'string' ? call[0] : String(call[1])));
}

beforeEach(() => {
  info.mockReset();
  warn.mockReset();
  error.mockReset();
  validateConnection.mockReset();
  createAdoClient.mockReset();
  validateConnection.mockResolvedValue(undefined);
  createAdoClient.mockReturnValue({ validateConnection });
  process.env['ADO_SOURCE_PAT'] = 'fake-source-pat';
  process.env['ADO_TARGET_PAT'] = 'fake-target-pat';
  process.env['JIRA_TOKEN'] = 'fake-jira-token';
});

afterEach(() => {
  delete process.env['ADO_SOURCE_PAT'];
  delete process.env['ADO_TARGET_PAT'];
  delete process.env['JIRA_TOKEN'];
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  vi.unstubAllGlobals();
});

describe('validate command, v1 config', () => {
  it('validates a connection for each upconverted system', async () => {
    const program = createProgram();
    await expect(
      program.parseAsync(['node', 'ado-migrate', 'validate', '--config', writeConfig(V1_CONFIG)], {
        from: 'node',
      }),
    ).resolves.toBe(program);

    expect(createAdoClient).toHaveBeenCalledTimes(2);
    expect(validateConnection).toHaveBeenCalledTimes(2);
    expect(messages(info)).toContain('All configured system connections are valid');
  });

  it('reports the config version and both systems without leaking a token', async () => {
    await run(writeConfig(V1_CONFIG));

    const payload = info.mock.calls.find((c) => c[1] === 'Config is structurally valid')?.[0] as
      | { configVersion: number; systems: { name: string; credential: string }[] }
      | undefined;

    expect(payload?.configVersion).toBe(1);
    expect(payload?.systems.map((s) => s.name)).toEqual([
      'Azure DevOps (source)',
      'Azure DevOps (target)',
    ]);
    // The credential's source is reported; its value never is.
    expect(payload?.systems.map((s) => s.credential)).toEqual([
      'env:ADO_SOURCE_PAT',
      'env:ADO_TARGET_PAT',
    ]);
    expect(JSON.stringify(payload)).not.toContain('fake-source-pat');
  });
});

describe('validate command, credential preflight', () => {
  it('fails naming the system and the variable, before touching the network', async () => {
    delete process.env['ADO_TARGET_PAT'];

    await expect(run(writeConfig(V1_CONFIG))).rejects.toThrow(
      /systems\."Azure DevOps \(target\)"\.auth\.tokenEnvVar "ADO_TARGET_PAT" is not set/,
    );

    // The cheap check runs first: no client is constructed at all.
    expect(createAdoClient).not.toHaveBeenCalled();
    expect(validateConnection).not.toHaveBeenCalled();
  });

  it('reports every missing credential in one run', async () => {
    delete process.env['ADO_SOURCE_PAT'];
    delete process.env['ADO_TARGET_PAT'];

    await expect(run(writeConfig(V1_CONFIG))).rejects.toThrow(/2 credential problem\(s\)/);
    expect(error).toHaveBeenCalledTimes(2);
  });
});

describe('validate command, --offline', () => {
  it('makes no network calls', async () => {
    await run(writeConfig(V1_CONFIG), '--offline');

    expect(createAdoClient).not.toHaveBeenCalled();
    expect(messages(info)).toContain('Offline validation complete; no network calls were made');
  });

  it('still fails on a missing credential', async () => {
    delete process.env['ADO_SOURCE_PAT'];
    await expect(run(writeConfig(V1_CONFIG), '--offline')).rejects.toThrow(/ADO_SOURCE_PAT/);
  });

  it('still fails on an invalid config', async () => {
    const bad = writeConfig({
      ...V1_CONFIG,
      source: { ...V1_CONFIG.source, organizationUrl: 'x' },
    });
    await expect(run(bad, '--offline')).rejects.toThrow(/source\.organizationUrl/);
  });
});

describe('validate command, v2 config', () => {
  it('accepts a v2 config and resolves both credentials', async () => {
    await run(writeConfig(V2_CONFIG), '--offline');

    const payload = info.mock.calls.find((c) => c[1] === 'Config is structurally valid')?.[0] as
      | { configVersion: number; systems: { name: string; kind: string }[] }
      | undefined;

    expect(payload?.configVersion).toBe(2);
    expect(payload?.systems.map((s) => s.kind)).toEqual(['azure-devops-cloud', 'jira']);
    expect(messages(info)).toContain('All referenced credentials resolved');
  });

  it('warns that adapter resolution was not enforced in an empty build', async () => {
    await run(writeConfig(V2_CONFIG), '--offline');
    expect(messages(warn).join(' ')).toContain('No adapters are registered in this build');
  });

  it('skips the connection check for a kind this build cannot check', async () => {
    await run(writeConfig(V2_CONFIG));

    // Azure DevOps is checkable; Jira is not, so exactly one client is made.
    expect(createAdoClient).toHaveBeenCalledTimes(1);
    expect(
      warn.mock.calls.some(
        (c) => typeof c[1] === 'string' && c[1].includes('No connection check available'),
      ),
    ).toBe(true);
  });

  it('rejects a v2 config whose domain names an undefined system', async () => {
    const bad = writeConfig({
      ...V2_CONFIG,
      domains: { workItems: { source: 'Azure DevOps Cloud', target: 'Jera' } },
    });
    await expect(run(bad, '--offline')).rejects.toThrow(/unknown system "Jera"/);
  });
});
