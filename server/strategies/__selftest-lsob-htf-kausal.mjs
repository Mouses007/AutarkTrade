/**
 * Selbsttest: der HTF-Trendfilter von LSOB kennt nur, was beim Einstieg feststand.
 *
 *   node server/strategies/__selftest-lsob-htf-kausal.mjs
 *
 * Gegengutachten 07a / CL-07-1 (21.12.2026). Bis dahin galt EINE HTF-Lage je
 * detect()-Aufruf — die der jüngsten geschlossenen 4h — für jede geprüfte Kerze:
 *
 *  (a) Ein ruhendes Limit auf der 15m-Kerze 19:45–20:00 füllte oder nicht, je
 *      nachdem, wie die gleichzeitig endende 4h 16:00–20:00 schloss. Beim
 *      Füllen war dieser Schluss noch Zukunft.
 *  (b) Eine Berührung um 19:00 wurde unter der alten Lage (short) gesperrt,
 *      nach dem Wechsel um 20:00 mit der NEUEN Lage nochmals geprüft und
 *      rückwirkend ausgelöst. Der Backtest verwarf das als
 *      `zu_spaet_erkannt`, und die gültige Berührung um 20:45 wurde nie
 *      gehandelt.
 *
 * Rein synthetische, deterministische Kerzen; kein Netz, keine DB.
 */

import { runBacktest } from '../strategy-backtest.js'
import lsob from './lsob.js'

const M15 = 15 * 60e3
const H4 = 4 * 3600e3
const T0 = Date.UTC(2026, 0, 1)          // liegt auf einer 4h-Grenze
let bestanden = 0
let fehlgeschlagen = 0

function check(name, ok, detail) {
    if (ok) { bestanden++; console.log(`  \x1b[32m✓\x1b[0m ${name}`) }
    else { fehlgeschlagen++; console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${detail}` : ''}`) }
}
const uhr = (t) => new Date(t).toISOString().slice(11, 16)

/**
 * 15m-Reihe mit genau einem LSOB-Long: Pivot-Tief 99.0 bei `P`, Sweep auf
 * 98.5 mit Schluss 99.5 → Box 98.5–99.6, Limit an der Oberkante 99.6.
 * `beruehrungen`: Kerzen, die die Box antippen (Tief 99.5) und ausserhalb
 * schliessen (99.9) — weder Bruch noch zu tiefer Schluss.
 */
function reihe({ P, n, beruehrungen = [], extra = {} }) {
    const c = []
    for (let k = 0; k < n; k++) c.push({ t: T0 + k * M15, o: 100, h: 100.2, l: 99.8, c: 100, v: 1 })
    c[P] = { ...c[P], h: 100.1, l: 99.0, c: 99.9 }
    const S = P + 4
    c[S] = { ...c[S], o: 99.3, h: 99.6, l: 98.5, c: 99.5 }                 // Sweep
    c[S + 1] = { ...c[S + 1], o: 99.5, h: 100.0, l: 99.45, c: 99.9 }
    c[S + 2] = { ...c[S + 2], o: 99.9, h: 100.6, l: 99.85, c: 100.5 }
    c[S + 3] = { ...c[S + 3], o: 100.5, h: 101.6, l: 100.4, c: 101.4 }    // Impuls
    for (let k = S + 4; k < n; k++) c[k] = { ...c[k], o: 100.6, h: 100.9, l: 100.3, c: 100.6 }
    for (const b of beruehrungen) c[b] = { ...c[b], o: 100.3, h: 100.4, l: 99.5, c: 99.9 }
    for (const [i, k] of Object.entries(extra)) c[i] = { ...c[i], ...k }
    return c
}

/** 4h-Kerzen mit Schluss 100; `schluesse`: Schlusszeit → Schlusskurs. */
function htfReihe(bisT, schluesse) {
    const h = []
    for (let t = T0 - 300 * H4; t + H4 <= bisT + 20 * H4; t += H4) {
        const c = schluesse.get(t + H4) ?? 100
        h.push({ t, o: 100, h: Math.max(100, c) + 0.5, l: Math.min(100, c) - 0.5, c, v: 1 })
    }
    return h
}

