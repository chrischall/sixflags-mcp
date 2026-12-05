import { describe, expect, it } from 'vitest';
import { annotationProblems, listRegisteredTools } from '@chrischall/mcp-utils/test';
import { registerParkTools } from '../../src/tools/parks.js';
import { registerWaitTimeTools } from '../../src/tools/waittimes.js';
import { registerAttractionTools } from '../../src/tools/attractions.js';
import { registerHealthTools } from '../../src/tools/health.js';
import { makeDirectory } from '../_fixtures.js';

describe('tool annotations', () => {
  it('meet the fleet annotation rules, and every tool is a read-only, idempotent, open-world read', async () => {
    const { directory } = makeDirectory();
    const tools = await listRegisteredTools([
      (s) => registerParkTools(s, directory),
      (s) => registerWaitTimeTools(s, directory),
      (s) => registerAttractionTools(s, directory),
      (s) => registerHealthTools(s, directory),
    ]);
    expect(tools).toHaveLength(7);
    expect(annotationProblems(tools)).toEqual([]);
    for (const tool of tools) {
      expect(tool.annotations, tool.name).toMatchObject({
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: true,
      });
    }
  });
});
