import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Repository hygiene guard.
 *
 * A NUL byte reached a committed `.ts` file once: it was emitted into a template
 * literal used as a map key, where it was syntactically valid and semantically
 * harmless. `tsc`, ESLint and Prettier all accepted it, and the only visible
 * symptom was git classifying the source file as binary -- so its diffs became
 * unreviewable. Nothing in the existing toolchain catches this, hence this test.
 *
 * Scope is every tracked text file, resolved through `git ls-files` so the test
 * follows the repository rather than a hardcoded list.
 */

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

const TEXT_EXTENSIONS = ['.ts', '.mts', '.cts', '.js', '.mjs', '.json', '.md', '.yml', '.yaml'];

function trackedTextFiles(): string[] {
  const out = execFileSync('git', ['ls-files', '-z'], {
    cwd: repoRoot,
    encoding: 'utf-8',
    maxBuffer: 16 * 1024 * 1024,
  });
  return out
    .split('\0')
    .filter((f) => f.length > 0)
    .filter((f) => TEXT_EXTENSIONS.some((ext) => f.endsWith(ext)));
}

describe('source encoding', () => {
  const files = trackedTextFiles();

  it('finds tracked text files to check', () => {
    // Guards the guard: a broken glob would make every assertion below vacuous.
    expect(files.length).toBeGreaterThan(20);
  });

  it('has no NUL bytes in any tracked text file', () => {
    const offenders: string[] = [];
    for (const file of files) {
      const buf = readFileSync(join(repoRoot, file));
      const index = buf.indexOf(0);
      if (index !== -1) {
        offenders.push(`${file} (first NUL at byte ${String(index)})`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('decodes every tracked text file as UTF-8', () => {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const offenders: string[] = [];
    for (const file of files) {
      try {
        decoder.decode(readFileSync(join(repoRoot, file)));
      } catch {
        offenders.push(file);
      }
    }
    expect(offenders).toEqual([]);
  });
});
