import { mintMeta } from '@chrischall/mcp-utils/mint';

/**
 * Context-group hints, published on each tool as `_meta.mint` (the mcp-host
 * context-groups contract, held in `@chrischall/mcp-utils/mint`).
 *
 * Every tool here is in the `travel` group. There is no `subject`: the
 * subjects a host fans out over are the person's own (children, properties,
 * accounts), and the chain's parks are a public directory, not that — the
 * person's park is the configured home park, which every tool defaults to.
 */
export const travelMeta = mintMeta('travel');
