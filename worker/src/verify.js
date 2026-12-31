// Cross-checks a day's results prize by prize: a prize is settled once two independent sites
// publish the same complete set of numbers, and a day is verified once every prize of every
// province is settled. Works on half-drawn days too: what is settled so far is already used.

// [how many numbers, how many digits each] - the order is also the row order on every site
const PRIZES = {
  g8: [1, 2],
  g7: [1, 3],
  g6: [3, 4],
  g5: [1, 4],
  g4: [7, 5],
  g3: [2, 5],
  g2: [1, 5],
  g1: [1, 5],
  db: [1, 6],
}

// Both pages hold one table per date. `marker` is text only that date's table is headed by, so a
// site that falls back to another day is never mistaken for the day asked for.
// xosodaiphat.com is left out on purpose: same markup as xoso.com.vn, likely the same operator.
export const CHECKS = [
  {
    name: 'xoso.com.vn',
    url: (dmy) => `https://xoso.com.vn/xsmn-${dmy}.html`,
    marker: (dmy) => `mn_kqngay_${dmy.replaceAll('-', '')}_kq`,
  },
  {
    name: 'az24.vn',
    url: (dmy) => `https://az24.vn/xsmn-${dmy}.html`,
    marker: (dmy) => `>Xổ số miền Nam ${dmy}<`,
  },
]

// dmy is dd-mm-yyyy. Never throws: a source that fails just does not get a vote.
export async function readCheck(check, dmy) {
  try {
    const res = await fetch(check.url(dmy), {
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; xsmn-cache/1.0)' },
      signal: AbortSignal.timeout(10_000),
    })
    const provinces = res.ok ? parseTable(await res.text(), check.marker(dmy)) : []
    if (provinces.length === 0) {
      console.log(`${check.name} ${dmy}: HTTP ${res.status}, no results table`)
    }
    return provinces
  } catch (error) {
    console.log(`${check.name} ${dmy}: ${error}`)
    return []
  }
}

export function parseTable(html, marker) {
  const at = html.indexOf(marker)
  const start = at < 0 ? -1 : html.indexOf('<table', at)
  if (start < 0) {
    return []
  }
  const end = html.indexOf('</table>', start)
  const [head, ...rows] = html
    .slice(start, end < 0 ? undefined : end)
    .split(/<tr[\s>]/)
    .slice(1)
  const provinces = [...(head ?? '').matchAll(/title="Xổ số ([^"]+)"/g)].map((m) => ({
    name: m[1].trim(),
    code: '',
    prizes: {},
  }))

  Object.keys(PRIZES).forEach((key, row) => {
    // the first cell of az24 rows is the prize label, xoso.com.vn uses a <th> for it
    const cells = (rows[row] ?? '').split(/<td(?=[\s>])/).slice(1).slice(-provinces.length)
    provinces.forEach((province, col) => {
      const text = `<td${cells[col] ?? ''}`.replace(/<[^>]*>/g, ' ').replace(/&#?\w+;/g, ' ')
      province.prizes[key] = text.match(/\d+/g) ?? []
    })
  })
  return provinces
}

const isPrizeComplete = (key, numbers) =>
  numbers.length === PRIZES[key][0] && numbers.every((n) => n.length === PRIZES[key][1])

export function countNumbers(provinces) {
  return provinces.flatMap((province) => Object.values(province.prizes).flat()).length
}

// "TP. HCM", "TPHCM" and "Hồ Chí Minh" are one province
export function provinceKey(name) {
  return name
    .normalize('NFD')
    .toLowerCase()
    .replace(/đ/g, 'd')
    .replace(/[^a-z]/g, '')
    .replace(/^tp/, '')
    .replace('hochiminh', 'hcm')
}

// sites may list the numbers inside one prize in a different order
const fingerprint = (numbers) => [...numbers].sort().join()

// versions: one prize as each source shows it, the preferred source first
function vote(key, versions) {
  const complete = versions.filter((numbers) => isPrizeComplete(key, numbers))
  const agreed = complete.find(
    (a) => complete.filter((b) => fingerprint(a) === fingerprint(b)).length >= 2,
  )
  if (agreed) {
    return { numbers: agreed, settled: true }
  }
  // not settled: show the source that is furthest along, the preferred one when level
  const drawn = versions.map((numbers) => numbers.filter((n) => n.length === PRIZES[key][1]))
  const longest = Math.max(...drawn.map((numbers) => numbers.length))
  return { numbers: drawn.find((numbers) => numbers.length === longest), settled: false }
}

// lists: each source's provinces, the preferred source first. Returns every province seen, the
// preferred source's own first.
export function agree(iso, lists) {
  const byKey = new Map()
  for (const list of lists) {
    // keyed per list first, so one site can never supply both votes
    for (const [key, province] of new Map(list.map((p) => [provinceKey(p.name), p]))) {
      byKey.set(key, [...(byKey.get(key) ?? []), province])
    }
  }

  let allSettled = true
  const provinces = [...byKey.values()].map((versions) => {
    const prizes = {}
    for (const key of Object.keys(PRIZES)) {
      const result = vote(key, versions.map((province) => province.prizes[key] ?? []))
      prizes[key] = result.numbers
      allSettled &&= result.settled
    }
    return { ...versions[0], prizes }
  })

  // ponytail: draw schedule as a count, 4 provinces on Saturday and 3 otherwise
  const expected = new Date(iso).getUTCDay() === 6 ? 4 : 3
  return { provinces, verified: allSettled && provinces.length === expected }
}
