/**
 * Selbsttest: HTF-Vorlauf des Robustheits-Vorrats (Audit 4.3.4, FUN-L4-002).
 *
 *   node server/__selftest-robustheit-vorrat.mjs
 *
 * Parameterstabilität, Matrix und Walk-forward laden die Daten eines Symbols
 * EINMAL (`ladeVorrat`) und schneiden jede Stufe daraus. Der HTF-Vorlauf kam
 * bis 31.10.2026 allein aus den Grundparametern: eine Stufe
 * `zonenFensterHtf: 1000` (Bedarf 1010 Tageskerzen) rechnete mit 290 Tagen
 * Vorlauf und lieferte andere Trades als der Einzel-Backtest derselben Werte.
 *
 * Geprüft wird hier der ganze Weg — `parameterStabilitaet` ohne vorgegebenen
 * Vorrat, also mit dem echten `ladeVorrat` — gegen `runBacktest` je Stufe mit
 * dem Vorlauf, den Labor und Papier hätten. `market-data.js` ist durch den
 * Lade-Haken `__engine-attrappen.mjs` ersetzt: Kerzen kommen aus einer
 * erfundenen, festen Reihe, kein Netz.
 *
 * Gegenprobe gemacht: mit dem Stand vor dem Fix weicht Stufe 1000 ab.
 */

import { register } from 'node:module'
register('./__engine-attrappen.mjs', import.meta.url)

let bestanden = 0
let fehler = 0
const pruefe = (name, bedingung, zusatz = '') => {
    if (bedingung) { bestanden++; console.log(`  \x1b[32m✓\x1b[0m ${name}`) }
    else { fehler++; console.log(`  \x1b[31m✗\x1b[0m ${name}${zusatz ? ' — ' + zusatz : ''}`) }
}

const H = 3600000
const TAG = 24 * H

// Fester Zufall (wie im Audit, Seed 2): 4h-Kerzen über mehrere Jahre, daraus
// Tageskerzen. Der Seed ist der, bei dem der Fehler ein scheinbares Plateau
// erzeugte (+1,06/+3,18 R gegen −1,14/−0,45 R im Einzellauf).
function zufall(s) {
    let a = s >>> 0
    return () => {
        a = (a + 0x9E3779B9) | 0
        let t = a ^ (a >>> 16); t = Math.imul(t, 0x21f0aaad); t ^= t >>> 15; t = Math.imul(t, 0x735a2d97); t ^= t >>> 15
        return (t >>> 0) / 4294967296
    }
}
function kerzen4h(von, bis, seed) {
    const r = zufall(seed)
    const out = []
    let p = 30000
    let drift = 0
    for (let t = von, i = 0; t < bis; t += 4 * H, i++) {
        if (i % 250 === 0) drift = (r() - 0.5) * 0.006
        const o = p
        p = p * Math.exp(drift + (r() - 0.5) * 0.03)
        out.push({ t, o, h: Math.max(o, p) * (1 + r() * 0.01), l: Math.min(o, p) * (1 - r() * 0.01), c: p, v: 100 + r() * 900 })
    }
    return out
}
function tage(k4) {
    const m = new Map()
    for (const k of k4) {
        const s = Math.floor(k.t / TAG) * TAG
        const b = m.get(s)
        if (!b) m.set(s, { ...k, t: s, n: 1 })
        else { b.h = Math.max(b.h, k.h); b.l = Math.min(b.l, k.l); b.c = k.c; b.v += k.v; b.n++ }
    }
    return [...m.values()].filter((b) => b.n === 6).map(({ n, ...b }) => b)
}

const von = Date.UTC(2024, 0, 1)
const bis = Date.UTC(2025, 6, 1)
const k4 = kerzen4h(Date.UTC(2019, 0, 1), bis, 2)
const k1d = tage(k4)
const reihe = { '4h': k4, '1d': k1d }
const abrufe = []
globalThis.__engineMarkt = {
    historie: async (symbol, tf, a, b) => {
        abrufe.push({ tf, ab: a })
        return (reihe[tf] || []).filter((k) => k.t >= a && k.t < b)
    },
    funding: async () => [],
    meta: {},
}

