/**
 * Selbsttest: Pionex-Historie vollständig lesen und Gebühren einmal zuordnen
 * (Gegenaudit O4, O5, 03.1, CL-03-3). Nur Attrappen, kein Netz.
 *
 * Aufruf: node server/__selftest-pionex-historie.mjs
 */
import { holeFenster, alleBots, ordneFills, holeFuturesHistorie, FILL_WARTEZEIT_MS } from './pionex-historie.js'
import { normalizeFuturesHistoryPosition } from './pionex-api.js'
import { pionexGeldfelder } from '../shared/pionexGeld.js'

console.warn = () => { }
let ok = 0, fehl = 0
const p = (name, bed, zusatz = '') => {
    if (bed) { ok++; console.log(`  ✓ ${name}`) } else { fehl++; console.error(`  ✗ ${name}${zusatz ? ' — ' + zusatz : ''}`) }
}
const T = 1_790_000_000_000
const pos = (id, auf, zu, seite = 'LONG', extra = {}) => ({ positionId: id, symbol: 'BTC_USDT_PERP', positionSide: seite, sizeLong: 1, createdTime: auf, updatedTime: zu, amountShort: 110, amountLong: -100, ...extra })
const fill = (id, t, side, extra = {}) => ({ id, orderId: id, symbol: 'BTC_USDT_PERP', side, size: '1', price: '100', fee: '0.5', feeType: 'TRADING', timestamp: t, ...extra })
/** Attrappe: Fenster einschliesslich, höchstens `limit`, wahlweise auf- oder absteigend. */
const quelle = (alle, zeit, auf = false) => async ({ startTime, endTime, limit }) =>
    alle.filter((x) => zeit(x) >= startTime && zeit(x) <= endTime).sort((a, b) => (auf ? 1 : -1) * (zeit(a) - zeit(b))).slice(0, limit)
const fenster = (alle, auf) => holeFenster(quelle(alle, (x) => x.t, auf), { startTime: T, endTime: T + 1e9, id: (x) => x.id, zeit: (x) => x.t })

console.log('Blättern')
for (const n of [99, 100, 101, 250]) for (const auf of [false, true]) {
    const alle = Array.from({ length: n }, (_, i) => ({ id: i, t: T + (i > 97 && i < 103 ? 98 : i) * 1000 }))   // gleiche Zeitstempel an der Seitengrenze
    const r = await fenster(alle, auf)
    p(`${n} Einträge ${auf ? 'aufsteigend' : 'absteigend'}: alle genau einmal`, r.liste.length === n && r.vollstaendig, `${r.liste.length}, ${r.vollstaendig}`)
}
p('volle Seite mit lauter gleichen Zeitstempeln: als unvollständig gemeldet', (await fenster(Array.from({ length: 150 }, (_, i) => ({ id: i, t: T + 5 })))).vollstaendig === false)
const seiten = { undefined: { results: [1, 2], nextPageToken: 'a' }, a: { results: [3] } }
p('laufende Bots über zwei Seiten', (await alleBots(async (o) => ({ data: seiten[o.pageToken] }), 'running')).length === 3)
p('Antwort ohne Liste wirft', await alleBots(async () => ({ data: {} }), 'running').then(() => false, () => true))

console.log('Gebühren')
const summe = (positionen, fills) => [...ordneFills(positionen, fills).values()].reduce((s, x) => s + x.gebuehr, 0)
const a = pos('A', T, T + 60000), b = pos('B', T + 62000, T + 120000)
const fAB = [fill(1, T, 'BUY'), fill(2, T + 60000, 'SELL'), fill(3, T + 62000, 'BUY'), fill(4, T + 120000, 'SELL')]
for (const reihe of [[a, b], [b, a]]) {
    const m = ordneFills(reihe, fAB)
    p('zwei Positionen im Abstand von 2 s: je 1, zusammen 2', m.get('A').gebuehr === 1 && m.get('B').gebuehr === 1 && m.get('A').gedeckt && m.get('B').gedeckt, JSON.stringify([...m]))
}
const l = pos('L', T, T + 90000), s = pos('S', T + 10000, T + 60000, 'SHORT', { sizeLong: undefined, sizeShort: 1 })
const fLS = [fill(1, T, 'BUY'), fill(2, T + 10000, 'SELL'), fill(3, T + 60000, 'BUY'), fill(4, T + 90000, 'SELL')]
for (const reihe of [[l, s], [s, l]]) p('Long und Short gleichzeitig: zusammen 2 statt 3', summe(reihe, fLS) === 2 && [...ordneFills(reihe, fLS).values()].every((x) => x.gedeckt))
p('doppelt gelieferte Fill zählt einmal', summe([a], [fAB[0], fAB[0], fAB[1]]) === 1)
p('halbe Deckung ist nicht gedeckt', ordneFills([a], [fAB[0]]).get('A').gedeckt === false)

console.log('Ganzer Lauf')
const lauf = (alle, fills, jetzt) => holeFuturesHistorie(quelle(alle, (x) => x.updatedTime), typeof fills === 'function' ? fills : quelle(fills, (x) => x.timestamp), { startTime: T - 1000, endTime: T + 1e6, jetzt })
const wirft = async () => { throw new Error('502') }
const frisch = await lauf([a], wirft, T + 100000)
p('Fill-Abruf scheitert, frisch geschlossen: nicht gebucht, Stand bleibt stehen', frisch.eintraege.length === 0 && frisch.vollstaendig === false)
const alt = await lauf([a], wirft, T + 60000 + FILL_WARTEZEIT_MS + 1)
const np = normalizeFuturesHistoryPosition(alt.eintraege[0].position, alt.eintraege[0])
p('nach einem Tag gebucht, aber mit «Gebühr unbekannt»', alt.vollstaendig && np.gebuehrUnbekannt && pionexGeldfelder(np).gebuehrUnbekannt && np.fundingUnbekannt)
const gut = await lauf([a], fAB, T + 100000)
const ng = normalizeFuturesHistoryPosition(gut.eintraege[0].position, gut.eintraege[0])
p('mit Fills: netto 9, Gebühr 1, bekannt', ng.totalRealizedProfit === 9 && ng.totalFee === 1 && !pionexGeldfelder(ng).gebuehrUnbekannt)
const nullG = await lauf([a], [fill(1, T, 'BUY', { fee: '0' }), fill(2, T + 60000, 'SELL', { fee: '0' })], T + 100000)
p('echte Nullgebühr ist 0 und bekannt', nullG.eintraege[0].gebuehr === 0 && nullG.eintraege[0].gebuehrUnbekannt === false)
const viele = Array.from({ length: 150 }, (_, i) => fill(i, T + i * 300, i % 2 ? 'SELL' : 'BUY', { size: String(1 / 75), fee: '0.01' }))
p('150 Fills: Summe über alle', Math.abs((await lauf([a], viele, T + 100000)).eintraege[0].gebuehr - 1.5) < 1e-9)

console.log(`\n${ok} bestanden, ${fehl} fehlgeschlagen`)
process.exit(fehl ? 1 : 0)
