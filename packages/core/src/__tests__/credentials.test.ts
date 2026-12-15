import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  describeCredentialSource,
  resolveAllCredentials,
  resolveCredential,
} from '../config/credentials.js';
import type { NormalizedSystem } from '../config/normalized.js';

function system(name: string, auth: NormalizedSystem['auth']): NormalizedSystem {
  return {
    name,
    kind: 'jira',
    baseUrl: 'https://jira.example.army.mil',
    auth,
    settings: { projectKey: 'AIE' },
  };
}

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'credentials-test-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('describeCredentialSource', () => {
  it('names the env var without revealing a value', () => {
    expect(describeCredentialSource({ type: 'bearer', tokenEnvVar: 'JIRA_TOKEN' })).toBe(
      'env:JIRA_TOKEN',
    );
  });

  it('names the file path', () => {
    expect(describeCredentialSource({ type: 'bearer', tokenFile: '/run/secrets/jira' })).toBe(
      'file:/run/secrets/jira',
    );
  });
});

describe('resolveCredential', () => {
  it('reads a token from the environment', () => {
    const outcome = resolveCredential(system('Jira', { type: 'bearer', tokenEnvVar: 'T' }), {
      T: 'secret-value',
    });
    expect(outcome).toEqual({ token: 'secret-value' });
  });

  it('reports a missing env var by system and variable name', () => {
    const outcome = resolveCredential(system('Jira', { type: 'bearer', tokenEnvVar: 'T' }), {});
    expect(outcome).toEqual({
      problem: {
        systemName: 'Jira',
        message: 'systems."Jira".auth.tokenEnvVar "T" is not set in the environment.',
      },
    });
  });

  it('treats an empty env var as missing', () => {
    const outcome = resolveCredential(system('Jira', { type: 'bearer', tokenEnvVar: 'T' }), {
      T: '',
    });
    expect('problem' in outcome).toBe(true);
  });

  it('reads a mounted secret file and trims its trailing newline', () => {
    const file = join(dir, 'token');
    writeFileSync(file, 'file-secret\n', 'utf-8');
    const outcome = resolveCredential(system('Jira', { type: 'bearer', tokenFile: file }));
    expect(outcome).toEqual({ token: 'file-secret' });
  });

  it('reports an unreadable secret file by path', () => {
    const missing = join(dir, 'absent');
    const outcome = resolveCredential(system('Jira', { type: 'bearer', tokenFile: missing }));
    expect(outcome).toEqual({
      problem: {
        systemName: 'Jira',
        message: `systems."Jira".auth.tokenFile "${missing}" cannot be read.`,
      },
    });
  });

  it('reports an empty secret file', () => {
    const file = join(dir, 'empty');
    writeFileSync(file, '   \n', 'utf-8');
    const outcome = resolveCredential(system('Jira', { type: 'bearer', tokenFile: file }));
    expect('problem' in outcome).toBe(true);
  });
});

describe('resolveAllCredentials', () => {
  it('collects every problem rather than stopping at the first', () => {
    const result = resolveAllCredentials(
      [
        system('A', { type: 'bearer', tokenEnvVar: 'MISSING_A' }),
        system('B', { type: 'bearer', tokenEnvVar: 'PRESENT' }),
        system('C', { type: 'bearer', tokenEnvVar: 'MISSING_C' }),
      ],
      { PRESENT: 'ok' },
    );
    expect(result.problems.map((p) => p.systemName)).toEqual(['A', 'C']);
    expect(result.resolved.get('B')).toBe('ok');
  });
});
