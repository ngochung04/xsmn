import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import worker, { verifyDay } from '../src/index.js'
import { agree, countNumbers, parseTable, provinceKey } from '../src/verify.js'

const WEDNESDAY = '2026-12-30'
const SATURDAY = '2026-12-26'
const SHAPE = { g8: [1, 2], g7: [1, 3], g6: [3, 4], g5: [1, 4], g4: [7, 5], g3: [2, 5], g2: [1, 5], g1: [1, 5], db: [1, 6] }

// a full, distinct set of 18 numbers per seed
const province = (name, seed = 1) => ({
  name,
  code: '',
  prizes: Object.fromEntries(
    Object.entries(SHAPE).map(([key, [count, digits]]) => [
      key,
      Array.from({ length: count }, (_, i) => String(seed * 10 + i).padStart(digits, '0').slice(-digits)),
    ]),
  ),
})
const NAMES = ['Đồng Nai', 'Cần Thơ', 'Sóc Trăng']
const day = (seed) => NAMES.map((name) => province(name, seed))

// the three sites' real markup, trimmed
const dmy = WEDNESDAY.split('-').reverse().join('-')
const minhngoc = (list) => `<div class="box_kqxs">KẾT QUẢ XỔ SỐ Miền Nam</a> - <a href="/x">${dmy.replaceAll('-', '/')}</a>
  <td class="thu"><a>Thứ tư</a></td>${list
    .map((p) => `<table cellpadding="0" cellspacing="0" class="rightcl"><td class="tinh"><a>${p.name}</a></td>${Object.entries(p.prizes)
      .map(([k, v]) => `<td class="giai${k === 'db' ? 'db' : k[1]}">${v.map((n) => `<div>${n}</div>`).join('')}</td>`)
      .join('')}</table>`)
    .join('')}</div>`
const xoso = (list, date = dmy) => `<div class=section-content id=mn_kqngay_${date.replaceAll('-', '')}_kq><table class="table-result table-xsmn"><thead><tr><th>G${list
  .map((p) => `<th><h3><a title="Xổ số ${p.name}" href=/x>${p.name}</a></h3>`)
  .join('')}<tbody>${Object.keys(SHAPE)
  .map((k) => `<tr><th>${k}${list.map((p) => `<td>${p.prizes[k].map((n) => `<span class=xs_prize1 data-loto=${n}>${n} </span>`).join(' ')}`).join('')}`)
  .join('')}</table></div>`
const az24 = (list, date = dmy) => `<a day="x">Xổ số miền Nam ${date}</a><table class="colthreecity colgiai"><tbody><tr class="gr-yellow"><th class="first"></th>${list
  .map((p) => `<th data-pid="1"><a title="Xổ số ${p.name}">${p.name}</a></th>`)
  .join('')}</tr>${Object.keys(SHAPE)
  .map((k) => `<tr class="${k}"><td>${k.toUpperCase()}</td>${list.map((p) => `<td>${p.prizes[k].map((n) => `<div data-nc="2" class="v-g8">&zwj;${n}</div>`).join('')}</td>`).join('')}</tr>`)
  .join('')}</tbody></table>`

const realFetch = globalThis.fetch
const realNow = Date.now
afterEach(() => {
  globalThis.fetch = realFetch
  Date.now = realNow
})

// pages: site -> html, or undefined for a site that is down
function sites(pages) {
  const asked = []
  globalThis.fetch = async (url) => {
    const site = ['minhngoc', 'xoso.com.vn', 'az24'].find((name) => url.includes(name))
    asked.push(site)
    if (pages[site] === undefined) {
      throw new Error('down')
    }
    return new Response(pages[site])
  }
  return asked
}
function kv(initial = {}) {
  const data = new Map(Object.entries(initial).map(([k, v]) => [k, JSON.stringify(v)]))
  return {
    data,
    env: {
      CACHE: {
        get: async (key, type) => (data.has(key) ? (type === 'json' ? JSON.parse(data.get(key)) : data.get(key)) : null),
        put: async (key, value) => void data.set(key, value),
      },
    },
    day: (iso = WEDNESDAY) => JSON.parse(data.get(`xsmn:day:${iso}`) ?? 'null'),
  }
}

test('parsers read both sites the same way', () => {
  const list = day(3)
  assert.deepEqual(parseTable(xoso(list), 'mn_kqngay_30122026_kq'), list)
  assert.deepEqual(parseTable(az24(list), `>Xổ số miền Nam ${dmy}<`), list)
})

test('parsers ignore a page for another date, and undrawn results have no numbers', () => {
  assert.deepEqual(parseTable(xoso(day(3), '29-12-2026'), 'mn_kqngay_30122026_kq'), [])
  const undrawn = xoso(day(3)).replace(/>[\d]+ </g, '>...<')
  assert.equal(countNumbers(parseTable(undrawn, 'mn_kqngay_30122026_kq')), 0)
})