const { parameterStabilitaet } = await import('./robustness.js')
const { runBacktest } = await import('./strategy-backtest.js')
const { getStrategy, validateParams, htfBedarf } = await import('./strategies/index.js')

console.log('\nRobustheit — HTF-Vorlauf je Stufe\n')

const strat = getStrategy('set_and_forget')
const werte = [250, 600, 1000]
const basis = {
    strategyId: 'set_and_forget', symbol: 'TESTUSDT', timeframe: '4h', market: 'futures',
    fromTs: von, toTs: bis, params: {}, risk: { maintenanceMarginPct: 0.5 }, startEquity: 1000,
}
const st = await parameterStabilitaet(basis, 'zonenFensterHtf', werte)

const groessterBedarf = Math.max(...werte.map((w) => htfBedarf(strat, validateParams('set_and_forget', { zonenFensterHtf: w }).values)))
const htfAbruf = abrufe.find((a) => a.tf === '1d')
const ltfVorlauf = (strat.warmupCandles || 200) * 4 * H
pruefe('der Vorrat holt den HTF-Vorlauf der Stufe mit dem grössten Bedarf',
    htfAbruf && htfAbruf.ab <= von - ltfVorlauf - groessterBedarf * TAG,
    htfAbruf ? `ab ${new Date(htfAbruf.ab).toISOString().slice(0, 10)}, Bedarf ${groessterBedarf} Tage` : 'kein HTF-Abruf')

for (let i = 0; i < werte.length; i++) {
    const w = werte[i]
    const pS = validateParams('set_and_forget', { zonenFensterHtf: w }).values
    const ab = von - ltfVorlauf
    const htfAb = ab - htfBedarf(strat, pS) * TAG
    const einzel = await runBacktest({
        ...basis, params: { zonenFensterHtf: w }, fromTs: ab, toTs: bis,
        candles: k4.filter((k) => k.t >= ab && k.t < bis), marketMeta: {}, fundingVerlauf: [],
        htfCandles: k1d.filter((k) => k.t >= htfAb && k.t < bis),
    })
    const pt = st.punkte[i]
    pruefe(`Stufe ${w} (Bedarf ${htfBedarf(strat, pS)} Tage) rechnet wie der Einzel-Backtest`,
        pt && pt.trades === (einzel.stats.trades || 0)
        && Math.abs((pt.expectancyR || 0) - (einzel.stats.expectancyR || 0)) < 1e-9,
        `Robustheit ${pt?.trades} Tr / ${pt?.expectancyR?.toFixed(3)} R, Einzel ${einzel.stats.trades} Tr / ${(einzel.stats.expectancyR || 0).toFixed(3)} R`)
}

