import { describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import { JiraClient } from '../client.js';

/**
 * Hand-written fixtures rather than recorded ones: recordings from an Army-hosted
 * instance could not be committed, and a trimmed fixture documents exactly which
 * fields the client reads.
 */

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
  } as unknown as Response;
}

function emptyResponse(status = 204): Response {
  return {
    ok: true,
    status,
    json: () => Promise.reject(new Error('no body')),
    text: () => Promise.resolve(''),
  } as unknown as Response;
}

function client(fetchFn: Mock, overrides: { basic?: boolean } = {}): JiraClient {
  return new JiraClient({
    baseUrl: 'https://jira.example.army.mil',
    auth:
      overrides.basic === true
        ? { type: 'basic', username: 'svc-migrate', token: 'tok' }
        : { type: 'bearer', token: 'tok' },
    fetchFn: fetchFn as unknown as typeof fetch,
  });
}

function lastCall(fetchFn: Mock): { url: string; init: RequestInit } {
  const [url, init] = fetchFn.mock.calls[fetchFn.mock.calls.length - 1] as [string, RequestInit];
  return { url, init };
}

describe('authentication', () => {
  // Data Center personal access tokens are bearer tokens, not basic credentials.
  it('sends a Data Center PAT as a bearer token', async () => {
    const fetchFn = vi.fn().mockResolvedValue(jsonResponse({ version: '9.12.4' }));
    await client(fetchFn).serverInfo();

    const headers = lastCall(fetchFn).init.headers as Record<string, string>;
    expect(headers['Authorization']).toBe('Bearer tok');
  });

  it('sends basic credentials when configured, for a Cloud-style connection', async () => {
    const fetchFn = vi.fn().mockResolvedValue(jsonResponse({ version: '9.12.4' }));
    await client(fetchFn, { basic: true }).serverInfo();

    const headers = lastCall(fetchFn).init.headers as Record<string, string>;
    expect(headers['Authorization']).toBe(
      `Basic ${Buffer.from('svc-migrate:tok').toString('base64')}`,
    );
  });
});

describe('serverInfo', () => {
  it('reads the version and deployment type', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValue(
        jsonResponse({ version: '9.12.4', deploymentType: 'Server', versionNumbers: [9, 12, 4] }),
      );
    const info = await client(fetchFn).serverInfo();

    expect(info).toEqual({
      version: '9.12.4',
      deploymentType: 'Server',
      versionNumbers: [9, 12, 4],
    });
    expect(lastCall(fetchFn).url).toBe('https://jira.example.army.mil/rest/api/2/serverInfo');
  });

  it('does not invent a version when the field is absent', async () => {
    const fetchFn = vi.fn().mockResolvedValue(jsonResponse({}));
    const info = await client(fetchFn).serverInfo();
    expect(info.version).toBe('unknown');
    expect(info.deploymentType).toBe('unknown');
  });
});

describe('getProject', () => {
  it('reads the key and issue types', async () => {
    const fetchFn = vi.fn().mockResolvedValue(
      jsonResponse({
        id: '10000',
        key: 'AIE',
        name: 'AIE',
        issueTypes: [
          { id: '1', name: 'Story', subtask: false },
          { id: '5', name: 'Sub-task', subtask: true },
        ],
      }),
    );

    const project = await client(fetchFn).getProject('AIE');
    expect(project.key).toBe('AIE');
    expect(project.issueTypes.map((t) => t.name)).toEqual(['Story', 'Sub-task']);
    expect(project.issueTypes[1]?.subtask).toBe(true);
  });

  it('skips malformed issue type entries rather than failing the whole read', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValue(
        jsonResponse({ key: 'AIE', issueTypes: [{ id: '1', name: 'Story' }, { nope: true }] }),
      );
    const project = await client(fetchFn).getProject('AIE');
    expect(project.issueTypes).toHaveLength(1);
  });

  it('encodes the project key', async () => {
    const fetchFn = vi.fn().mockResolvedValue(jsonResponse({ key: 'A B' }));
    await client(fetchFn).getProject('A B');
    expect(lastCall(fetchFn).url).toContain('/project/A%20B');
  });
});

describe('createIssue', () => {
  it('posts the fields and returns the key', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValue(jsonResponse({ id: '10001', key: 'AIE-1', self: 'https://j/AIE-1' }));

    const created = await client(fetchFn).createIssue({ summary: 'Hello' });

    expect(created).toEqual({ id: '10001', key: 'AIE-1', self: 'https://j/AIE-1' });
    const { url, init } = lastCall(fetchFn);
    expect(url).toBe('https://jira.example.army.mil/rest/api/2/issue');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ fields: { summary: 'Hello' } });
  });

  it('fails loudly when Jira returns no key', async () => {
    const fetchFn = vi.fn().mockResolvedValue(jsonResponse({ id: '10001' }));
    await expect(client(fetchFn).createIssue({})).rejects.toThrow(
      'Jira created an issue but returned no key',
    );
  });
});

