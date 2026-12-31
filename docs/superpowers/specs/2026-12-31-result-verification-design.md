# Result verification across three sources

Date: 2026-12-31
Status: approved 2026-12-31, implemented

## Goal

A day's results are marked as verified only when at least two sources agree on every number. The app shows whether the day on screen has been verified.

This cannot reach 100% certainty: the provincial lottery companies are the origin, and every source here republishes them. A wrong number gets through only if two sites publish the same mistake.

## Non-goals

- Scraping the 21 provincial lottery companies directly
- Alerts by email or push when sources disagree
- Manual correction of results

## Current state

- `worker/src/index.js` reads one site, `minhngoc.net.vn`, once per scrape and does not check what it parsed.
- The 17:00 cron rewrites the last 7 days. An older day fetched by date is stored once and never corrected.
- On 2026-12-31 the API was compared with `xoso.com.vn`, `xosodaiphat.com` and `az24.vn` over the previous 45 days: 2,538 numbers, no differences.

## Approaches

1. **Three sources, two must agree (chosen).** Catches broken pages and wrong numbers, and still works when one site is down.
2. Two sources. Less code, but one site being down or wrong blocks verification.
3. Structure check only. Catches missing data, not wrong numbers.

## Design

### Sources

| Order | Source | When it is read |
|-------|--------|-----------------|
| 1 | `minhngoc.net.vn` | always |
| 2 | `xoso.com.vn` | always |
| 3 | `az24.vn` | when 1 and 2 do not settle every province |

`xosodaiphat.com` is left out: its markup is nearly identical to `xoso.com.vn`, so the two may share an operator and would not count as independent.

### Structure check

A source's data for a province counts only if it is complete: 18 numbers, with the right count and digit length for each prize.

| Prize | g8 | g7 | g6 | g5 | g4 | g3 | g2 | g1 | db |
|-------|----|----|----|----|----|----|----|----|----|
| Numbers | 1 | 1 | 3 | 1 | 7 | 2 | 1 | 1 | 1 |
| Digits | 2 | 3 | 4 | 4 | 5 | 5 | 5 | 5 | 6 |

A day needs 3 provinces, or 4 on Saturday.

### Agreement

- Compare province by province, after normalizing names (`TP. HCM` and `Hồ Chí Minh` are the same province).
- Within a prize, order does not matter.
- A province is settled when two sources have the same 18 numbers. If the third source outvotes `minhngoc`, the agreed numbers are the ones served.
- A day is verified when every province is settled.

### Storage

Each stored day gains two fields: `verified` (boolean) and `checkedAt` (timestamp).

- An unverified day is kept and served. A request checks it again once `checkedAt` is more than 5 minutes old for today, or 1 hour for older days, one day per request. The longer wait keeps KV writes under the free plan's 1,000 a day if a source is blocked. The day is not deleted, so a source outage never leaves a hole in the 7-day list.
- An unverified result never overwrites a verified one, and an incomplete page never overwrites a complete day. A verified day changes only when two sources agree on different numbers.
- Days stored before this change have no `verified` field. They are checked in the background the first time someone opens them.

### Schedule

- Every 5 minutes from 16:45 to 17:55 ICT until today is verified. Runs after that do nothing.
- Once at 08:00 ICT, check the previous day again to pick up late corrections.

This takes two cron triggers in place of the current one.

User requests never wait for verification: the Worker answers with what it has and verifies in the background.

### App

A line under the results table:

- verified: `Đã đối chiếu nhiều nguồn`
- not verified: `Đang đối chiếu, số có thể thay đổi`

While today's results are unverified and the app is visible and online, it reloads every minute. Installed versions ignore the new fields and keep working.

## Risks

- **The sites may block Cloudflare IP addresses.** They were tested only from a home connection. If a source is blocked, days stay unverified but are still served. Check this on the deployed Worker before releasing the app label. If a source is blocked, read that source through the Lightpanda Cloud HTTP API (`POST /api/fetch`, token in a Worker secret) and keep reading the others directly. Its datacenter IP addresses may be blocked too. At 16 runs a day, 3 sources and at most 5 seconds each, it uses about 2 of the 10 free browser hours a month. It returns re-serialized HTML, so parsers must not depend on attribute quoting.
- **CPU limit.** Parsing three pages took 2 to 5 ms on a desktop, against the 10 ms limit of the Workers free plan. Confirm it after deploying.
- **Shared origin.** Two sites may copy from the same feed. This cannot be ruled out from outside.
- **Markup changes.** A changed site stops counting as a source. The Worker logs which source failed for which day.

## Testing

- Unit tests with small HTML samples for each parser.
- Unit tests for agreement: two match, third breaks a tie, all differ, one source down, incomplete province, Saturday with 4 provinces.
- A test that an unverified result cannot overwrite a verified one.
- Before release, rerun the 45-day comparison using the new parsers.

## Rollout

1. Deploy the Worker. Confirm it can read all three sources and that days become verified.
2. Release the app with the status line.
