import { McpServer } from '@modelcontextprotocol/server';
import {
  McpToolError,
  NO_DATE,
  briefDate,
  briefLine,
  briefResult,
  briefWindowParams,
  inBriefWindow,
} from '@chrischall/mcp-utils';
import { z } from 'zod';
import { lenientArray, opt, parseResponse } from '../lenient.js';
import type { ParkDirectory } from '../parks.js';
import { jsonResponse } from './_shared.js';
import { travelMeta } from './hints.js';

const scheduleEntrySchema = z.looseObject({
  date: z.string(),
  type: opt(z.string()),
  openingTime: opt(z.string()),
  closingTime: opt(z.string()),
  description: opt(z.string()),
});

const scheduleResponseSchema = z.looseObject({
  timezone: opt(z.string()),
  schedule: lenientArray(scheduleEntrySchema, 'schedule'),
});

// The park's IANA zone, or null when upstream omitted it or sent one this
// runtime does not recognise.
function validZone(timezone: string | null | undefined): string | null {
  if (!timezone) return null;
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: timezone });
    return timezone;
  } catch {
    return null;
  }
}

// Today's date (YYYY-MM-DD) in the given zone — so "today's hours" stays
// correct even when the server runs in another zone. en-CA formats as ISO
// (YYYY-MM-DD).
function todayIn(timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

// Add `n` days to a YYYY-MM-DD string via UTC date math (no timezone drift for
// date-only arithmetic).
function addDays(dateStr: string, n: number): string {
  const ms = Date.parse(`${dateStr}T00:00:00Z`) + n * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

/** The fields of a schedule entry a brief line reads. */
export interface ScheduleBriefEntry {
  date: string;
  type?: string | null;
  openingTime?: string | null;
  closingTime?: string | null;
  description?: string | null;
}

// The park-local HH:MM of an ISO timestamp (themeparks.wiki sends the park's
// own offset, so the wall-clock digits are already local), or null.
function clock(iso: string | null | undefined): string | null {
  const m = /T(\d{2}:\d{2})/.exec(iso ?? '');
  return m ? m[1] : null;
}

/**
 * Who writes the brief lines' text, for the untrusted-data envelope's note:
 * the park name and an entry's description are the operator's words as
 * themeparks.wiki republishes them, never this server's.
 */
export const SCHEDULE_BRIEF_WHO_WROTE =
  'Park names and schedule descriptions are published by the park operator via themeparks.wiki.';

/**
 * One schedule entry as one brief line (the shared `briefLine` contract:
 * `title — <ISO date | no date> — <status>`, at most 120 characters, cut
 * title first, a note-like title escaped with one leading `\`). The title is
 * the park, plus the entry's description where it has one (an early-entry
 * note, a ticketed event); the status is `open HH:MM–HH:MM` for operating
 * hours, otherwise the entry's type in words (`info`, `ticketed event`).
 */
export function scheduleBriefLine(park: string, e: ScheduleBriefEntry): string {
  const title = e.description?.trim() ? `${park}: ${e.description.trim()}` : park;
  const type = (e.type ?? '').trim();
  let status: string;
  if (type.toUpperCase() === 'OPERATING') {
    const open = clock(e.openingTime);
    const close = clock(e.closingTime);
    status = open && close ? `open ${open}–${close}` : 'open';
  } else {
    status = type ? type.toLowerCase().replace(/_/g, ' ') : 'unknown';
  }
  return briefLine({ title, date: briefDate(e.date), status });
}

/**
 * What a ranged answer has to admit beside its entries: the range reaches days
 * the park has not published (so an empty day is "unknown", not "closed"), and
 * entries with no readable date, which fall in no range.
 */
function rangeNotes(schedule: ScheduleBriefEntry[], start?: string, end?: string): string[] {
  const all = schedule.map((e) => briefDate(e.date));
  const days = all.filter((d) => d !== NO_DATE).sort();
  const first = days.at(0);
  const last = days.at(-1);
  const notes: string[] = [];
  if (first === undefined || last === undefined) notes.push('no schedule published');
  else if (end !== undefined && end < first) notes.push(`schedule published only from ${first}`);
  else if ((end ?? start!) > last) notes.push(`schedule published only through ${last}`);
  const undated = all.length - days.length;
  if (undated > 0) notes.push(`${undated} undated schedule ${undated === 1 ? 'entry' : 'entries'} not shown`);
  return notes;
}

export function registerParkTools(server: McpServer, directory: ParkDirectory): void {
  server.registerTool(
    'sixflags_list_parks',
    {
      description:
        'List Six Flags parks (the combined Six Flags / Cedar Fair chain, including Carowinds, Cedar Point, Canada’s Wonderland, Magic Mountain, and the Hurricane Harbor water parks). Optionally filter by a name substring. Returns each park’s id, name, and owning destination, and flags your configured home park.',
      inputSchema: z.object({
        search: z
          .string()
          .describe('Case-insensitive substring to filter park or destination names')
          .optional(),
      }),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
      _meta: travelMeta('lookup', { aliases: ['theme parks', 'amusement parks', 'water parks', 'six flags'] }),
    },
    async ({ search }: { search?: string }) => {
      const all = await directory.list();
      // A misconfigured home park (unknown, divested, or ambiguous) makes
      // resolve() throw with a hint pointing HERE — so report it instead of
      // failing, and still list the parks the user needs to pick a valid one.
      const configuredAs = directory.configuredHomePark;
      let homePark: { name: string; parkId: string; configuredAs: string } | { configuredAs: string; error: string };
      try {
        const home = await directory.resolve();
        homePark = { name: home.name, parkId: home.parkId, configuredAs };
      } catch (err) {
        if (!(err instanceof McpToolError)) throw err;
        homePark = { configuredAs, error: err.message };
      }
      const homeId = 'parkId' in homePark ? homePark.parkId : undefined;
      const q = search?.trim().toLowerCase();
      const parks = q
        ? all.filter(
            (p) => p.name.toLowerCase().includes(q) || p.destination.toLowerCase().includes(q),
          )
        : all;
      return jsonResponse({
        homePark,
        count: parks.length,
        parks: parks.map((p) => ({
          parkId: p.parkId,
          name: p.name,
          destination: p.destination,
          isHomePark: p.parkId === homeId,
        })),
      });
    },
  );

  server.registerTool(
    'sixflags_get_park_schedule',
    {
      description:
        'Get operating hours (open/close times) for a Six Flags park, from today forward, or for a date range (`start`/`end`). Defaults to your home park. Use this to plan what time to arrive and how long you have.',
      inputSchema: z.object({
        park: z
          .string()
          .describe('Park name, slug, or id. Defaults to your home park (Carowinds).')
          .optional(),
        days: z
          .number()
          .int()
          .min(1)
          .max(60)
          .describe('How many days ahead to include (default 10). Ignored when `start` or `end` is given.')
          .optional(),
        ...briefWindowParams(),
        view: z
          .enum(['full', 'brief'])
          .describe(
            '"full" (default) returns the structured schedule; "brief" returns one line per entry: ' +
              'park — <YYYY-MM-DD> — <open HH:MM–HH:MM | the entry type>, inside the untrusted-data ' +
              'envelope as `data` (the operator’s own text); an empty window answers the note line `-- none`. ' +
              'With `start`/`end`, a `-- ` note also says when the range runs past the published schedule.',
          )
          .optional(),
      }),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
      _meta: travelMeta('whats-on', {
        canonical: true,
        when: { start: 'start', end: 'end' },
        aliases: ['park hours', 'theme park', 'amusement park', 'open today', 'six flags', 'roller coasters'],
      }),
    },
    async ({
      park,
      days,
      start,
      end,
      view,
    }: {
      park?: string;
      days?: number;
      start?: string;
      end?: string;
      view?: 'full' | 'brief';
    }) => {
      if (start !== undefined && end !== undefined && start > end) {
        throw new McpToolError(`start (${start}) is after end (${end}).`, {
          hint: 'Pass start on or before end; both days are included.',
        });
      }
      const ranged = start !== undefined || end !== undefined;
      const resolved = await directory.resolve(park);
      const raw = await directory.client.request<unknown>(
        'GET',
        `/v1/entity/${resolved.parkId}/schedule`,
      );
      const data = parseResponse(scheduleResponseSchema, raw, 'schedule response');

      const tz = data.timezone ?? null;
      const zone = validZone(tz);
      // Without the park's zone, today is computed in UTC — which every Six
      // Flags park (all UTC-4..-8) reaches a day early, from the local
      // evening. Start the window a day earlier so the park's current day is
      // never dropped, and say that "today" could not be pinned down.
      // `today.date` stays the UTC date string (its pre-existing value) so
      // the output shape is the same with or without a zone.
      const today = todayIn(zone ?? 'UTC');
      const from = zone ? today : addDays(today, -1);
      const horizon = addDays(today, days ?? 10);
      const entries = data.schedule
        .filter((e) => (ranged ? inBriefWindow(e.date, start, end) : e.date >= from && e.date <= horizon))
        .sort((a, b) => a.date.localeCompare(b.date));
      const notes = ranged ? rangeNotes(data.schedule, start, end) : [];

      if (view === 'brief') {
        const lines = entries.map((e) => scheduleBriefLine(resolved.name, e));
        return briefResult(lines, { whoWrote: SCHEDULE_BRIEF_WHO_WROTE, header: notes });
      }

      // From the whole schedule: a range need not include today.
      const todayOperating = data.schedule.find((e) => e.date === today && (e.type ?? '') === 'OPERATING');

      return jsonResponse({
        park: { name: resolved.name, parkId: resolved.parkId },
        timezone: tz,
        today: !zone
          ? {
              date: today,
              note: `The park's timezone is unavailable, so this date is in UTC and the park's local "today" may be ${from} instead${ranged ? '' : '; the schedule covers both'}.`,
            }
          : todayOperating
            ? { date: today, opening: todayOperating.openingTime, closing: todayOperating.closingTime }
            : { date: today, note: 'No operating hours listed for today (the park may be closed).' },
        ...(notes.length > 0 ? { note: notes.join('; ') } : {}),
        schedule: entries.map((e) => ({
          date: e.date,
          type: e.type ?? null,
          opening: e.openingTime ?? null,
          closing: e.closingTime ?? null,
          description: e.description ?? null,
        })),
      });
    },
  );
}
