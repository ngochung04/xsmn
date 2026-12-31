import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import worker, { verifyDay } from '../src/index.js'
import { agree, isComplete, parseTable, provinceKey } from '../src/verify.js'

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

test('parsers ignore a page for another date, and undrawn results are incomplete', () => {
  assert.deepEqual(parseTable(xoso(day(3), '29-12-2026'), 'mn_kqngay_30122026_kq'), [])
  const undrawn = xoso(day(3)).replace(/>[\d]+ </g, '>...<')
  assert.equal(parseTable(undrawn, 'mn_kqngay_30122026_kq').some(isComplete), false)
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

test('verifyDay: the third site is read only when the first two do not settle the day', async () => {
  let asked = sites({ minhngoc: minhngoc(day(1)), 'xoso.com.vn': xoso(day(1)) })
  const store = kv()
  await verifyDay(store.env, WEDNESDAY)
  assert.deepEqual(asked.sort(), ['minhngoc', 'xoso.com.vn'])
  assert.equal(store.day().verified, true)
  assert.equal(store.day().weekday, 'Thứ tư')
  assert.deepEqual(JSON.parse(store.data.get('xsmn:index')), [WEDNESDAY])

  // two sites outvote minhngoc
  asked = sites({ minhngoc: minhngoc(day(9)), 'xoso.com.vn': xoso(day(1)), az24: az24(day(1)) })
  const outvoted = kv()
  await verifyDay(outvoted.env, WEDNESDAY)
  assert.equal(asked.length, 3)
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

test('cron: idle before the draw closes and once verified, checks yesterday in the morning', async () => {
  const pages = { minhngoc: minhngoc(day(1)), 'xoso.com.vn': xoso(day(1)) }
  const cron = (store, name) => run((ctx) => worker.scheduled({ cron: name }, store.env, ctx))
  const store = kv()
  let asked = sites(pages)

  at('2026-12-30T16:40:00')
  await cron(store, '*/5 9-10 * * *')
  assert.equal(asked.length, 0)

  at('2026-12-30T16:45:00')
  await cron(store, '*/5 9-10 * * *')
  assert.equal(store.day().verified, true)

  asked = sites(pages)
  at('2026-12-30T16:50:00')
  await cron(store, '*/5 9-10 * * *')
  assert.equal(asked.length, 0)

  at('2026-12-31T08:00:00')
  await cron(store, '0 1 * * *')
  assert.equal(asked.length, 2)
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
