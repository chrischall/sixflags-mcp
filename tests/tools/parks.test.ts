import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestHarness, parseToolResult } from '@chrischall/mcp-utils/test';
import { registerParkTools } from '../../src/tools/parks.js';
import { makeDirectory, scheduleFixture } from '../_fixtures.js';
import type { ParkDirectoryOptions } from '../../src/parks.js';

async function harnessFor(overrides = {}, opts: ParkDirectoryOptions = {}) {
  const { directory } = makeDirectory(overrides, opts);
  const h = await createTestHarness((s) => registerParkTools(s, directory));
  return h;
}

afterEach(() => vi.useRealTimers());

describe('sixflags_list_parks', () => {
  it('lists all parks and flags the home park', async () => {
    const h = await harnessFor();
    const data = parseToolResult<{ homePark: { name: string }; count: number; parks: { name: string; isHomePark: boolean }[] }>(
      await h.callTool('sixflags_list_parks', {}),
    );
    expect(data.homePark.name).toBe('Carowinds');
    expect(data.count).toBe(5);
    expect(data.parks.find((p) => p.isHomePark)?.name).toBe('Carowinds');
    await h.close();
  });

  it('reports the per-directory home park in configuredAs', async () => {
    const h = await harnessFor({}, { homePark: 'Cedar Point' });
    const data = parseToolResult<{ homePark: { name: string; parkId: string; configuredAs: string } }>(
      await h.callTool('sixflags_list_parks', {}),
    );
    expect(data.homePark.configuredAs).toBe('Cedar Point');
    expect(data.homePark.parkId).toBe('p-cp');
    await h.close();
  });

  it('still lists the parks when the configured home park is ambiguous or unknown', async () => {
    // resolve() throws for these, and its hint points at sixflags_list_parks —
    // so list_parks must not throw the same error back.
    // 'Cedar' is ambiguous (Cedar Point / Cedar Point Shores); 'Great Escape'
    // was divested and filtered out of the directory.
    for (const ref of ['Cedar', 'Great Escape']) {
      const h = await harnessFor({}, { homePark: ref });
      const res = await h.callTool('sixflags_list_parks', {});
      expect(res.isError, ref).toBeFalsy();
      const data = parseToolResult<{
        homePark: { configuredAs: string; error?: string; name?: string };
        count: number;
        parks: { isHomePark: boolean }[];
      }>(res);
      expect(data.count).toBe(5);
      expect(data.homePark.configuredAs).toBe(ref);
      expect(data.homePark.error).toMatch(ref === 'Cedar' ? /matches multiple/ : /No Six Flags park matches/);
      expect(data.homePark.name).toBeUndefined();
      expect(data.parks.every((p) => !p.isHomePark)).toBe(true);
      await h.close();
    }
  });

  it('still propagates an unexpected (non-tool) failure from resolving the home park', async () => {
    const { directory } = makeDirectory();
    vi.spyOn(directory, 'resolve').mockRejectedValue(new Error('upstream down'));
    const h = await createTestHarness((s) => registerParkTools(s, directory));
    const res = await h.callTool('sixflags_list_parks', {});
    expect(res.isError).toBe(true);
    await h.close();
  });

  it('filters by a search substring', async () => {
    const h = await harnessFor();
    const data = parseToolResult<{ count: number; parks: { name: string }[] }>(
      await h.callTool('sixflags_list_parks', { search: 'cedar' }),
    );
    expect(data.parks.map((p) => p.name)).toEqual(['Cedar Point', 'Cedar Point Shores']);
    await h.close();
  });
});

