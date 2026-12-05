import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkManifestRoster, defineServerBootSuite, listBundleTools } from '@chrischall/mcp-utils/test';

const root = join(import.meta.dirname, '..');

// Spawns the real dist/index.js and the no-node_modules dist/bundle.js and
// drives the initialize + tools/list handshake: catches an eager-import crash
// in the .mcpb bundle and a wrong `bin` path, which the unit tests cannot see.
// The upstream is keyless, so there are no credentials to blank.
defineServerBootSuite({
  root,
  minTools: 7,
  mustInclude: ['sixflags_get_wait_times', 'sixflags_healthcheck'],
});

describe('manifest roster', () => {
  it('manifest.json declares exactly the tools the server registers', async () => {
    // Claude Desktop shows the manifest's tool list, not tools/list — a tool
    // missing here is invisible in the extension listing.
    const registered = await listBundleTools({ root });
    expect(checkManifestRoster({ root, registered })).toEqual([]);
  }, 60_000);
});
