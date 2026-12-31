// XSMN proxy + permanent cache. Scrapes minhngoc (no CORS header upstream), serves JSON with CORS.
// Finished days stay in KV for good and are cross-checked against two more sites (verify.js).
// Until a day is verified it is still served, and checked again now and then.
import { agree, CHECKS, countNumbers, readCheck } from './verify.js'

const BASE = 'https://www.minhngoc.net.vn/ket-qua-xo-so/mien-nam'
const INDEX_KEY = 'xsmn:index'
const INDEX_MAX = 90
const RECENT = 7
const WEEKDAYS = ['Chủ nhật', 'Thứ hai', 'Thứ ba', 'Thứ tư', 'Thứ năm', 'Thứ sáu', 'Thứ bảy']
const TODAY_TTL = 300
// how long to wait before a request checks an unverified day again: today, then older days.
// Today is the cron's job every 5 minutes; requests only step in when a run was missed.
const RECHECK_TODAY_MS = 7 * 60 * 1000
const RECHECK_OLDER_MS = 60 * 60 * 1000
// must match wrangler.jsonc
const MORNING_CRON = '0 1 * * *'
// XSMN draws 16:10-16:40 ICT, so anything at or after this minute is final even for today
const FINAL_MINUTE_ICT = 16 * 60 + 45
// nothing of today can exist before this minute, so nobody looks for it
const DRAW_MINUTE_ICT = 16 * 60 + 10

const HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, OPTIONS',
  'access-control-allow-headers': 'authorization',
  'content-type': 'application/json; charset=utf-8',
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: HEADERS })
    }

    // no API_TOKEN secret -> open; setting the secret turns enforcement on (docs/releasing.md)
    if (env.API_TOKEN && request.headers.get('authorization') !== `Bearer ${env.API_TOKEN}`) {
      return new Response(JSON.stringify({ error: 'unauthorized' }), {
        status: 401,
        headers: HEADERS,
      })
    }

    const asked = new URL(request.url).searchParams.get('date')
    if (asked) {
      const iso = toIso(asked)
      if (!iso) {
        return new Response(JSON.stringify({ error: 'date must be yyyy-mm-dd' }), {
          status: 400,
          headers: HEADERS,
        })
      }

      const cached = await env.CACHE.get(`xsmn:day:${iso}`, 'json')
      if (cached) {
        recheck(env, ctx, [cached])
        return respond({ days: [cached] }, 'hit')
      }

      const scraped = (await scrape(toUrlDate(iso)))?.filter((d) => toIso(d.date) === iso)
      if (!scraped || scraped.length === 0) {
        return new Response(JSON.stringify({ error: 'no results for that date' }), {
          status: 404,
          headers: HEADERS,
        })
      }
      ctx.waitUntil(store(env, scraped))
      return respond({ days: scraped }, 'miss')
    }

    const today = todayIso()
    const drawing = isPast(today, DRAW_MINUTE_ICT)
    const current = drawing ? await env.CACHE.get(`xsmn:day:${today}`, 'json') : null
    // once today's draw is final it also lands in the index, so drop it from the older list
    const finals = (await readRecent(env)).filter((day) => toIso(day.date) !== today)

    recheck(env, ctx, current ? [current, ...finals] : finals)

    if (current) {
      return respond({ days: [current, ...finals].slice(0, RECENT) }, 'hit')
    }
    // too early for today; when yesterday is missing, carry on and fetch it
    if (!drawing && finals.length > 0 && toIso(finals[0].date) === addDays(today, -1)) {
      return respond({ days: finals }, 'hit')
    }

    // checked recently and the draw is not out yet -> do not hit upstream again
    if (await env.CACHE.get(`xsmn:pending:${today}`)) {
      return respond({ days: finals }, 'pending')
    }

    // normally the cron has saved today by now; this covers a cron that did not run
    if (drawing && finals.length > 0) {
      ctx.waitUntil(
        Promise.all([
          env.CACHE.put(`xsmn:pending:${today}`, '1', { expirationTtl: TODAY_TTL }),
          verifyDay(env, today),
        ]),
      )
      return respond({ days: finals }, 'pending')
    }

    const scraped = await scrape()
    if (!scraped) {
      return finals.length > 0
        ? respond({ days: finals }, 'stale')
        : new Response(JSON.stringify({ error: 'upstream fetch failed' }), {
            status: 502,
            headers: HEADERS,
          })
    }

    ctx.waitUntil(store(env, scraped))
    // draw not out yet -> don't hammer upstream for the next 5 minutes
    if (!scraped.some((day) => toIso(day.date) === today) && !isFinal(today)) {
      ctx.waitUntil(
        env.CACHE.put(`xsmn:pending:${today}`, '1', { expirationTtl: TODAY_TTL }),
      )
    }
    // a day already in KV may be verified, so it wins over the page just read
    const known = new Map(finals.map((day) => [toIso(day.date), day]))
    const days = scraped.map((day) => known.get(toIso(day.date)) ?? day)
    return respond({ days: days.slice(0, RECENT) }, 'miss')
  },

  async scheduled(event, env) {
    const today = todayIso()
    // sites sometimes correct a number overnight, so yesterday is checked again even if verified
    if (event.cron === MORNING_CRON) {
      const yesterday = addDays(today, -1)
      await verifyDay(env, yesterday)
      // fills in any other recent day that was missed
      const days = (await scrape()) ?? []
      await store(env, days.filter((day) => toIso(day.date) !== yesterday))
      return
    }
    // from the first prize until every number is verified, then nothing more is read
    if (
      isPast(today, DRAW_MINUTE_ICT) &&
      !(await env.CACHE.get(`xsmn:day:${today}`, 'json'))?.verified
    ) {
      await verifyDay(env, today)
    }
  },
}

