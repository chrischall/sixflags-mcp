import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkPackaging, checkReleaseFiles } from '@chrischall/mcp-utils/test';

const root = join(import.meta.dirname, '..');

describe('packaging', () => {
  // manifest.json against the current mcpb schema and node floor, server.json
  // against the registry schema, and the Claude Code plugin's `mcpServers`
  // (an `mcp` key is silently ignored) pointing at a file that exists.
  it('manifest, server.json and plugin files are well-formed', () => {
    expect(checkPackaging({ root })).toEqual([]);
  });

  // Every version-carrying file is registered in release-please's
  // extra-files, so a release bumps them all.
  it('release-please bumps every version-carrying file', () => {
    expect(checkReleaseFiles({ root })).toEqual([]);
  });
});
