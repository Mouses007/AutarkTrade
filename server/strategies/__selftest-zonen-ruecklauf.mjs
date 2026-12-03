/**
 * Selbsttest Strategie „Zonen-Rücklauf": Kerze für Kerze (wie Backtest und Engine) entsteht
 * je frischer Zone des Zonenradars genau ein Setup, das Limit liegt an der nahen Kante, der
 * Stop hinter der fernen, und gefüllt wird nur, was die Kante wirklich berührt.
 *   node server/strategies/__selftest-zonen-ruecklauf.mjs
 */
import fs from 'node:fs'
import strategie from './zonen_ruecklauf.js'
import { zonenradar } from '../../shared/zonenradar.js'
import { atr } from './indicators.js'

let bestanden = 0, fehlgeschlagen = 0
function check(name, ok, detail = '') {
    if (ok) { bestanden++; console.log(`  \x1b[32m✓\x1b[0m ${name}`) }
    else { fehlgeschlagen++; console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${detail}` : ''}`) }
}
console.log('\nStrategie Zonen-Rücklauf')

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
const a = atr(k, 14)
const idx = new Map(k.map((x, i) => [x.t, i]))
const voll = zonenradar(k, { umkehren: false, breaker: false, gleich: false, griffe: false, lueckeMinAtr: 0, maxJeArt: 100000, maxHistorie: 100000 })
    .alleZonen.filter((z) => idx.get(z.entstehT) >= 59 && (z.oben - z.unten) >= p.minHoeheAtr * a[idx.get(z.entstehT)])
const schl = (d, t) => `${d}|${t}`
const erwartet = [...new Set(voll.map((z) => schl(z.seite, z.vonT)))].sort().join()
check('je frischer Zone (über der Mindesthöhe) genau ein Setup', alle.map((s) => schl(s.direction, s.obCandleTime)).sort().join() === erwartet && alle.length > 3,
    `${alle.length} Setups, ${voll.length} Zonen`)
check('Setup entsteht mit der Kerze, die die Zone vollständig macht', alle.every((s) => s.erkanntT === s.sweepCandleTime))
check('Limit an der nahen Kante, Stop hinter der fernen', alle.every((s) => (s.direction === 'long'
    ? s.entry === s.obHigh && s.stopLoss < s.obLow : s.entry === s.obLow && s.stopLoss > s.obHigh)))
const trig = alle.filter((s) => s.status === 'triggered')
check('ausgelöst nur auf einer Kerze, die das Limit berührt, und erst nach der Entstehung', trig.length > 0 && trig.every((s) => {
    const kk = k[idx.get(s.triggeredAt)]
    return s.triggeredAt > s.erkanntT && (s.direction === 'long' ? kk.l <= s.entry : kk.h >= s.entry)
}), `${trig.length} ausgelöst`)
check('vor dem Auslösen hat keine Kerze das Limit berührt (erste Berührung zählt)', trig.every((s) => {
    for (let j = idx.get(s.erkanntT) + 1; j < idx.get(s.triggeredAt); j++) if (s.direction === 'long' ? k[j].l <= s.entry : k[j].h >= s.entry) return false
    return true
}))
const abgel = alle.filter((s) => s.status === 'expired')
check('nicht gefüllte verfallen nach maxWarteKerzen', abgel.every((s) => s.invalidReason === 'limit_expired'))
const nurL = replay({ ...p, zonenArt: 'luecke' })
check('„nur Lücken" lässt nur Lücken', nurL.length > 0 && nurL.every((s) => s.confirmations.zone === 'luecke'))
const flach = replay({ ...p, minHoeheAtr: 3 })
check('Mindesthöhe filtert', flach.length < alle.length)

console.log(`\n${bestanden} bestanden, ${fehlgeschlagen} fehlgeschlagen\n`)
process.exit(fehlgeschlagen ? 1 : 0)
