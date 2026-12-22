/**
 * Selbsttest: Teilziel, Funding nach Teilausstieg und Nachlauf über Kerzenlücken
 * (Gegenaudit S1, S2, A6, 06.1). Wegwerf-SQLite, kein Netz.
 *
 * Aufruf: node server/execution/__selftest-nachlauf-teilziel.mjs
 */
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'

const datei = path.join(os.tmpdir(), `at-nachlauf-${process.pid}.db`)
process.env.DB_FILE = datei
process.env.AT_DB_FILE = datei
const { initDb, getKnex } = await import('../database.js')
const { stepPaperPositions, zuPosition, ersteLuecke } = await import('./paper.js')
const { createPosition, stepCandle, closePosition, bucheTeilausstieg, fundingAnnahme } = await import('../fill-simulator.js')
const { fundingDerPosition } = await import('./zwischenstand.js')

let ok = 0, fehl = 0
const p = (name, bed, zusatz = '') => {
    if (bed) { ok++; console.log(`  ✓ ${name}`) } else { fehl++; console.error(`  ✗ ${name}${zusatz ? ' — ' + zusatz : ''}`) }
}
const nah = (a, b) => Math.abs(a - b) < 1e-9
const M = 60_000, H = 60 * M

console.log('Teilziel (S1, S2)')
const pos = (richtung, tp) => createPosition({
    setup: { id: 1, symbol: 'X', timeframe: '1h', direction: richtung, stopLoss: richtung === 'long' ? 90 : 110, takeProfit: tp },
    qty: 10, entryPrice: 100, entryTime: 0, leverage: 1, costs: {},
})
const spiel = (po, kerzen, opts) => {
    for (const k of kerzen) { const r = stepCandle(po, k, { costs: {}, ...opts }); if (r.exit) return closePosition(po, r.exit, {}) }
    return null
}
const weit = { t: H, o: 100, h: 121, l: 99, c: 120 }
p('Long, Teilziel 2 R hinter Ziel 1 R: 100 statt 150', nah(spiel(pos('long', 110), [weit], { partialTpR: 2, partialTpPct: 50 }).grossPnl, 100))
p('Short gespiegelt: 100', nah(spiel(pos('short', 90), [{ t: H, o: 100, h: 101, l: 79, c: 80 }], { partialTpR: 2, partialTpPct: 50 }).grossPnl, 100))
p('gleiche Preise: 100', nah(spiel(pos('long', 110), [weit], { partialTpR: 1, partialTpPct: 50 }).grossPnl, 100))
p('Teilziel vor dem Ziel unverändert: 50 + 100', nah(spiel(pos('long', 120), [weit], { partialTpR: 1, partialTpPct: 50 }).grossPnl, 150))
const s2 = spiel(pos('long', 0), [{ t: H, o: 100, h: 111, l: 99, c: 110 }, { t: 2 * H, o: 110, h: 110, l: 89, c: 90 }], { partialTpR: 1, partialTpPct: 100 })
p('100 % am Teilziel: sofort geschlossen, Grund tp, Zeit dieser Kerze, Brutto 100', s2.exitReason === 'tp' && s2.exitTime === H && nah(s2.grossPnl, 100), JSON.stringify(s2))
const leer = { ...pos('long', 0), qty: 0, partialDone: true, partialQty: 10, partialPrice: 110, partialGross: 100, partialTime: H }
p('Altbestand mit leerer Restmenge wird geschlossen, ohne doppelt zu buchen', nah(spiel(leer, [{ t: 5 * H, o: 1, h: 1, l: 1, c: 1 }], {}).grossPnl, 100))