function respond(body, status) {
  return new Response(JSON.stringify(body), {
    headers: { ...HEADERS, 'x-cache': status },
  })
}

async function readRecent(env) {
  const index = (await env.CACHE.get(INDEX_KEY, 'json')) ?? []
  const days = await Promise.all(
    index.slice(0, RECENT).map((iso) => env.CACHE.get(`xsmn:day:${iso}`, 'json')),
  )
  return days.filter(Boolean)
}

async function store(env, days) {
  // a day is permanent once it is in the past, or once today's draw window has closed
  await Promise.all(
    days.map(async (day) => {
      const iso = toIso(day.date)
      if (!iso) {
        return
      }
      const key = `xsmn:day:${iso}`
      const value = JSON.stringify({ ...day, verified: false })
      if (!isFinal(iso)) {
        await env.CACHE.put(key, value, { expirationTtl: TODAY_TTL })
      } else if (!(await env.CACHE.get(key))) {
        // an entry that exists is only ever replaced by verifyDay
        await env.CACHE.put(key, value)
      }
    }),
  )
  await addToIndex(env, days.map((d) => toIso(d.date)).filter((iso) => iso && isFinal(iso)))
}

// answers the request first: at most one overdue day per request is checked in the background
// ponytail: no lock, simultaneous requests may check the same day twice; the result is the same
function recheck(env, ctx, days) {
  const today = todayIso()
  const due = days.find((day) => {
    const iso = toIso(day.date)
    const wait = iso === today ? RECHECK_TODAY_MS : RECHECK_OLDER_MS
    return !day.verified && isPast(iso, DRAW_MINUTE_ICT) && Date.now() - (day.checkedAt ?? 0) > wait
  })
  if (due) {
    ctx.waitUntil(verifyDay(env, toIso(due.date)))
  }
}

// reads all three sites at once, compares them and saves the outcome
export async function verifyDay(env, iso) {
  const dmy = toUrlDate(iso)
  // minhngoc's front page is the one that follows a draw live
  const main = scrape(iso === todayIso() ? undefined : dmy).then(
    (days) => days?.find((day) => toIso(day.date) === iso)?.provinces ?? [],
  )
  const lists = await Promise.all([main, ...CHECKS.map((check) => readCheck(check, dmy))])
  const result = agree(iso, lists)

  const key = `xsmn:day:${iso}`
  let provinces = result.provinces
  if (!result.verified) {
    console.log(`${iso} not verified, numbers read per site: ${lists.map(countNumbers)}`)

    const saved = await env.CACHE.get(key, 'json')
    if (saved?.verified) {
      return
    }
    // show minhngoc's provinces, not extra columns only another site has (they come after)
    provinces = provinces.slice(0, lists[0].length || undefined)
    // a half-broken page must not take numbers away, nor another site alone replace minhngoc's
    const had = countNumbers(saved?.provinces ?? [])
    const has = countNumbers(provinces)
    if (has < had || (has === had && lists[0].length === 0)) {
      provinces = saved?.provinces
    }
    if (!provinces || countNumbers(provinces) === 0) {
      return
    }
  }
  const [y, m, d] = iso.split('-')
  const day = {
    date: `${d}/${m}/${y}`,
    weekday: WEEKDAYS[new Date(iso).getUTCDay()],
    provinces,
    verified: result.verified,
    checkedAt: Date.now(),
  }
  await env.CACHE.put(key, JSON.stringify(day))
  await addToIndex(env, [iso])
}

