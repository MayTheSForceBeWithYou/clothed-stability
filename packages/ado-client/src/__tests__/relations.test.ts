import { describe, expect, it } from 'vitest';
import type { AdoComment, AdoRelation } from '../work-item.js';
import {
  commentCountOf,
  mapComments,
  mapRelations,
  relatedWorkItemId,
} from '../adapters/relations.js';

/**
 * Relation and comment mapping.
 *
 * Relation types are drawn from the measured source project, where ArtifactLink
 * is by far the most common (1,862 across 200 sampled items) and almost none of
 * them have a target-side equivalent.
 */

const SYSTEM = 'Azure DevOps Cloud';
const WI = (id: number): string => `https://dev.azure.com/org/_apis/wit/workItems/${String(id)}`;

function relation(rel: string, url: string, attributes?: Record<string, unknown>): AdoRelation {
  return { rel, url, ...(attributes !== undefined ? { attributes } : {}) };
}

describe('relatedWorkItemId', () => {
  it('extracts the id from a work item relation URL', () => {
    expect(relatedWorkItemId(WI(4821))).toBe('4821');
  });

  it('returns undefined for a relation that targets no work item', () => {
    expect(relatedWorkItemId('vstfs:///Git/Commit/abc%2Fdef%2F0123')).toBeUndefined();
    expect(relatedWorkItemId('https://example.mil/docs')).toBeUndefined();
  });
});

describe('hierarchy', () => {
  // Direction matters: the two suffixes are different canonical kinds.
  it('maps Hierarchy-Reverse to a parent and Hierarchy-Forward to a child', () => {
    const mapped = mapRelations(
      [
        relation('System.LinkTypes.Hierarchy-Reverse', WI(10)),
        relation('System.LinkTypes.Hierarchy-Forward', WI(20)),
      ],
      SYSTEM,
    );

    expect(mapped.links.map((l) => l.kind)).toEqual(['parent', 'child']);
    expect(mapped.parent?.id).toBe('10');
  });

  it('sets no parent when there is no reverse hierarchy link', () => {
    const mapped = mapRelations([relation('System.LinkTypes.Related', WI(5))], SYSTEM);
    expect(mapped.parent).toBeUndefined();
  });

  it('records the parent ref in the source system id space', () => {
    const mapped = mapRelations([relation('System.LinkTypes.Hierarchy-Reverse', WI(7))], SYSTEM);
    expect(mapped.parent).toEqual({
      system: SYSTEM,
      domain: 'workItems',
      id: '7',
      url: WI(7),
    });
  });
});

describe('work item links', () => {
  it('maps the relation types seen in the source project', () => {
    const mapped = mapRelations(
      [
        relation('System.LinkTypes.Related', WI(1)),
        relation('System.LinkTypes.Duplicate-Forward', WI(2)),
        relation('System.LinkTypes.Dependency-Forward', WI(3)),
        relation('System.LinkTypes.Dependency-Reverse', WI(4)),
        relation('Microsoft.VSTS.Common.TestedBy-Forward', WI(5)),
        relation('Microsoft.VSTS.Common.TestedBy-Reverse', WI(6)),
      ],
      SYSTEM,
    );

    expect(mapped.links.map((l) => l.kind)).toEqual([
      'related',
      'duplicate',
      'successor',
      'predecessor',
      'tested-by',
      'tests',
    ]);
  });

  it('carries a relation comment through', () => {
    const mapped = mapRelations(
      [relation('System.LinkTypes.Related', WI(1), { comment: 'see also' })],
      SYSTEM,
    );
    expect(mapped.links[0]?.comment).toBe('see also');
  });

  // An unmapped type must be surfaced, not dropped silently.
  it('reports an unrecognised relation type rather than discarding it', () => {
    const mapped = mapRelations([relation('Some.Future.LinkType', WI(1))], SYSTEM);
    expect(mapped.links).toEqual([]);
    expect(mapped.unrecognised).toEqual(['Some.Future.LinkType']);
  });

  it('de-duplicates the unrecognised list', () => {
    const mapped = mapRelations(
      [relation('Future.Type', WI(1)), relation('Future.Type', WI(2))],
      SYSTEM,
    );
    expect(mapped.unrecognised).toEqual(['Future.Type']);
  });
});