test('province names match across sites', () => {
  assert.equal(provinceKey('TP. HCM'), provinceKey('Hồ Chí Minh'))
  assert.equal(provinceKey('TPHCM'), provinceKey('TP HCM'))
  assert.notEqual(provinceKey('Bình Dương'), provinceKey('Bình Phước'))
})

test('agree: two matching sources verify, order inside a prize does not matter', () => {
  const shuffled = day(1)
  shuffled[0].prizes.g4.reverse()
  assert.equal(agree(WEDNESDAY, [day(1), shuffled]).verified, true)
  assert.equal(agree(WEDNESDAY, [day(1), day(2)]).verified, false)
  assert.equal(agree(WEDNESDAY, [day(1), []]).verified, false)
  assert.equal(agree(WEDNESDAY, [day(1), day(2), day(3)]).verified, false)
})

test('agree: one source cannot vote twice, and matching but incomplete data does not count', () => {
  assert.equal(agree(WEDNESDAY, [[...day(1), ...day(1)], []]).verified, false)
  const partial = day(1)
  partial[2].prizes.g4 = partial[2].prizes.g4.slice(1)
  assert.equal(agree(WEDNESDAY, [partial, partial]).verified, false)
})

test('agree: Saturday needs four provinces', () => {
  const four = [...day(1), province('Long An')]
  assert.equal(agree(SATURDAY, [day(1), day(1)]).verified, false)
  assert.equal(agree(SATURDAY, [four, four]).verified, true)
})

test('agree: every prize is voted on by itself', () => {
  // each site has one wrong prize, a different one each time
  const lists = ['g8', 'g4', 'db'].map((key, i) => {
    const list = day(1)
    list[0].prizes[key] = province('x', 7 + i).prizes[key]
    return list
  })
  assert.deepEqual(agree(WEDNESDAY, lists), { provinces: day(1), verified: true })
})

test('agree: while drawing, shows the site that is furthest along and does not verify', () => {
  const upTo = (count) =>
    day(1).map((p) => ({
      ...p,
      prizes: Object.fromEntries(Object.entries(p.prizes).map(([k, v], i) => [k, i < count ? v : []])),
    }))
  const result = agree(WEDNESDAY, [upTo(2), upTo(5), upTo(3)])
  assert.equal(result.verified, false)
  assert.deepEqual(result.provinces, upTo(5))
  assert.equal(agree(WEDNESDAY, [upTo(9), upTo(9), upTo(3)]).verified, true)
})

test('verifyDay: reads all three sites every time, and two outvote minhngoc', async () => {
  let asked = sites({ minhngoc: minhngoc(day(1)), 'xoso.com.vn': xoso(day(1)), az24: az24(day(1)) })
  const store = kv()
  await verifyDay(store.env, WEDNESDAY)
  assert.deepEqual(asked.sort(), ['az24', 'minhngoc', 'xoso.com.vn'])
  assert.equal(store.day().verified, true)
  assert.equal(store.day().weekday, 'Thứ tư')
  assert.deepEqual(JSON.parse(store.data.get('xsmn:index')), [WEDNESDAY])

  asked = sites({ minhngoc: minhngoc(day(9)), 'xoso.com.vn': xoso(day(1)), az24: az24(day(1)) })
  const outvoted = kv()
  await verifyDay(outvoted.env, WEDNESDAY)
  assert.equal(outvoted.day().verified, true)
  assert.deepEqual(outvoted.day().provinces, day(1))
})

test('verifyDay: still verifies while minhngoc is down', async () => {
  sites({ 'xoso.com.vn': xoso(day(1)), az24: az24(day(1)) })
  const store = kv()
  await verifyDay(store.env, WEDNESDAY)
  assert.equal(store.day().verified, true)
})

test('verifyDay: unverified data never replaces verified or whole data', async () => {
  const key = `xsmn:day:${WEDNESDAY}`
  const partial = day(5)
  partial[0].prizes.db = []

  const verified = kv({ [key]: { date: '30/12/2026', provinces: day(1), verified: true } })
  sites({ minhngoc: minhngoc(day(5)) })
  await verifyDay(verified.env, WEDNESDAY)
  assert.deepEqual(verified.day().provinces, day(1))
  assert.equal(verified.day().verified, true)

  for (const pages of [{ minhngoc: minhngoc(partial) }, { 'xoso.com.vn': xoso(day(5)) }, {}]) {
    const whole = kv({ [key]: { date: '30/12/2026', provinces: day(1) } })
    sites(pages)
    await verifyDay(whole.env, WEDNESDAY)
    assert.deepEqual(whole.day().provinces, day(1))
    assert.equal(whole.day().verified, false)
    assert.ok(whole.day().checkedAt > 0)
  }

  const empty = kv()
  sites({})
  await verifyDay(empty.env, WEDNESDAY)
  assert.equal(empty.day(), null)
})