describe('updateIssue and transitions', () => {
  it('PUTs an update and tolerates the empty 204 body', async () => {
    const fetchFn = vi.fn().mockResolvedValue(emptyResponse());
    await client(fetchFn).updateIssue('AIE-1', { summary: 'Changed' });

    const { url, init } = lastCall(fetchFn);
    expect(url).toContain('/issue/AIE-1');
    expect(init.method).toBe('PUT');
  });

  it('reads the transitions available from the current status', async () => {
    const fetchFn = vi.fn().mockResolvedValue(
      jsonResponse({
        transitions: [
          { id: '11', name: 'To Do', to: { id: '1', name: 'To Do' } },
          { id: '21', name: 'Start', to: { id: '3', name: 'In Progress' } },
        ],
      }),
    );

    const transitions = await client(fetchFn).getTransitions('AIE-1');
    expect(transitions.map((t) => t.to.name)).toEqual(['To Do', 'In Progress']);
  });

  it('skips a transition with no destination name', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValue(jsonResponse({ transitions: [{ id: '11' }, { id: '21', to: {} }] }));
    expect(await client(fetchFn).getTransitions('AIE-1')).toEqual([]);
  });

  it('posts a transition with its resolution fields', async () => {
    const fetchFn = vi.fn().mockResolvedValue(emptyResponse());
    await client(fetchFn).transitionIssue('AIE-1', '31', { resolution: { name: 'Done' } });

    const { url, init } = lastCall(fetchFn);
    expect(url).toContain('/issue/AIE-1/transitions');
    expect(JSON.parse(init.body as string)).toEqual({
      transition: { id: '31' },
      fields: { resolution: { name: 'Done' } },
    });
  });

  it('omits the fields block when there is nothing to set', async () => {
    const fetchFn = vi.fn().mockResolvedValue(emptyResponse());
    await client(fetchFn).transitionIssue('AIE-1', '21');
    expect(JSON.parse(lastCall(fetchFn).init.body as string)).toEqual({ transition: { id: '21' } });
  });
});

describe('getCreateMeta', () => {
  // Data Center makes Epic Name required at create time, and the failure message
  // does not make the cause obvious.
  it('flattens the required fields for an issue type', async () => {
    const fetchFn = vi.fn().mockResolvedValue(
      jsonResponse({
        projects: [
          {
            issuetypes: [
              {
                name: 'Epic',
                fields: {
                  summary: { name: 'Summary', required: true },
                  customfield_10011: { name: 'Epic Name', required: true },
                  labels: { name: 'Labels', required: false },
                },
              },
            ],
          },
        ],
      }),
    );

    const meta = await client(fetchFn).getCreateMeta('AIE', 'Epic');
    const required = meta.fields.filter((f) => f.required).map((f) => f.name);
    expect(required).toEqual(expect.arrayContaining(['Summary', 'Epic Name']));
    expect(meta.fields.find((f) => f.name === 'Labels')?.required).toBe(false);
  });

  it('returns an empty field list when Jira returns no projects', async () => {
    const fetchFn = vi.fn().mockResolvedValue(jsonResponse({}));
    expect((await client(fetchFn).getCreateMeta('AIE', 'Story')).fields).toEqual([]);
  });
});

describe('error handling', () => {
  it('includes the status and a truncated body', async () => {
    const fetchFn = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: () => Promise.reject(new Error('no')),
      text: () => Promise.resolve('{"errorMessages":["Field \'customfield_10011\' is required"]}'),
    } as unknown as Response);

    await expect(client(fetchFn).createIssue({})).rejects.toThrow(
      /Jira request failed with status 400 .*customfield_10011/,
    );
  });

  it('caps the error body so an auth failure cannot dump a huge response', async () => {
    const fetchFn = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: () => Promise.reject(new Error('no')),
      text: () => Promise.resolve('x'.repeat(10_000)),
    } as unknown as Response);

    let message = '';
    try {
      await client(fetchFn).createIssue({});
    } catch (error: unknown) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message.length).toBeLessThan(2500);
  });

  it('wraps a network failure with the method and URL', async () => {
    const fetchFn = vi.fn().mockRejectedValue(new TypeError('fetch failed'));
    await expect(client(fetchFn).serverInfo()).rejects.toThrow(
      /Network error during GET https:\/\/jira\.example\.army\.mil\/rest\/api\/2\/serverInfo/,
    );
  });

  it('reports invalid JSON rather than throwing a parse error', async () => {
    const fetchFn = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.reject(new Error('bad json')),
      text: () => Promise.resolve('<html>'),
    } as unknown as Response);

    await expect(client(fetchFn).serverInfo()).rejects.toThrow(/Invalid JSON in Jira response/);
  });
});
