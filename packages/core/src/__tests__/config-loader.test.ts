import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfigFromFile } from '../config-loader.js';

const validConfig = {
  source: {
    organizationUrl: 'https://dev.azure.com/source',
    project: 'SourceProject',
    auth: { type: 'pat', tokenEnvVar: 'ADO_SOURCE_PAT' },
  },
  target: {
    organizationUrl: 'https://dev.azure.com/target',
    project: 'TargetProject',
    auth: { type: 'pat', tokenEnvVar: 'ADO_TARGET_PAT' },
  },
};

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'config-loader-test-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function write(name: string, contents: string): string {
  const filePath = join(dir, name);
  writeFileSync(filePath, contents, 'utf-8');
  return filePath;
}

describe('loadConfigFromFile', () => {
  it('loads and validates a config file', () => {
    const config = loadConfigFromFile(write('ok.json', JSON.stringify(validConfig)));
    expect(config.source.project).toBe('SourceProject');
    expect(config.target.project).toBe('TargetProject');
    expect(config.execution).toEqual({ dryRun: false, logLevel: 'info', concurrency: 1 });
  });

  it('reports a missing file by path', () => {
    const missing = join(dir, 'absent.json');
    expect(() => loadConfigFromFile(missing)).toThrow(/Cannot read config file/);
    expect(() => loadConfigFromFile(missing)).toThrow(missing);
  });

  it('reports malformed JSON by path', () => {
    const filePath = write('broken.json', '{ nope');
    expect(() => loadConfigFromFile(filePath)).toThrow(/is not valid JSON/);
    expect(() => loadConfigFromFile(filePath)).toThrow(filePath);
  });

  it('reports each schema violation on its own line, with the field path', () => {
    const filePath = write(
      'invalid.json',
      JSON.stringify({ source: { organizationUrl: 'not-a-url' } }),
    );

    let message = '';
    try {
      loadConfigFromFile(filePath);
    } catch (error: unknown) {
      message = error instanceof Error ? error.message : String(error);
    }

    expect(message).toContain('Invalid migration config:');
    expect(message).toContain('source.organizationUrl:');
    expect(message).toContain('target:');
    expect(message).toContain(filePath);
    // The raw Zod issue objects must not leak into the message.
    expect(message).not.toContain('invalid_string');
  });

  it('keeps the underlying error as `cause`', () => {
    const filePath = write('invalid.json', JSON.stringify({}));
    try {
      loadConfigFromFile(filePath);
      expect.unreachable('expected a validation error');
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).cause).toBeDefined();
    }
  });
});

describe('loadConfigFromFile with a v2 document', () => {
  it('says the version is unsupported rather than reporting missing v1 keys', () => {
    const filePath = write('v2.json', JSON.stringify({ version: 2, systems: {}, domains: {} }));

    let message = '';
    try {
      loadConfigFromFile(filePath);
    } catch (error: unknown) {
      message = error instanceof Error ? error.message : String(error);
    }

    expect(message).toContain('is version 2, which this command does not support yet');
    // The old failure mode complained about keys the author never wrote.
    expect(message).not.toContain('source: Required');
  });
});