console.log('Funding (A6)')
const halb = pos('long', 0)
bucheTeilausstieg(halb, 100, 50, {}, 12 * H)
const verlauf = [{ t: 8 * H, rate: 0.001, markPrice: 100 }, { t: 16 * H, rate: 0.001, markPrice: 100 }]
p('Verlauf: 8 h mit 10, 16 h mit 5 Stück = −1.50', nah(fundingDerPosition(verlauf, halb, 17 * H), -1.5), String(fundingDerPosition(verlauf, halb, 17 * H)))
p('Annahme 10 bp: −1.50', nah(fundingAnnahme(halb, 17 * H, 10), -1.5), String(fundingAnnahme(halb, 17 * H, 10)))
p('Altbestand ohne Zeitpunkt: volle Menge −2.00', nah(fundingDerPosition(verlauf, { ...halb, partialTime: 0 }, 17 * H), -2))
p('ohne Teilausstieg unverändert −2.00', nah(fundingDerPosition(verlauf, pos('long', 0), 17 * H), -2) && nah(fundingAnnahme(pos('long', 0), 17 * H, 10), -2))

console.log('Kerzenlücken (06.1)')
const k = (min, l = 99.5) => ({ t: min * M, o: 100, h: 100.5, l, c: 100, v: 1 })
p('ersteLuecke findet Anfang, Mitte, nichts', ersteLuecke([k(5)], M, M).bis === 5 * M && ersteLuecke([k(2), k(4)], M, M).von === 2 * M && ersteLuecke([k(2), k(3)], M, M) === null)
try {
    await initDb()
    const knex = getKnex()
    const instance = { id: 1, mode: 'paper', market: 'spot', strategyId: 'x', paramsVersion: 1 }
    const neu = (id, extra = {}) => knex('strategy_positions').insert({
        id, instanceId: 1, setupId: id, mode: 'paper', broker: 'paper', symbol: `T${id}`, timeframe: '1m',
        direction: 'long', qty: 10, initialQty: 10, entryPrice: 100, entryTime: M, stopLoss: 99, initialStopLoss: 99,
        takeProfit: 0, leverage: 1, notionalUsdt: 1000, marginUsdt: 1000, feeOpen: 0, clientOrderId: `n-${id}`,
        externalOrderId: '', maePrice: 100, mfePrice: 100, lastCandleTime: M, breakEvenDone: 0, status: 'open', ...extra,
    })
    const schritt = (id, candles, extra = {}) => stepPaperPositions({ instance, symbol: `T${id}`, timeframe: '1m', candles, costs: {}, ...extra })
    const stand = async (id) => knex('strategy_positions').where('id', id).first()

    await neu(1)
    await schritt(1, [k(2), k(4)])
    p('interne Lücke: Stand bleibt davor', Number((await stand(1)).lastCandleTime) === 2 * M)
    const nach = await schritt(1, [k(2), k(3, 98), k(4)])
    p('nachgelieferte Kerze bucht den Stop genau einmal bei 99', nach.length === 1 && nach[0].exitReason === 'sl' && nah(nach[0].exitPrice, 99) && (await schritt(1, [k(3, 98), k(4)])).length === 0)
    await neu(2)
    await schritt(2, [k(2000), k(2001)])
    p('Fenster beginnt nach der Lücke: kein Vorspulen', Number((await stand(2)).lastCandleTime) === M)
    const best = await schritt(2, [{ ...k(2000), o: 97, l: 96 }], { lueckeErlaubt: () => true })
    p('bestätigte Lücke blockiert nicht: Stop zur Eröffnung danach', best.length === 1 && nah(best[0].exitPrice, 97))
    await neu(3)
    await schritt(3, [{ ...k(2), h: 102 }], { partialTpR: 1, partialTpPct: 50 })
    p('Zeitpunkt des Teilausstiegs übersteht den Neustart', zuPosition(await stand(3)).partialTime === 2 * M && nah(Number((await stand(3)).qty), 5))
} finally {
    try { await getKnex().destroy() } catch { /* egal */ }
    for (const e of ['', '-wal', '-shm']) fs.rmSync(datei + e, { force: true })
}
console.log(`\n${ok} bestanden, ${fehl} fehlgeschlagen`)
process.exit(fehl ? 1 : 0)
