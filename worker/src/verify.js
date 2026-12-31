// Cross-checks a day's results: a province is settled once two independent sites publish the
// same 18 numbers, and a day is verified once every province is settled.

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

export function isComplete(province) {
  return Object.entries(PRIZES).every(([key, [count, digits]]) => {
    const numbers = province.prizes[key] ?? []
    return numbers.length === count && numbers.every((n) => n.length === digits)
  })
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
function fingerprint(province) {
  return Object.keys(PRIZES)
    .map((key) => [...province.prizes[key]].sort().join())
    .join('|')
}

// lists: each source's provinces, the preferred source first.
// Returns every province seen, with the agreed numbers wherever two sources agree.
export function agree(iso, lists) {
  const byKey = new Map()
  for (const list of lists) {
    // keyed per list first, so one site can never supply both votes
    for (const [key, province] of new Map(list.map((p) => [provinceKey(p.name), p]))) {
      byKey.set(key, [...(byKey.get(key) ?? []), province])
    }
  }

  let settled = 0
  const provinces = [...byKey.values()].map((versions) => {
    const complete = versions.filter(isComplete)
    const agreed = complete.find(
      (a) => complete.filter((b) => fingerprint(a) === fingerprint(b)).length >= 2,
    )
    if (!agreed) {
      return versions[0]
    }
    settled += 1
    // keep the preferred source's name and code even when its numbers were outvoted
    return { ...versions[0], prizes: agreed.prizes }
  })

  // ponytail: draw schedule as a count, 4 provinces on Saturday and 3 otherwise
  const expected = new Date(iso).getUTCDay() === 6 ? 4 : 3
  return { provinces, verified: settled === expected && provinces.length === expected }
}
