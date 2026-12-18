import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createTestHarness,
  expectCanonicalReadContract,
  expectMintHintContract,
  listRegisteredTools,
  mintHintReport,
  type ListedTool,
} from '@chrischall/mcp-utils/test';
import { registerParkTools, scheduleBriefLine } from '../../src/tools/parks.js';
import { registerWaitTimeTools } from '../../src/tools/waittimes.js';
import { registerAttractionTools } from '../../src/tools/attractions.js';
import { registerHealthTools } from '../../src/tools/health.js';
import { makeDirectory } from '../_fixtures.js';

/**
 * Context-group hints (`_meta.mint`, the mcp-host context-groups contract),
 * read off `tools/list` — what a host sees. The contract rules (keys,
 * vocabulary, alias limits, canonical only on a read-only whats-* tool, at
 * most one canonical per intent, healthcheck unhinted) are the /test kit's;
 * this file keeps only the decisions: which intent each tool answers.
 */
const OPTS = { prefix: 'sixflags', domain: 'travel' } as const;

/** The tools answering each intent — this table is the assertion. */
const EXPECTED_BY_INTENT: Record<string, string[]> = {
  lookup: ['sixflags_list_parks', 'sixflags_get_wait_times', 'sixflags_suggest_next', 'sixflags_list_attractions'],
  'whats-on': ['sixflags_get_park_schedule', 'sixflags_get_shows'],
};

async function served(): Promise<ListedTool[]> {
  const { directory } = makeDirectory();
  return listRegisteredTools([
    (s) => registerParkTools(s, directory),
    (s) => registerWaitTimeTools(s, directory),
    (s) => registerAttractionTools(s, directory),
    (s) => registerHealthTools(s, directory),
  ]);
}

const mintOf = (t: ListedTool | undefined) => t?._meta?.mint as Record<string, unknown> | undefined;

afterEach(() => vi.useRealTimers());

describe('_meta.mint on tools/list', () => {
  it('meets the host contract: every tool but the healthcheck hinted, domain travel', async () => {
    const tools = await served();
    expectMintHintContract(tools, OPTS);
    expect(mintOf(tools.find((t) => t.name === 'sixflags_healthcheck'))).toBeUndefined();
  });

  it('each tool declares the intent the table names', async () => {
    const { byIntent } = mintHintReport(await served(), OPTS);
    const sorted = (r: Record<string, string[]>) =>
      Object.fromEntries(Object.entries(r).map(([k, v]) => [k, [...v].sort()]));
    expect(sorted(byIntent)).toEqual(sorted(EXPECTED_BY_INTENT));
  });

  it('the one canonical read is the park schedule, for what’s-on', async () => {
    const tools = await served();
    expect(mintHintReport(tools, OPTS).canonical).toEqual(['sixflags_get_park_schedule']);
    expect(mintOf(tools.find((t) => t.name === 'sixflags_get_park_schedule'))?.intent).toBe('whats-on');
  });

  it('every canonical read has a recorded decision: the schedule is ranged', async () => {
    const tools = await served();
    expectCanonicalReadContract(tools, { sixflags_get_park_schedule: 'ranged' });
    expect(mintOf(tools.find((t) => t.name === 'sixflags_get_park_schedule'))?.when).toEqual({ start: 'start', end: 'end' });
  });

  it('the canonical schedule takes no subject (the chain’s parks are not the person’s subjects)', async () => {
    const t = (await served()).find((x) => x.name === 'sixflags_get_park_schedule')!;
    expect(mintOf(t)).not.toHaveProperty('subject');
    const props = t.inputSchema?.properties as Record<string, { enum?: string[] }>;
    expect(props).toHaveProperty('view');
    expect(props.view!.enum).toEqual(['full', 'brief']);
  });
});