test('verifyDay: two sites agreeing on a correction replace a verified day', async () => {
  const store = kv({ [`xsmn:day:${WEDNESDAY}`]: { date: '30/12/2026', provinces: day(1), verified: true } })
  sites({ minhngoc: minhngoc(day(2)), 'xoso.com.vn': xoso(day(2)) })
  await verifyDay(store.env, WEDNESDAY)
  assert.deepEqual(store.day().provinces, day(2))
})

const at = (ict) => {
  const time = Date.parse(`${ict}Z`) - 7 * 3600 * 1000
  Date.now = () => time
}
async function run(call) {
  const waiting = []
  const result = await call({ waitUntil: (p) => waiting.push(p) })
  await Promise.all(waiting)
  return result
}

const cron = (store, name) => run((ctx) => worker.scheduled({ cron: name }, store.env, ctx))
const list = (store) =>
  run((ctx) => worker.fetch(new Request('https://api.test/'), store.env, ctx)).then((r) => r.json())
const AFTERNOON = '*/5 9-10 * * *'

test('cron: compares from the first prize on, stops once verified, checks again next morning', async () => {
  const early = day(1).map((p) => ({ ...p, prizes: { ...p.prizes, g1: [], db: [] } }))
  const store = kv()
  let asked = sites({ minhngoc: minhngoc(early), 'xoso.com.vn': xoso(early), az24: az24(early) })

  at('2026-12-30T16:05:00')
  await cron(store, AFTERNOON)
  assert.equal(asked.length, 0)

  at('2026-12-30T16:20:00')
  await cron(store, AFTERNOON)
  assert.equal(asked.length, 3)
  assert.equal(store.day().verified, false)
  assert.equal(countNumbers(store.day().provinces), 16 * 3)

  // two sites are complete before 16:45: no reason to wait
  asked = sites({ minhngoc: minhngoc(early), 'xoso.com.vn': xoso(day(1)), az24: az24(day(1)) })
  at('2026-12-30T16:35:00')
  await cron(store, AFTERNOON)
  assert.equal(asked.length, 3)
  assert.equal(store.day().verified, true)
  assert.deepEqual(store.day().provinces, day(1))

  at('2026-12-30T16:40:00')
  await cron(store, AFTERNOON)
  assert.equal(asked.length, 3)

  at('2026-12-31T08:00:00')
  await cron(store, '0 1 * * *')
  assert.ok(asked.length > 3)
})

test('list: before 16:10 it reads no site and writes nothing', async () => {
  const saved = { date: '29/12/2026', provinces: day(1), verified: true }
  const store = kv({ 'xsmn:index': ['2026-12-29'], 'xsmn:day:2026-12-29': saved })
  const put = store.env.CACHE.put
  let writes = 0
  store.env.CACHE.put = (...args) => (writes++, put(...args))
  const asked = sites({ minhngoc: minhngoc(day(1)), 'xoso.com.vn': xoso(day(1)), az24: az24(day(1)) })

  at('2026-12-30T09:00:00')
  assert.deepEqual((await list(store)).days, [saved])
  assert.deepEqual([asked.length, writes], [0, 0])

  // today shows up on its own even if the cron never ran
  at('2026-12-30T16:50:00')
  await list(store)
  at('2026-12-30T16:51:00')
  assert.deepEqual((await list(store)).days.map((d) => d.verified), [true, true])
})

test('list: a day already verified stays verified when a missing yesterday is fetched', async () => {
  const saved = { date: '30/12/2026', provinces: day(1), verified: true }
  const store = kv({ 'xsmn:index': [WEDNESDAY], [`xsmn:day:${WEDNESDAY}`]: saved })
  const page = minhngoc(day(9))
  sites({ minhngoc: page.replace('30/12/2026', '31/12/2026') + page })
  at('2027-01-01T09:00:00')
  const { days } = await list(store)
  assert.deepEqual(days.map((d) => d.date), ['31/12/2026', '30/12/2026'])
  assert.deepEqual(days[1], saved)
})

test('requests: a stored unverified day is served at once and checked in the background', async () => {
  const store = kv({ [`xsmn:day:${WEDNESDAY}`]: { date: '30/12/2026', provinces: day(1) } })
  const ask = () =>
    run((ctx) => worker.fetch(new Request(`https://api.test/?date=${WEDNESDAY}`), store.env, ctx)).then((r) => r.json())
  at('2026-12-31T10:00:00')
  let asked = sites({ minhngoc: minhngoc(day(1)) })
  assert.deepEqual((await ask()).days[0].provinces, day(1))
  assert.equal(asked.length, 3)

  // checked moments ago: left alone until the hour is up
  asked = sites({ minhngoc: minhngoc(day(1)), 'xoso.com.vn': xoso(day(1)) })
  await ask()
  assert.equal(asked.length, 0)
  at('2026-12-31T11:01:00')
  await ask()
  assert.equal((await ask()).days[0].verified, true)
})