const P = 340
/** Erste Kerze ab `ab`, deren SCHLUSS auf einer 4h-Grenze liegt. */
function grenzKerze(ab) {
    let i = ab
    while (((i + 1) * M15) % H4 !== 0) i++
    return i
}

const lauf = (candles, htfCandles, extra = {}) => runBacktest({
    strategyId: 'lsob',
    params: { htfTrendFilter: true, htfTimeframe: '4h', htfEmaPeriod: 50, ...extra },
    risk: { maintenanceMarginPct: 0.5 },
    symbol: 'TESTUSDT', timeframe: '15m', market: 'spot',
    fromTs: T0, toTs: candles[candles.length - 1].t + M15,
    candles, htfCandles, marketMeta: {}, fundingVerlauf: null, aktie: null,
})

// ── (a) Ruhendes Limit auf der Kerze, die mit der 4h schliesst ───────────
console.log('\n(a) Ruhendes Limit auf der 15m-Kerze, die gleichzeitig mit der 4h schliesst')
{
    const T = grenzKerze(P + 20)                     // 19:45–20:00
    const candles = reihe({ P, n: T + 60, beruehrungen: [T] })
    const grenze = T0 + (T + 1) * M15                // 20:00
    console.log(`  Berührung ${uhr(candles[T].t)}–${uhr(grenze)}, Box 98.5–99.6, Limit 99.6`)

    // Lage VOR 19:45 short (4h bis 16:00 schliesst 99), die 4h bis 20:00 variiert
    for (const schluss of [101, 99]) {
        const htf = htfReihe(grenze, new Map([[grenze - H4, 99], [grenze, schluss]]))
        const r = await lauf(candles, htf)
        const fill = r.trades.find((t) => t.entryTime === candles[T].t)
        check(`Lage vorher short, 4h bis 20:00 schliesst ${schluss}: kein Fill auf ${uhr(candles[T].t)}`,
            !fill && r.trades.length === 0,
            `Trades ${JSON.stringify(r.trades.map((t) => [uhr(t.entryTime), t.entryPrice]))}`)
        check(`… und kein zu_spaet_erkannt (Schluss ${schluss})`, !r.funnel.entrySkipped?.zu_spaet_erkannt,
            JSON.stringify(r.funnel.entrySkipped))
    }

    // Lage VOR 19:45 schon long (4h bis 16:00 schliesst 101) → beide füllen
    for (const schluss of [101, 99]) {
        const htf = htfReihe(grenze, new Map([[grenze - H4, 101], [grenze, schluss]]))
        const r = await lauf(candles, htf)
        const fill = r.trades.find((t) => t.entryTime === candles[T].t)
        check(`Lage vorher long, 4h bis 20:00 schliesst ${schluss}: Fill auf ${uhr(candles[T].t)} zu 99.6`,
            r.trades.length === 1 && fill && fill.entryPrice === 99.6,
            `Trades ${JSON.stringify(r.trades.map((t) => [uhr(t.entryTime), t.entryPrice]))}`)
    }

    // detect() direkt: Ergebnis darf nicht vom Schluss der gleichzeitig endenden 4h abhängen
    const p = {}
    for (const d of lsob.params) p[d.key] = d.default
    Object.assign(p, { htfTrendFilter: true, htfTimeframe: '4h', htfEmaPeriod: 50 })
    const vorher = lsob.detect({ candles: candles.slice(0, T), params: p, openSetups: [], knownSetupKeys: [],
        htfCandles: htfReihe(grenze, new Map([[grenze - H4, 99]])).filter((h) => h.t + H4 <= grenze - M15) })
    const setup = { ...vorher.setups[0], id: 1 }
    check('detect(): Setup vor der Berührung angelegt', Boolean(vorher.setups[0]))
    const ev = (schluss) => lsob.detect({
        candles: candles.slice(0, T + 1), params: p, openSetups: [setup], knownSetupKeys: [],
        htfCandles: htfReihe(grenze, new Map([[grenze - H4, 99], [grenze, schluss]])).filter((h) => h.t + H4 <= grenze),
    }).events.map((e) => `${e.status}@${e.candleTime}`).join(',')
    check('detect(): gleiche Ereignisse bei 4h-Schluss 101 und 99', ev(101) === ev(99), `${ev(101)} | ${ev(99)}`)
}

