# sixflags-mcp

MCP server for **Six Flags** theme parks — live wait times, park hours, show schedules, attraction directory, and day-planning. Backed by the public, keyless [themeparks.wiki](https://themeparks.wiki) v1 API. One entry point: stdio (`src/index.ts`, the npm/mcpb package). Built on `@chrischall/mcp-utils` (the fleet's rate-limited-public-API / no-auth-reads archetype — see `mcp-utils/skills/mcp-fleet-builder/SKILL.md`).

## Commands

```bash
npm run build          # tsc → dist/, then mcp-utils-bundle → dist/bundle.js
npm run skills:check   # generated SKILL.md sections are current (after a build)
npm test               # typecheck (src + tests, tsconfig.test.json) + vitest run
npm run test:coverage  # vitest with the 100% coverage gate (CI)
npm run test:watch     # vitest in watch mode
npm run dev            # node --env-file=.env dist/index.js (requires a build)
```

`dist/` is gitignored — produced at build/release time and shipped in the npm package (`package.json` `files`).

## Architecture

```
src/
  index.ts          stdio entry — runMcp() from @chrischall/mcp-utils; builds a ParkDirectory (the dep) and applies the tool registrars. No auth step (keyless upstream).
  version.ts        VERSION — the single release-please version marker. Imported by the entry point.
  protocol.ts       Wire constants: BASE_URL (api.themeparks.wiki), getDefaultHeaders (Accept + User-Agent), getRequestTimeoutMs. Leaf module.
  client.ts         SixFlagsClient — a thin wrapper over createApiClient with NO token resolver (public API → no Authorization header). Exposes request<T>(method, path). Loads .env for local dev.
  config.ts         getHomePark() → SIXFLAGS_HOME_PARK or "Carowinds".
  parks.ts          ParkDirectory — fetches /v1/destinations, filters to the Six Flags chain by slug, flattens to individual parks, memoizes (12h TTL), and resolves a name/slug/substring/id (or the home park) to a park entity id. Carries the client on `.client`.
  tools/
    _shared.ts      jsonResponse + the /live zod schema (fetchLive), attraction normalization (normalizeAttractions), anyRideOperating, byWaitDescending.
    parks.ts        sixflags_list_parks, sixflags_get_park_schedule
    waittimes.ts    sixflags_get_wait_times, sixflags_suggest_next
    attractions.ts  sixflags_list_attractions, sixflags_get_shows
    health.ts       sixflags_healthcheck
    hints.ts        travelMeta = mintMeta('travel') from @chrischall/mcp-utils/mint
tests/              mirrors src/; mocks SixFlagsClient.request via vi.spyOn (see tests/_fixtures.ts). server-boot.test.ts drives the real built artifacts.
```

Each `tools/*.ts` exports `registerXTools(server: McpServer, directory: ParkDirectory)` and calls `server.registerTool(name, { description, inputSchema, annotations, _meta }, handler)`. `index.ts` threads the single `ParkDirectory` instance as `deps` to every registrar, so all seven tools are exposed — every one is a read-only keyless public call.

## Data source: themeparks.wiki v1

Public, keyless, free. No login, no rate-limit headaches at our volume (`createApiClient`'s default 429-retry covers a throttle). A descriptive `User-Agent` is sent as courtesy (override `SIXFLAGS_USER_AGENT`). Endpoints used (all GET):

- `/v1/destinations` — every destination + its parks. **Six Flags filter:** keep destinations whose `slug` starts with `sixflags` (post-merger, the whole Cedar Fair chain carries `sixflags_destination_*` slugs), minus the `DIVESTED_DESTINATION_SLUGS` denylist in `parks.ts` — divested destinations keep their `sixflags_*` slug upstream, so the prefix alone still matches them. Excluding a destination drops every park under it. Flatten each destination's `parks[]` — a destination like "Six Flags St. Louis" contains both the dry park and its Hurricane Harbor.
- `/v1/entity/{parkId}/live` — live wait times + show times + status. `liveData[]` entries have `entityType` (ATTRACTION / SHOW / RESTAURANT), `status` (OPERATING / CLOSED / DOWN / REFURBISHMENT), `queue.STANDBY.waitTime` + `queue.SINGLE_RIDER.waitTime` (minutes; **absent/empty when closed**), and `showtimes[]` for shows.
- `/v1/entity/{parkId}/schedule` — operating hours. `schedule[]` entries have `date` (YYYY-MM-DD), `type` (OPERATING / INFO / …), `openingTime` / `closingTime` (ISO with the park's tz offset).
- `/v1/entity/{parkId}/children` — the attraction/show/restaurant directory. Children have `entityType` and a `location` (lat/lng). **No ride-type field** — there's nothing marking a coaster vs a flat ride; names are the only signal.

**The URL id is the PARK entity id** (the id inside a destination's `parks[]`), NOT the destination id — mixing them 404s. Carowinds' park id is `24cdcaa8-0500-4340-9725-992865eb18d6`.

## Response validation

Every JSON response is validated at the call site with `parseLenient(schema, raw, { label: 'sixflags-mcp', context })` from `@chrischall/mcp-utils`. Schemas are `z.looseObject(...)` covering only the fields we read (unknown keys pass through). Lenient mode: on a shape mismatch it warns to stderr and returns the raw response, which then flows through the `?? fallback` chains — an upstream change degrades gracefully rather than crashing. When adding an endpoint, define a loose schema next to the call and wrap the request.

## Response shape — minified, and deliberately no `view: compact | full` parameter

`jsonResponse` (`tools/_shared.ts`) is `minifiedResult` from `@chrischall/mcp-utils`: every tool result is one line of JSON with no indentation. Indentation is tokens the caller pays for and never reads.

There is **no `view: compact | full` parameter here, and that is a decision, not an omission.** The fleet's `view` rung strips image/avatar URLs out of an upstream payload that a server hands back close to verbatim. No tool in this repo does that: all seven reads re-project themeparks.wiki's response field by field into a fresh object literal (`parks.ts`, `waittimes.ts`, `attractions.ts`, `health.ts`), and none of those literals carries a media field — themeparks.wiki's `/v1/destinations`, `/v1/entity/{id}/children`, `/v1/entity/{id}/schedule` and `/v1/entity/{id}/live` emit none. A `view` here would be a parameter whose `compact` and `full` rungs are byte-identical, which is worse than no parameter: it advertises a saving it cannot make. A `src/view.ts` was added by a fleet rollout and removed for exactly this reason; if a future endpoint does start returning media URLs, re-add it wired to *that* tool rather than to all of them.

The one `view` that does exist is different in kind: `sixflags_get_park_schedule` takes `view: full | brief`, the mcp-host context-groups contract for a canonical read. `brief` is not a trimmed payload but a different answer — one line per schedule entry, `title — <date> — <status>`, ≤ 120 chars (`scheduleBriefLine` in `tools/parks.ts`, built on mcp-utils' `briefLine`/`briefResult`), carried as the untrusted-data envelope's `data: string[]` (park-written titles), with the single note line `-- none` for an empty window and a `\` escape on a note-like title (the fleet's brief-view contract, owned by mcp-utils).

## Context-group hints

Every tool except the healthcheck carries `_meta.mint` (`travelMeta` in `tools/hints.ts`): domain `travel`, an intent, and spoken aliases. `sixflags_get_park_schedule` is the one canonical read (`whats-on`, with `view: brief`); it has no `subject` (the chain's parks are a public directory, not the person's subjects) and is **ranged**: `when` names its inclusive `start`/`end` arguments, which replace the `days` window when either is given. Upstream takes no date parameter that we use, so the range filters the one `/schedule` response, and `rangeNotes` (`tools/parks.ts`) says when it runs outside the published days or leaves out undated entries. `tests/tools/mint-hints.test.ts` runs the mcp-utils `/test` hint contract over the served tool list and keeps the intent table and each canonical read's ranged/standing decision — a new tool must be added to it.

## Park resolution

`ParkDirectory.resolve(ref?)` priority: exact park id → exact name/slug → unique name/destination substring → error (ambiguous lists the matches — only the exact-name ones when several share a name — each with its destination and park id, capped at 10; unknown points at `sixflags_list_parks`). `undefined` resolves `directory.configuredHomePark`, itself run through the same matcher. The directory memoizes `/v1/destinations` for 12h (injectable clock for tests).

`configuredHomePark` is the multi-tenancy seam: `new ParkDirectory(client, { homePark })` overrides the default per instance, and it falls back to the process-global `getHomePark()` (`SIXFLAGS_HOME_PARK` → `Carowinds`) when the option is absent or blank. The stdio entry passes nothing, so it stays purely env-driven; a hosted per-user deployment passes each session's own value. Tools that report the default (`sixflags_list_parks`'s `configuredAs`) must read `directory.configuredHomePark`, **never `getHomePark()` directly** — the latter would leak the operator's default to every hosted user.

## Environment

```
SIXFLAGS_HOME_PARK            Optional. Default park for tools that don't name one — a name, slug, or park id. Default "Carowinds".
SIXFLAGS_REQUEST_TIMEOUT_MS   Optional. Per-request timeout in ms. Default 15000.
SIXFLAGS_USER_AGENT           Optional. User-Agent sent to themeparks.wiki. Default "sixflags-mcp (+https://github.com/chrischall/sixflags-mcp)".
```

`.env` (project root) is loaded by `client.ts` via `loadDotenvSafely` (silently skipped in the mcpb bundle). There are no secrets — the upstream is keyless.

## Testing

`vitest.config.ts` (`npm test` / `npm run test:coverage`, the CI gate) runs the node suite and enforces 100% line/branch/function/statement coverage on `src/**`, excluding only the entry point (`src/index.ts`). No real network — `SixFlagsClient.request` is mocked via `vi.spyOn` (`tests/_fixtures.ts` provides a `makeDirectory` helper that routes stubbed responses by path). Contract tests come from `@chrischall/mcp-utils/test`: `tests/server-boot.test.ts` (`defineServerBootSuite` — spawns the real `dist/index.js` and the no-`node_modules` `dist/bundle.js`; plus the manifest roster), `tests/tools/annotations.test.ts`, `tests/packaging.test.ts` (`checkPackaging` / `checkReleaseFiles`) and `tests/version-sync.test.ts`. `vitest.config.ts` is `defineFleetConfig({ coverage100: true })`.

## Distribution & releases

Packaging: `manifest.json` (mcpb), `server.json` (MCP registry), `.claude-plugin/{plugin,marketplace}.json`, `.mcp.json`, `skills/sixflags/SKILL.md`. There is no `.mcpbignore`: the workflows `mcp-publish` action packs its allowlist (manifest.json, the manifest's entry point `dist/bundle.js`, package.json, LICENSE). Versioning, the version-carrying files and registry limits: see `docs/fleet-conventions.md` in `chrischall/workflows`.

## Pull requests & release notes

Fleet policy — Conventional-Commit PR titles, labels, the auto-review /
auto-merge ladder, auto-review follow-up issues, PR timing, and release PRs —
lives in `~/.claude/CLAUDE.md`. Don't restate it here; the copies drifted.

Shared technical conventions (publishing, bundling, versioning guards,
write-verification, transport archetypes, testing traps) live in
[`chrischall/workflows`](https://github.com/chrischall/workflows):
`docs/fleet-conventions.md`, plus `README.md` for the CI pipeline contract.

## Gotchas

- **ESM + NodeNext**: relative imports need `.js` extensions even from `.ts` (`import { client } from './client.js'`).
- **stdio transport**: stdout is JSON-RPC only — all logging goes to stderr.
- **No ride-type metadata**: the API doesn't classify coasters vs flat rides. `sixflags_suggest_next` ranks purely by wait; any thrill/family preference is the caller's (the model's) to apply from ride names.
- **Waits are hours-gated**: off-hours everything reads CLOSED with no wait. Tools surface `parkOpen` so callers don't misread a closed park as "no lines".
- **Park id vs destination id**: live/schedule/children take the PARK id. `ParkDirectory` only ever exposes park ids, so tools can't confuse them.
