import { noCapabilities } from '@clothed-stability/core';
import type {
  AdapterContext,
  AttachmentContent,
  CanonicalAttachment,
  CanonicalWorkItem,
  DomainCapabilities,
  ExtractOptions,
  PreflightReport,
  SourceAdapter,
} from '@clothed-stability/core';
import type { IAdoClient } from '../types.js';
import type { AdoWorkItem } from '../work-item.js';
import { toCanonicalWorkItem } from './mapping.js';
import { commentCountOf, mapComments, mapRelations } from './relations.js';
import { clientFromContext, projectFromContext } from './context.js';

/**
 * Azure DevOps work-item source adapter.
 *
 * Extraction walks the work item id space in chunks and yields as it goes, rather
 * than running one project-wide WIQL query and materialising everything. At the
 * measured source size -- 64,455 items -- the single-query approach cannot work:
 * ADO caps WIQL result sets, and nothing can be written until the whole query
 * returns.
 */

/** Ids requested per WIQL page. ADO's detail batch endpoint caps at 200. */
const ID_CHUNK_SIZE = 200;

export interface AdoWorkItemSourceOptions {
  /** Overridable for tests; production should leave the default. */
  readonly chunkSize?: number;
  /**
   * Test seam. Production builds the client from the adapter context, which is
   * what keeps the adapter stateless and registerable.
   */
  readonly clientFactory?: (ctx: AdapterContext) => IAdoClient;
}

/**
 * Capabilities describe **this adapter**, not Azure DevOps.
 *
 * Comments, attachments, links and history are all retrievable from ADO, but
 * this adapter does not retrieve them yet, so it must not claim them. Claiming a
 * capability the implementation lacks would make the orchestrator skip the
 * warning that content is being dropped.
 */
function sourceCapabilities(): DomainCapabilities {
  return {
    ...noCapabilities(),
    // Relations arrive with every work item read, so links, attachments and the
    // parent relationship cost no extra requests.
    links: true,
    attachments: true,
    hierarchy: true,
    // One extra request per item that has any, skipped when System.CommentCount
    // is 0.
    comments: true,
    // Unmapped fields are preserved in `extensions` rather than discarded.
    customFields: true,
    dryRunPreflight: true,
    // `revisions` stays unimplemented: no target can recreate a changelog, so
    // extracting history would have no consumer. Declared false, not claimed.
  };
}