// ── (b) CL-07-1: gesperrte Berührung, Wechsel, gültige zweite Berührung ──
console.log('\n(b) Berührung 1 gesperrt, Lagewechsel um 20:00, Berührung 2 danach')
{
    const G = grenzKerze(P + 20)                     // 19:45–20:00
    const T1 = G - 3                                 // 19:00
    const T2 = G + 4                                 // 20:45
    const candles = reihe({ P, n: G + 60, beruehrungen: [T1, T2] })
    const wechsel = T0 + (G + 1) * M15
    const htf = htfReihe(wechsel, new Map([[wechsel - H4, 99], [wechsel, 101]]))
    console.log(`  Berührung 1 ${uhr(candles[T1].t)} (short), Wechsel ${uhr(wechsel)} (long), Berührung 2 ${uhr(candles[T2].t)}`)
    const r = await lauf(candles, htf)
    check(`Einstieg bei Berührung 2 (${uhr(candles[T2].t)}) zu 99.6`,
        r.trades.length === 1 && r.trades[0].entryTime === candles[T2].t && r.trades[0].entryPrice === 99.6,
        `Trades ${JSON.stringify(r.trades.map((t) => [uhr(t.entryTime), t.entryPrice]))}`)
    check('kein zu_spaet_erkannt', !r.funnel.entrySkipped?.zu_spaet_erkannt, JSON.stringify(r.funnel.entrySkipped))
    const s = r.setups.find((x) => x.direction === 'long')
    check('Setup triggered um 20:45', s?.status === 'triggered' && s.triggeredAt === candles[T2].t,
        `status ${s?.status}, triggeredAt ${s?.triggeredAt ? uhr(s.triggeredAt) : '-'}`)

    // Kontrolle ohne Filter: dann füllt schon Berührung 1
    const r0 = await lauf(candles, htf, { htfTrendFilter: false })
    check('Kontrolle ohne Filter: Einstieg bei Berührung 1',
        r0.trades.length === 1 && r0.trades[0].entryTime === candles[T1].t)
}

// ── (c) Einstieg zum Schluss darf die gleichzeitig schliessende 4h kennen ──
console.log('\n(c) direction_confirmed: Einstieg zum Schluss sieht die 4h, die mit der Kerze schliesst')
{
    const G = grenzKerze(P + 20)                     // 19:45–20:00, bullisch
    const candles = reihe({
        P, n: G + 60, beruehrungen: [G - 1],
        extra: { [G]: { o: 100.0, h: 100.5, l: 99.95, c: 100.4 } },
    })
    const grenze = T0 + (G + 1) * M15
    for (const [schluss, erwartet] of [[101, true], [99, false]]) {
        const htf = htfReihe(grenze, new Map([[grenze - H4, 99], [grenze, schluss]]))
        const r = await lauf(candles, htf, { entryMode: 'direction_confirmed' })
        const s = r.setups.find((x) => x.direction === 'long')
        const aufG = s?.status === 'triggered' && s.triggeredAt === candles[G].t
        check(`4h bis 20:00 schliesst ${schluss}: Auslösung zum Schluss ${uhr(grenze)} ${erwartet ? 'ja' : 'nein'}`,
            aufG === erwartet, `status ${s?.status}, triggeredAt ${s?.triggeredAt ? uhr(s.triggeredAt) : '-'}`)
    }
}

console.log(`\n${bestanden} bestanden, ${fehlgeschlagen} fehlgeschlagen`)
process.exit(fehlgeschlagen ? 1 : 0)
