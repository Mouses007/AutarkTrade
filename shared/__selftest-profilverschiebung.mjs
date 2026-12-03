/**
 * Selbsttest Profilverschiebung (shared/profilverschiebung.js).
 *   node shared/__selftest-profilverschiebung.mjs
 */
import fs from 'node:fs'
import { profilverschiebung } from './profilverschiebung.js'

let bestanden = 0, fehlgeschlagen = 0
function check(name, ok, detail = '') {
    if (ok) { bestanden++; console.log(`  \x1b[32m✓\x1b[0m ${name}`) }
    else { fehlgeschlagen++; console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${detail}` : ''}`) }
}
const H = 3_600_000
console.log('\nProfilverschiebung')

{
    // Zickzack um 100 (Swings bei 104/96), dann ein Sprung: der Handel liegt danach um 112.
    const kurse = []
    for (let z = 0; z < 6; z++) for (const c of [100, 102, 104, 102, 100, 98, 96, 98]) kurse.push(c)
    for (const c of [100, 104, 108, 111, 112, 113, 112, 111, 112, 113, 112, 113, 112, 111, 112]) kurse.push(c)
    const k = kurse.map((c, i) => ({ t: i * H, o: c - 0.1, h: c + 0.5, l: c - 0.5, c, v: 100 }))
    const r = profilverschiebung(k, { swingLaenge: 2, minKerzen: 3 })
    const lang = r.signale.filter((s) => s.seite === 'long')
    const sprung = 48
    check('nach dem Sprung über den alten Wertbereich kommt ein Long-Signal', lang.some((s) => s.i >= sprung), JSON.stringify(r.signale.map((s) => [s.seite, s.i])))
    const s = lang.find((x) => x.i >= sprung)
    check('…der laufende POC liegt über der alten VAH, der Schluss auch', s && r.werte[s.i].laufPoc > s.vorher.vah && s.preis > s.vorher.vah)
    check('…Stop (Vorgabe POC) liegt unter dem Einstieg, am alten POC', s && s.stop < s.preis && Math.abs(s.stop - s.vorher.poc) < 1, JSON.stringify(s))
    const va = profilverschiebung(k, { swingLaenge: 2, minKerzen: 3, stopArt: 'va' }).signale.find((x) => x.i === s?.i)
    check('Stop-Art VA: unter der alten VAL', va && va.stop < s.vorher.val)
}

{
    const roh = JSON.parse(fs.readFileSync(new URL('../server/fixtures/chart-hbar-4h-flagge.json', import.meta.url), 'utf8')).kerzen
    const k = roh.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
    const voll = profilverschiebung(k)
    check('echte Kerzen: es gibt Signale auf beiden Seiten', voll.signale.some((s) => s.seite === 'long') && voll.signale.some((s) => s.seite === 'short'),
        `${voll.signale.length} Signale`)
    check('Stop immer auf der richtigen Seite', voll.signale.every((s) => (s.seite === 'long' ? s.stop < s.preis : s.stop > s.preis)))
    // Kein Blick nach vorn
    let ok = true, detail = ''
    for (const n of [100, 220, 333, 450]) {
        const teil = profilverschiebung(k.slice(0, n)).signale.map((s) => `${s.t}|${s.seite}|${s.stop}`).join()
        const erw = voll.signale.filter((s) => s.i < n).map((s) => `${s.t}|${s.seite}|${s.stop}`).join()
        if (teil !== erw) { ok = false; detail = `n=${n}` }
    }
    check('kein Blick nach vorn: Teilreihe = Anfang der vollen Reihe', ok, detail)
    // Abkürzung der Strategie: ab einem Index gerechnet, dieselben Signale ab dort
    const ab = 380
    const kurz = profilverschiebung(k, { pruefenAb: ab }).signale.filter((s) => s.i >= ab).map((s) => `${s.t}|${s.seite}`).join()
    check('pruefenAb liefert ab dort dieselben Signale', kurz === voll.signale.filter((s) => s.i >= ab).map((s) => `${s.t}|${s.seite}`).join())
    check('höchstens ein Signal je Abschnitt und Seite', (() => {
        const ges = new Set()
        for (const s of voll.signale) {
            const w = voll.werte[s.i]
            const key = `${w.poc}|${w.vah}|${s.seite}`
            if (ges.has(key)) return false
            ges.add(key)
        }
        return true
    })())
    check('Abschnitte und laufender Abschnitt sind da', voll.abschnitte.length > 5 && voll.laufend && voll.laufend.vah >= voll.laufend.val)
}

console.log(`\n${bestanden} bestanden, ${fehlgeschlagen} fehlgeschlagen\n`)
process.exit(fehlgeschlagen ? 1 : 0)