describe('sixflags_get_park_schedule', () => {
  it('returns today plus upcoming operating days within the horizon', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-18T14:00:00Z'));
    const h = await harnessFor();
    const data = parseToolResult<{ today: { date: string; opening?: string }; schedule: { date: string }[] }>(
      await h.callTool('sixflags_get_park_schedule', {}),
    );
    expect(data.today.date).toBe('2026-07-18');
    expect(data.today.opening).toBe('2026-07-18T10:00:00-04:00');
    // Default 10-day horizon: 07-18, 07-19, 07-25 (OPERATING) + the 07-18 INFO
    // entry; the past 07-01 is excluded.
    expect(data.schedule.map((s) => s.date)).toEqual(['2026-07-18', '2026-07-18', '2026-07-19', '2026-07-25']);
    await h.close();
  });

  it('narrows the horizon with the days argument', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-18T14:00:00Z'));
    const h = await harnessFor();
    const data = parseToolResult<{ schedule: { date: string }[] }>(
      await h.callTool('sixflags_get_park_schedule', { days: 2 }),
    );
    expect(new Set(data.schedule.map((s) => s.date))).toEqual(new Set(['2026-07-18', '2026-07-19']));
    await h.close();
  });

  it('notes when the park is closed today', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-22T14:00:00Z'));
    const h = await harnessFor();
    const data = parseToolResult<{ today: { date: string; note?: string } }>(
      await h.callTool('sixflags_get_park_schedule', {}),
    );
    expect(data.today.date).toBe('2026-07-22');
    expect(data.today.note).toMatch(/closed/i);
    await h.close();
  });

  // 01:00Z on the 19th is 21:00 on the 18th in every US park: a UTC "today"
  // would already be tomorrow and drop the 18th's hours.
  for (const [label, timezone] of [
    ['missing', undefined],
    ['invalid', 'Not/AZone'],
  ] as const) {
    it(`does not drop the park's current day when the timezone is ${label}`, async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-07-19T01:00:00Z'));
      const { timezone: _tz, ...rest } = scheduleFixture;
      const h = await harnessFor({ schedule: timezone === undefined ? rest : { ...rest, timezone } });
      const data = parseToolResult<{
        timezone: string | null;
        today: { date: string; note?: string; opening?: string };
        schedule: { date: string }[];
      }>(await h.callTool('sixflags_get_park_schedule', { days: 2 }));
      expect(data.timezone).toBe(timezone ?? null);
      expect(data.schedule.map((s) => s.date)).toContain('2026-07-18');
      expect(data.schedule.map((s) => s.date)).toContain('2026-07-19');
      // today.date stays a YYYY-MM-DD string (the UTC date, as before the
      // window widened) so the output shape never changes; the note flags
      // that it may be a day ahead of the park.
      expect(data.today.date).toBe('2026-07-19');
      expect(data.today.opening).toBeUndefined();
      expect(data.today.note).toMatch(/timezone/i);
      expect(data.today.note).toContain('2026-07-18');
      await h.close();
    });
  }
});