describe('sixflags_get_park_schedule view: brief', () => {
  const BRIEF = /^.+ — (\d{4}-\d{2}-\d{2}|no date) — .+$/;

  it('answers one line per schedule entry, shaped title — date — status, each ≤ 120 chars', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-18T14:00:00Z'));
    const { directory } = makeDirectory();
    const h = await createTestHarness((s) => registerParkTools(s, directory));
    const res = await h.callTool('sixflags_get_park_schedule', { view: 'brief' });
    await h.close();
    const text = (res.content as { type: string; text: string }[])[0].text;
    // Park names and entry descriptions are the operator's text, so the lines
    // ride in the fleet's untrusted-data envelope, minified, note first.
    expect(text).not.toContain('\n');
    expect(text.startsWith('{"untrusted_content":true,"note":')).toBe(true);
    const env = JSON.parse(text) as { untrusted_content: boolean; note: string; data: string[] };
    expect(env.note).toMatch(/themeparks\.wiki/);
    const lines = env.data;
    expect(lines).toEqual([
      'Carowinds — 2026-07-18 — open 10:00–22:00',
      'Carowinds: Early Entry for members — 2026-07-18 — info',
      'Carowinds — 2026-07-19 — open 10:00–21:00',
      'Carowinds — 2026-07-25 — open 10:00–20:00',
    ]);
    for (const l of lines) {
      expect(l).toMatch(BRIEF);
      expect(l.length).toBeLessThanOrEqual(120);
    }
  });

  it('answers the single note line `-- none` when nothing is scheduled in the window', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-01-10T14:00:00Z'));
    const { directory } = makeDirectory();
    const h = await createTestHarness((s) => registerParkTools(s, directory));
    const res = await h.callTool('sixflags_get_park_schedule', { view: 'brief' });
    await h.close();
    expect(res.isError).toBeFalsy();
    const env = JSON.parse((res.content as { text: string }[])[0].text) as { untrusted_content: boolean; data: string[] };
    expect(env.untrusted_content).toBe(true);
    expect(env.data).toEqual(['-- none']);
  });

  it('shortens a long title to keep the line ≤ 120 chars, and falls back for missing fields', () => {
    const long = scheduleBriefLine('Carowinds', { date: '2026-07-18', type: 'TICKETED_EVENT', description: 'x'.repeat(200) });
    expect(long.length).toBeLessThanOrEqual(120);
    expect(long).toMatch(BRIEF);
    expect(long.endsWith(' — 2026-07-18 — ticketed event')).toBe(true);
    expect(scheduleBriefLine('Carowinds', { date: '', type: 'OPERATING' })).toBe('Carowinds — no date — open');
    expect(scheduleBriefLine('Carowinds', { date: '2026-07-18', openingTime: '10am' })).toBe(
      'Carowinds — 2026-07-18 — unknown',
    );
    expect(
      scheduleBriefLine('Carowinds', { date: '2026-07-18', type: 'OPERATING', openingTime: '2026-07-18T10:00:00-04:00' }),
    ).toBe('Carowinds — 2026-07-18 — open');
  });

  it('escapes a title that starts with "-- " or "\\" with one leading backslash, so it never reads as a note', () => {
    expect(scheduleBriefLine('-- none', { date: '2026-07-18', type: 'INFO' })).toBe('\\-- none — 2026-07-18 — info');
    expect(scheduleBriefLine('\\x', { date: '2026-07-18', type: 'INFO' })).toBe('\\\\x — 2026-07-18 — info');
    expect(scheduleBriefLine('Carowinds -- x', { date: '2026-07-18', type: 'INFO' })).toBe(
      'Carowinds -- x — 2026-07-18 — info',
    );
    // A bare `--` title would read `-- — 2026-07-18 — …`, a note line.
    expect(scheduleBriefLine('--', { date: '2026-07-18', type: 'INFO' })).toBe('\\-- — 2026-07-18 — info');
  });

  it('flattens the operator’s text onto one line (newlines and whitespace runs collapse)', () => {
    expect(
      scheduleBriefLine('Carowinds', { date: '2026-07-18', type: 'INFO', description: 'Early\nEntry   for\tmembers' }),
    ).toBe('Carowinds: Early Entry for members — 2026-07-18 — info');
  });

  it('cuts the line as a WHOLE, title first: an overlong status is cut too once the title is at its floor', () => {
    const l = scheduleBriefLine('Carowinds', { date: '2026-07-18', type: 'Y'.repeat(300), description: 'x'.repeat(200) });
    expect(l.length).toBeLessThanOrEqual(120);
    expect(l).toMatch(BRIEF);
    expect(l.startsWith('Carowinds: x')).toBe(true);
    expect(l.endsWith('…')).toBe(true);
    // A short title keeps all of itself and the status gives way.
    const s = scheduleBriefLine('Carowinds', { date: '2026-07-18', type: 'Y'.repeat(300) });
    expect(s.length).toBeLessThanOrEqual(120);
    expect(s.startsWith('Carowinds — 2026-07-18 — y')).toBe(true);
    // An overlong date is upstream text too: the whole line still fits.
    const d = scheduleBriefLine('Carowinds', { date: '9'.repeat(200), type: 'INFO' });
    expect(d.length).toBeLessThanOrEqual(120);
  });
});