export function createAdoWorkItemSource(
  options: AdoWorkItemSourceOptions = {},
): SourceAdapter<CanonicalWorkItem> {
  const chunkSize = options.chunkSize ?? ID_CHUNK_SIZE;
  const clientFor = options.clientFactory ?? clientFromContext;

  return {
    descriptor: { kind: 'azure-devops-cloud', domain: 'workItems', role: 'source' },
    capabilities: sourceCapabilities(),

    async preflight(ctx: AdapterContext): Promise<PreflightReport> {
      if (ctx.connection.token.length === 0) {
        return {
          ok: false,
          problems: [`systems."${ctx.systemName}": no credential was resolved`],
          warnings: [],
        };
      }

      try {
        const project = projectFromContext(ctx);
        const client = clientFor(ctx);
        await client.validateConnection();

        // The organisation answering proves the network and the credential, not that
        // this project exists or that the credential may read its work items. Ask for
        // one id: cheap, read-only, and it fails with the real HTTP status if not.
        const warnings: string[] = [];
        try {
          const firstIds = await client.queryWorkItemIdsAfter(project, 0, 1);
          if (firstIds.length === 0) {
            warnings.push(
              `systems."${ctx.systemName}": project "${project}" returned no work items. ` +
                'Check the project name and that the credential has "Work Items: Read" on it.',
            );
          }
        } catch (error: unknown) {
          return {
            ok: false,
            problems: [
              `systems."${ctx.systemName}": connected, but cannot read work items from ` +
                `project "${project}": ${error instanceof Error ? error.message : String(error)}`,
            ],
            warnings: [],
          };
        }

        return { ok: true, problems: [], warnings, detectedVersion: 'Azure DevOps Cloud' };
      } catch (error: unknown) {
        return {
          ok: false,
          problems: [
            `systems."${ctx.systemName}": connection failed: ` +
              (error instanceof Error ? error.message : String(error)),
          ],
          warnings: [],
        };
      }
    },

    /**
     * Downloads one attachment from Azure DevOps.
     *
     * Uses the context's `fetchFn`, which already carries the source credential,
     * because a target adapter holds only its own and cannot authenticate here.
     */
    async openAttachment(
      ctx: AdapterContext,
      attachment: CanonicalAttachment,
    ): Promise<AttachmentContent> {
      const response = await ctx.fetchFn(attachment.sourceUrl, {
        headers: {
          Authorization: `Basic ${Buffer.from(`:${ctx.connection.token}`).toString('base64')}`,
        },
      });

      if (!response.ok) {
        throw new Error(
          `Failed to download attachment "${attachment.name}" ` +
            `(HTTP ${String(response.status)}) from ${attachment.sourceUrl}`,
        );
      }

      const contentType = response.headers.get('content-type') ?? undefined;
      return {
        name: attachment.name,
        ...(contentType !== undefined ? { contentType } : {}),
        bytes: new Uint8Array(await response.arrayBuffer()),
      };
    },

    extract(ctx: AdapterContext, extractOptions: ExtractOptions): AsyncIterable<CanonicalWorkItem> {
      const client = clientFor(ctx);
      const project = projectFromContext(ctx);
      const toCanonicalOptions = {
        systemName: ctx.systemName,
        baseUrl: ctx.connection.baseUrl,
        project,
      };

      /**
       * Builds one canonical item, fetching comments only when the work item
       * reports having some. At 64,455 items an unconditional fetch would add
       * 64,455 requests to retrieve 120,587 comments, most of them from the
       * minority of items that actually have any.
       */
      async function toCanonical(item: AdoWorkItem): Promise<CanonicalWorkItem> {
        const relations = mapRelations(item.relations, ctx.systemName);

        const commentCount = commentCountOf(item.fields);
        const comments =
          commentCount > 0 ? mapComments(await client.getWorkItemComments(project, item.id)) : [];

        if (relations.unrecognised.length > 0) {
          ctx.logger.warn(
            { sourceId: item.id, relations: relations.unrecognised },
            'Unrecognised ADO relation type; reported but not mapped',
          );
        }

        return toCanonicalWorkItem(item, {
          ...toCanonicalOptions,
          links: relations.links,
          attachments: relations.attachments,
          ...(relations.parent !== undefined ? { parent: relations.parent } : {}),
          comments,
        });
      }

      return (async function* (): AsyncGenerator<CanonicalWorkItem> {
        if (extractOptions.ids !== undefined) {
          // Targeted re-run or resume: fetch exactly these, in batches.
          const numeric = extractOptions.ids
            .map((id) => Number(id))
            .filter((id) => Number.isInteger(id));

          for (let i = 0; i < numeric.length; i += chunkSize) {
            const batch = numeric.slice(i, i + chunkSize);
            const items = await client.getWorkItemsByIds(project, batch);
            for (const item of items) {
              yield await toCanonical(item);
            }
          }
          return;
        }

        // Full enumeration: walk the id space, never holding more than one chunk.
        let afterId = 0;
        for (;;) {
          const ids = await client.queryWorkItemIdsAfter(project, afterId, chunkSize);
          if (ids.length === 0) return;

          const items = await client.getWorkItemsByIds(project, ids);
          for (const item of items) {
            yield await toCanonical(item);
          }

          const highest = ids[ids.length - 1];
          if (highest === undefined || highest <= afterId) return;
          afterId = highest;

          if (ids.length < chunkSize) return;
        }
      })();
    },
  };
}