describe('sixflags_get_park_schedule with a start/end range', () => {
  /** Today is 2026-07-18 in the park; the fixture publishes 07-01 to 07-25. */
  async function schedule(args: Record<string, unknown>, overrides = {}) {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-18T14:00:00Z'));
    const h = await harnessFor(overrides);
    const res = await h.callTool('sixflags_get_park_schedule', args);
    await h.close();
    return res;
  }
  const brief = async (args: Record<string, unknown>, overrides = {}) =>
    parseToolResult<{ data: string[] }>(await schedule({ view: 'brief', ...args }, overrides)).data;

  interface Full {
    today: { date: string; opening?: string; note?: string };
    note?: string;
    schedule: { date: string }[];
  }
  const full = async (args: Record<string, unknown>, overrides = {}) =>
    parseToolResult<Full>(await schedule(args, overrides));

  it('keeps both end days and drops the days outside', async () => {
    expect(await brief({ start: '2026-07-19', end: '2026-07-25' })).toEqual([
      'Carowinds — 2026-07-19 — open 10:00–21:00',
      'Carowinds — 2026-07-25 — open 10:00–20:00',
    ]);
    expect(await brief({ start: '2026-07-20', end: '2026-07-24' })).toEqual(['-- none']);
    expect(await brief({ start: '2026-07-19', end: '2026-07-19' })).toEqual([
      'Carowinds — 2026-07-19 — open 10:00–21:00',
    ]);
  });

  it('leaves an omitted end open, and reaches days already past', async () => {
    expect((await full({ start: '2026-07-19' })).schedule.map((s) => s.date)).toEqual(['2026-07-19', '2026-07-25']);
    expect((await full({ end: '2026-07-18' })).schedule.map((s) => s.date)).toEqual([
      '2026-07-01',
      '2026-07-18',
      '2026-07-18',
    ]);
  });

  it('ignores `days` once a range is given', async () => {
    expect((await full({ start: '2026-07-19', end: '2026-07-25', days: 1 })).schedule.map((s) => s.date)).toEqual([
      '2026-07-19',
      '2026-07-25',
    ]);
  });

  it('still reports today’s hours when today is outside the range', async () => {
    const data = await full({ start: '2026-07-25', end: '2026-07-25' });
    expect(data.today).toEqual({
      date: '2026-07-18',
      opening: '2026-07-18T10:00:00-04:00',
      closing: '2026-07-18T22:00:00-04:00',
    });
    expect(data).not.toHaveProperty('note');
  });

  it('says where the published schedule stops when the range runs outside it', async () => {
    const through = 'schedule published only through 2026-07-25';
    expect(await brief({ start: '2026-07-25', end: '2026-07-31' })).toEqual([
      `-- ${through}`,
      'Carowinds — 2026-07-25 — open 10:00–20:00',
    ]);
    expect(await brief({ start: '2026-08-01' })).toEqual([`-- ${through}`, '-- none']);
    expect((await full({ start: '2026-08-01', end: '2026-08-02' })).note).toBe(through);
    expect(await brief({ end: '2026-06-30' })).toEqual(['-- schedule published only from 2026-07-01', '-- none']);
    expect(await brief({ start: '2026-07-18' }, { schedule: { ...scheduleFixture, schedule: [] } })).toEqual([
      '-- no schedule published',
      '-- none',
    ]);
  });

  it('counts undated entries in one note instead of dropping them silently', async () => {
    const undated = (n: number) => ({
      schedule: {
        ...scheduleFixture,
        schedule: [...scheduleFixture.schedule, ...Array.from({ length: n }, () => ({ date: '', type: 'INFO' }))],
      },
    });
    const range = { start: '2026-07-19', end: '2026-07-19' };
    const line = 'Carowinds — 2026-07-19 — open 10:00–21:00';
    expect(await brief(range, undated(1))).toEqual(['-- 1 undated schedule entry not shown', line]);
    expect(await brief(range, undated(2))).toEqual(['-- 2 undated schedule entries not shown', line]);
  });

  it('answers a ranged call exactly even when the park’s timezone is missing', async () => {
    const { timezone: _tz, ...rest } = scheduleFixture;
    const data = await full({ start: '2026-07-19', end: '2026-07-19' }, { schedule: rest });
    expect(data.schedule.map((s) => s.date)).toEqual(['2026-07-19']);
    expect(data.today.note).toMatch(/timezone/i);
    // The un-ranged note's promise that the schedule covers both days does not hold here.
    expect(data.today.note).not.toMatch(/covers both/);
  });

  it('refuses a reversed range and an impossible date', async () => {
    const res = await schedule({ start: '2026-07-25', end: '2026-07-19' });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res.content)).toMatch(/2026-07-25.*after.*2026-07-19/);
    expect((await schedule({ start: '2026-02-30' })).isError).toBe(true);
  });

  it('with no dates, answers today forward with no notes, as before', async () => {
    expect(await brief({})).toEqual([
      'Carowinds — 2026-07-18 — open 10:00–22:00',
      'Carowinds: Early Entry for members — 2026-07-18 — info',
      'Carowinds — 2026-07-19 — open 10:00–21:00',
      'Carowinds — 2026-07-25 — open 10:00–20:00',
    ]);
    expect(await full({})).not.toHaveProperty('note');
    expect(await brief({ days: 60 }, { schedule: { ...scheduleFixture, schedule: [{ date: '', type: 'INFO' }] } })).toEqual([
      '-- none',
    ]);
  });
});
