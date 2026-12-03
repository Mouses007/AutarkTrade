/**
 * Selbsttest Strategie „Profilverschiebung": Kerze für Kerze (wie Backtest und Engine)
 * entstehen genau die Signale, die die volle Rechnung im Chart zeigt — die Abkürzung
 * über das Suchfenster verliert und verdoppelt nichts.
 *   node server/strategies/__selftest-profilverschiebung.mjs
 */
import fs from 'node:fs'
import strategie from './profilverschiebung.js'
import { profilverschiebung } from '../../shared/profilverschiebung.js'

let bestanden = 0, fehlgeschlagen = 0
function check(name, ok, detail = '') {
    if (ok) { bestanden++; console.log(`  \x1b[32m✓\x1b[0m ${name}`) }
    else { fehlgeschlagen++; console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${detail}` : ''}`) }
}
console.log('\nStrategie Profilverschiebung')

const roh = JSON.parse(fs.readFileSync(new URL('../fixtures/chart-hbar-4h-flagge.json', import.meta.url), 'utf8')).kerzen
const k = roh.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
const p = Object.fromEntries(strategie.params.map((d) => [d.key, d.default]))

function replay(params) {
    let offen = []
    const alle = []
    const bekannt = new Set()
    let id = 1
    for (let n = 60; n <= k.length; n++) {
        const { setups, events } = strategie.detect({ candles: k.slice(0, n), params, openSetups: offen, knownSetupKeys: [...bekannt] })
        for (const s of setups) {
            const x = { ...s, id: id++, erkanntT: k[n - 1].t }
            offen.push(x); alle.push(x); bekannt.add(`${s.direction}|${s.obCandleTime}`)
        }
        for (const ev of events) {
            const s = alle.find((x) => x.id === ev.id)
            Object.assign(s, ev)
            offen = offen.filter((x) => x.id !== ev.id)
        }
    }
    return alle
}

const alle = replay(p)
const vollAlle = profilverschiebung(k, { swingLaenge: p.swingLaenge, zeilen: p.zeilen, va: p.vaProzent, minKerzen: p.minKerzen, stopArt: p.stopArt }).signale
const voll = vollAlle.filter((s) => s.i >= 59)
// Ein Abschnitt, der schon VOR dem ersten Aufruf (60 Kerzen) gemeldet hat, meldet in der Strategie
// beim Start noch einmal — sie kennt die Zeit davor nicht (wie jeder Backtest an seinem Anfang).
const vorStart = new Set(vollAlle.filter((s) => s.i < 59).map((s) => `${s.seite}|${s.abschnittT}`))
const a = alle.filter((s) => !vorStart.has(`${s.direction}|${s.obCandleTime}`)).map((s) => `${s.direction}|${s.signalT}`).sort().join()
const b = voll.map((s) => `${s.seite}|${s.t}`).sort().join()
check('Kerze für Kerze = volle Rechnung (gleiche Signale, keins doppelt)', a === b && alle.length > 3, `${alle.length} vs ${voll.length}`)
check('Signal entsteht mit dem Schluss seiner Kerze', alle.every((s) => s.erkanntT === s.signalT))
const trig = alle.filter((s) => s.status === 'triggered')
check('Einstieg zur Eröffnung der Folgekerze', trig.length > 0 && trig.every((s) => s.triggeredAt === s.signalT + (k[1].t - k[0].t) && s.entryAtOpen === true),
    `${trig.length} ausgelöst`)
check('Ziel = Einstieg ± tpRR × Risiko', trig.every((s) => Math.abs(Math.abs(s.takeProfit - s.entry) - p.tpRR * Math.abs(s.entry - s.stopLoss)) < 1e-9))
const nurLong = replay({ ...p, direction: 'long' })
check('Richtung „nur Long" lässt nur Longs', nurLong.length > 0 && nurLong.every((s) => s.direction === 'long'))
const tw = replay({ ...p, trendWaechterFilter: true })
const twAus = tw.filter((s) => s.invalidReason === 'trend_guard_filter')
check('Trendwächter-Filter: dieselben Signale, die gegen den Wächter werden verworfen statt ausgelöst',
    tw.length === alle.length && twAus.length > 0 && twAus.every((s) => s.status === 'invalidated')
        && tw.filter((s) => s.status === 'triggered').length < alle.filter((s) => s.status === 'triggered').length,
    `${twAus.length} verworfen von ${tw.length}`)

console.log(`\n${bestanden} bestanden, ${fehlgeschlagen} fehlgeschlagen\n`)
process.exit(fehlgeschlagen ? 1 : 0)