// ── Walk-forward: Grenzen, Abdeckung, Trades über die Grenze (Gegenaudit 10a, 10b, CL-10-1, 07b) ──
console.log('\nWalk-forward auf dem Vorrat\n')
{
    const { registerStrategy } = await import('./strategies/index.js')
    const { walkForward } = await import('./robustness.js')
    const Q = 15 * 60e3
    const W = Date.UTC(2025, 2, 3)
    const ende = W + 9 * TAG                              // 3 Fenster zu 3 Tagen
    const grenze = W + 6 * TAG                            // Ende von Prüfabschnitt 1
    // Long zum Schluss jeder 48. Kerze (Ziel wird nach einer Kerze erreicht); dazu einer 5 Kerzen vor der Grenze
    const signal = (t) => (t - W) % (48 * Q) === 0 || t === grenze - 5 * Q
    registerStrategy({
        id: 'test_wf', name: 'Test WF', version: 1, supportedTimeframes: ['15m'], warmupCandles: 50,
        params: [{ key: 'x', type: 'integer', default: 1, min: 1, max: 9, step: 1, group: 'entry' }], paramGroups: [{ key: 'entry' }],
        detect({ candles, openSetups }) {
            const k = candles[candles.length - 1]
            const b = { direction: 'long', entry: k.c, stopLoss: k.c * 0.995, takeProfit: k.c * 1.01 }
            const events = openSetups.map((x) => ({ id: x.id, status: 'triggered', triggeredAt: k.t, candleTime: k.t, ...b, entryTrigger: 'market', entryAtClose: true, confirmations: { entryAtClose: true } }))
            return { setups: signal(k.t + Q) ? [{ status: 'waiting_retest', obCandleTime: k.t, ...b }] : [], events, diagnostics: { rejections: [] } }
        },
    })
    // Ziel (+1 %) zwei Kerzen nach dem Einstieg, beim Grenz-Trade erst zwei Kerzen NACH der Grenze
    const hochBei = new Set()
    for (let t = W; t < ende; t += Q) if (signal(t)) hochBei.add(t === grenze - 5 * Q ? grenze + 2 * Q : t + 2 * Q)
    const alle = []
    for (let t = W - 60 * Q; t < ende; t += Q) alle.push({ t, o: 100, h: hochBei.has(t) ? 101.5 : 100.2, l: 99.8, c: 100, v: 1 })
    let geliefert = alle
    globalThis.__engineMarkt.historie = async (_s, tf, a, b) => (tf === '15m' ? geliefert.filter((k) => k.t >= a && k.t < b) : [])
    const wf = (extra = {}) => walkForward({ strategyId: 'test_wf', symbol: 'TESTUSDT', timeframe: '15m', market: 'futures', aktie: null,
        fromTs: W, toTs: ende, params: {}, risk: { maintenanceMarginPct: 0.5, cooldownMinutes: 0 }, startEquity: 1000, ...extra }, 'x', [1, 2], { fenster: 3, minTrades: 2 })

    const voll = await wf()
    const a1 = voll.abschnitte[0]
    pruefe('vollständige Daten: Auswahl stabil, nichts unvollständig', voll.auswahlUrteil === 'stabil' && voll.unvollstaendig === 0, JSON.stringify(voll.abschnitte))
    pruefe('Trade über die Grenze zählt in Prüfabschnitt 1', a1.ueberGrenze === 1 && a1.pruefTrades === voll.abschnitte[1].pruefTrades + 1, JSON.stringify(voll.abschnitte))
    const schief = await wf({ fromTs: W + 7 * 60e3 + 123, toTs: ende - 3 * 60e3 })
    pruefe('schiefe Grenzen liegen auf Kerzenbeginn', schief.abschnitte.every((a) => a.optVon % Q === 0 && a.pruefVon % Q === 0 && a.pruefBis % Q === 0))
    geliefert = alle.filter((k) => k.t < W + 7 * TAG)
    const kurz = await wf()
    pruefe('Kerzen enden mitten im letzten Prüfabschnitt: unvollständig, nicht stabil', kurz.unvollstaendig === 1 && kurz.auswahlUrteil === 'unvollstaendig' && !kurz.auswahlStabil)
    geliefert = alle
    const htfWeg = await parameterStabilitaet({ ...basis, params: { htfTrendFilter: true, htfTimeframe: '4h' }, strategyId: 'lsob', timeframe: '15m', fromTs: W, toTs: ende, aktie: null }, 'tpRR', [1, 2, 3])
    pruefe('Trendfilter verlangt, HTF-Kerzen fehlen: Punkt gilt nicht als Messung', htfWeg.punkte.every((x) => x.htfFehlt && x.datenOk === false), JSON.stringify(htfWeg.punkte?.[0]))
}

console.log(`\n${bestanden} bestanden, ${fehler} fehlgeschlagen\n`)
process.exit(fehler ? 1 : 0)