async function addToIndex(env, finished) {
  if (finished.length === 0) {
    return
  }

  const index = (await env.CACHE.get(INDEX_KEY, 'json')) ?? []
  if (finished.every((iso) => index.includes(iso))) {
    return
  }
  const merged = [...new Set([...finished, ...index])].sort().reverse().slice(0, INDEX_MAX)
  await env.CACHE.put(INDEX_KEY, JSON.stringify(merged))
}

export async function scrape(date) {
  // ponytail: no cache-buster, KV holds the finished days anyway
  const res = await fetch(date ? `${BASE}/${date}.html` : `${BASE}.html`, {
    headers: { 'user-agent': 'Mozilla/5.0 (compatible; xsmn-cache/1.0)' },
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null)
  if (!res?.ok) {
    return null
  }
  const days = parseDays(await res.text())
  return days.length > 0 ? days : null
}

export function parseDays(html) {
  const days = []
  for (const box of html.split('<div class="box_kqxs">').slice(1)) {
    const date = match(box, /KẾT QUẢ XỔ SỐ Miền Nam<\/a>\s*-\s*<a[^>]*>\s*([\d/]+)\s*</)
    const weekday = match(box, /<td class="thu">\s*<a[^>]*>([^<]+)</)
    if (!date) {
      continue
    }

    const provinces = []
    for (const table of box.split('<table cellpadding="0" cellspacing="0" class="rightcl"').slice(1)) {
      const name = match(table, /class="tinh">\s*<a[^>]*>([^<]+)</)
      if (!name) {
        continue
      }
      const prizes = {}
      for (const [, key, cell] of table.matchAll(
        /<td class="(giaidb|giai[1-8])">([\s\S]*?)<\/td>/g,
      )) {
        const numbers = [...cell.matchAll(/<div>\s*(\d+)\s*<\/div>/g)].map((m) => m[1])
        if (numbers.length > 0) {
          prizes[prizeKey(key)] = numbers
        }
      }
      provinces.push({ name, code: match(table, /class="matinh">\s*([^<]+)</) ?? '', prizes })
    }

    if (provinces.length > 0) {
      days.push({ date, weekday: weekday ?? '', provinces })
    }
  }
  return days
}

function match(text, re) {
  const found = text.match(re)
  return found ? found[1].trim() : undefined
}

function prizeKey(cls) {
  return cls === 'giaidb' ? 'db' : `g${cls.slice(4)}`
}

// dd/mm/yyyy or dd-mm-yyyy or yyyy-mm-dd -> yyyy-mm-dd (used as KV key and for ordering)
export function toIso(date) {
  const trimmed = date.trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return trimmed
  }
  const found = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(trimmed)
  if (!found) {
    return undefined
  }
  const [, d, m, y] = found
  return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`
}

// yyyy-mm-dd -> dd-mm-yyyy (minhngoc url form)
function toUrlDate(iso) {
  const [y, m, d] = iso.split('-')
  return `${d}-${m}-${y}`
}

function addDays(iso, days) {
  return new Date(Date.parse(iso) + days * 86_400_000).toISOString().slice(0, 10)
}

// ICT (UTC+7) - the draws finish around 16:40 ICT
function todayIso() {
  return ictNow().slice(0, 10)
}

function ictNow() {
  return new Date(Date.now() + 7 * 3600 * 1000).toISOString()
}

// a day is final once its date is behind us, or once today's draw window has closed
export function isFinal(iso) {
  return isPast(iso, FINAL_MINUTE_ICT)
}

// true for any earlier day, and for today from that minute (ICT) on
function isPast(iso, minute) {
  const now = ictNow()
  const today = now.slice(0, 10)
  if (iso < today) {
    return true
  }
  if (iso > today) {
    return false
  }
  const minutes = Number(now.slice(11, 13)) * 60 + Number(now.slice(14, 16))
  return minutes >= minute
}