describe('artifact links', () => {
  // The dominant relation in the measured project, and mostly unrepresentable
  // in any target -- mapped so the report can name what was dropped.
  it('classifies by the human attribute name', () => {
    const mapped = mapRelations(
      [
        relation('ArtifactLink', 'vstfs:///Git/Commit/x', { name: 'Fixed in Commit' }),
        relation('ArtifactLink', 'vstfs:///Git/PullRequestId/y', { name: 'Pull Request' }),
        relation('ArtifactLink', 'vstfs:///Build/Build/1', { name: 'Found in build' }),
        relation('ArtifactLink', 'vstfs:///Git/Ref/z', { name: 'Branch' }),
      ],
      SYSTEM,
    );
    expect(mapped.links.map((l) => l.kind)).toEqual(['commit', 'pull-request', 'build', 'branch']);
  });

  it('falls back to the vstfs URI type when the name is unhelpful', () => {
    const mapped = mapRelations(
      [
        relation('ArtifactLink', 'vstfs:///Git/Commit/abc', { name: 'Something Else' }),
        relation('ArtifactLink', 'vstfs:///Git/PullRequestId/42'),
      ],
      SYSTEM,
    );
    expect(mapped.links.map((l) => l.kind)).toEqual(['commit', 'pull-request']);
  });

  it('classifies an unknown artifact as external rather than dropping it', () => {
    const mapped = mapRelations([relation('ArtifactLink', 'vstfs:///Some/Novel/Thing')], SYSTEM);
    expect(mapped.links[0]?.kind).toBe('external');
    expect(mapped.unrecognised).toEqual([]);
  });

  it('keeps the URL as identity when there is no work item to point at', () => {
    const url = 'vstfs:///Git/Commit/abc';
    const mapped = mapRelations([relation('ArtifactLink', url, { name: 'Commit' })], SYSTEM);
    expect(mapped.links[0]?.target.id).toBe(url);
    expect(mapped.links[0]?.target.url).toBe(url);
  });

  it('maps a hyperlink to external', () => {
    const mapped = mapRelations([relation('Hyperlink', 'https://example.mil/doc')], SYSTEM);
    expect(mapped.links[0]?.kind).toBe('external');
  });
});

describe('attachments', () => {
  it('maps AttachedFile to an attachment with its name and size', () => {
    const mapped = mapRelations(
      [
        relation('AttachedFile', 'https://dev.azure.com/org/_apis/wit/attachments/guid', {
          name: 'screenshot.png',
          resourceSize: 20_480,
        }),
      ],
      SYSTEM,
    );

    expect(mapped.attachments).toEqual([
      {
        name: 'screenshot.png',
        sourceUrl: 'https://dev.azure.com/org/_apis/wit/attachments/guid',
        sizeBytes: 20_480,
      },
    ]);
    // An attachment is not a link; it must not appear in both.
    expect(mapped.links).toEqual([]);
  });

  it('falls back to a placeholder name rather than failing', () => {
    const mapped = mapRelations([relation('AttachedFile', 'https://x/att')], SYSTEM);
    expect(mapped.attachments[0]?.name).toBe('attachment');
    expect(mapped.attachments[0]?.sizeBytes).toBeUndefined();
  });

  // Content is streamed at load time; ~9,000 files must never be buffered.
  it('records only the URL, never content', () => {
    const mapped = mapRelations(
      [relation('AttachedFile', 'https://x/att', { name: 'a.bin', resourceSize: 1 })],
      SYSTEM,
    );
    expect(Object.keys(mapped.attachments[0] ?? {}).sort()).toEqual([
      'name',
      'sizeBytes',
      'sourceUrl',
    ]);
  });
});

describe('empty input', () => {
  it('handles a work item with no relations at all', () => {
    expect(mapRelations(undefined, SYSTEM)).toEqual({
      links: [],
      attachments: [],
      unrecognised: [],
    });
  });
});

describe('commentCountOf', () => {
  // The field that lets extraction skip a request for most items.
  it('reads System.CommentCount', () => {
    expect(commentCountOf({ 'System.CommentCount': 3 })).toBe(3);
  });

  it('treats an absent or non-numeric count as zero', () => {
    expect(commentCountOf({})).toBe(0);
    expect(commentCountOf({ 'System.CommentCount': 'three' })).toBe(0);
  });
});

describe('mapComments', () => {
  const comment: AdoComment = {
    id: 9001,
    text: '<p>Looks good</p>',
    createdBy: { displayName: 'Alice Example', uniqueName: 'alice@example.mil' },
    createdDate: '2026-02-03T04:05:06Z',
  };

  it('maps author, timestamp and HTML body', () => {
    const [mapped] = mapComments([comment]);
    expect(mapped?.sourceId).toBe('9001');
    expect(mapped?.author.uniqueName).toBe('alice@example.mil');
    expect(mapped?.createdAt.toISOString()).toBe('2026-02-03T04:05:06.000Z');
    // ADO renders comment bodies as HTML, like other large-text fields.
    expect(mapped?.body).toEqual({ format: 'html', value: '<p>Looks good</p>' });
  });

  it('records a modified timestamp only when present', () => {
    expect(mapComments([comment])[0]?.modifiedAt).toBeUndefined();
    expect(
      mapComments([{ ...comment, modifiedDate: '2026-02-04T00:00:00Z' }])[0]?.modifiedAt,
    ).toBeDefined();
  });

  it('does not invent an author when ADO gives none', () => {
    const [mapped] = mapComments([{ id: 1, text: 'x' }]);
    expect(mapped?.author.displayName).toBe('unknown');
    expect(mapped?.author.uniqueName).toBeUndefined();
  });

  it('survives an unparseable timestamp instead of producing an Invalid Date', () => {
    const [mapped] = mapComments([{ id: 1, text: 'x', createdDate: 'never' }]);
    expect(Number.isNaN(mapped?.createdAt.getTime())).toBe(false);
  });
});
