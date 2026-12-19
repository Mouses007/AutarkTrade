/**
 * Selbsttest für `footprint-luecken.js`: Lücken in der Trade-Aufzeichnung
 * erkennen (auch mitten in der Stunde), nachgeladene aggTrades umformen und
 * mischen, und dass nur reife Stunden vorgemerkt werden. Ohne Netz, ohne DB.
 *
 *   node server/__selftest-footprint-luecken.mjs
 */
import zlib from 'zlib'
import {
    abschnitteDerStunde, lueckenDerStunde, verbindeAbschnitte, alsEvents, mischeTrades,
    istReif, vormerken, warteschlangeStand, leereWarteschlange, STUNDE, LUECKE_MS, REIFE_MS,
} from './footprint-luecken.js'
import { baueFootprint, pruefeFootprintAnfrage, leereCache } from './chart-footprint.js'

let bestanden = 0, fehlgeschlagen = 0
const fehler = []
function check(name, ok, info = '') {
    if (ok) { bestanden++; console.log(`  ✓ ${name}`) } else { fehlgeschlagen++; fehler.push(name); console.log(`  ✗ ${name} ${info}`) }
}
const J = JSON.stringify
const h = Date.UTC(2026, 11, 19, 8)
// Ein Trade je Sekunde, ausser in den angegebenen Fenstern
const trades = (ohne = []) => {
    const aus = []
    for (let t = h + 500; t < h + STUNDE; t += 1000) if (!ohne.some(([a, b]) => t >= a && t < b)) aus.push([t, 100, 1, t % 2])
    return aus
}

console.log('\nAbschnitte und Lücken einer Stunde\n')
{
    const voll = abschnitteDerStunde(h, trades())
    check('lückenlose Stunde = ein Abschnitt von Rand zu Rand', J(voll) === J([[h, h + STUNDE]]), J(voll))
    check('lückenlose Stunde hat keine Lücke', lueckenDerStunde(h, voll).length === 0)
    const mitte = abschnitteDerStunde(h, trades([[h + 600_000, h + 900_000]]))
    check('Lücke mitten in der Stunde trennt zwei Abschnitte', mitte.length === 2 && mitte[0][0] === h && mitte[1][1] === h + STUNDE, J(mitte))
    const l = lueckenDerStunde(h, mitte)
    check('…und wird als Lücke gemeldet', l.length === 1 && l[0][0] < h + 600_000 && l[0][1] >= h + 900_000, J(l))
    const kurz = abschnitteDerStunde(h, trades([[h + 600_000, h + 600_000 + LUECKE_MS - 2000]]))
    check(`Pause unter ${LUECKE_MS / 1000} s ist keine Lücke`, kurz.length === 1, J(kurz))
    const spaet = abschnitteDerStunde(h, trades([[h, h + 1_200_000]]))
    check('Aufzeichnung beginnt spät: Abschnitt ab dem ersten Trade', spaet.length === 1 && spaet[0][0] >= h + 1_200_000, J(spaet))
    check('…Lücke vom Stundenbeginn', J(lueckenDerStunde(h, spaet)) === J([[h, spaet[0][0]]]))
    const frueh = abschnitteDerStunde(h, trades([[h + 3_000_000, h + STUNDE]]))
    check('Aufzeichnung endet früh: Lücke bis Stundenende', J(lueckenDerStunde(h, frueh)) === J([[frueh[0][1], h + STUNDE]]))
    check('geprüfte Stunde zählt ganz', J(abschnitteDerStunde(h, [], { geprueft: true })) === J([[h, h + STUNDE]]))
    check('leere Stunde: keine Abschnitte, ganze Stunde Lücke', abschnitteDerStunde(h, []).length === 0 && J(lueckenDerStunde(h, [])) === J([[h, h + STUNDE]]))
    check('Abschnitte verbinden über Stundengrenze', J(verbindeAbschnitte([[h + STUNDE, h + 2 * STUNDE], [h, h + STUNDE]])) === J([[h, h + 2 * STUNDE]]))
}

console.log('\nNachgeladene aggTrades\n')
{
    const ev = alsEvents([{ a: 1, p: '100.5', q: '0.2', T: h + 1, m: true }, { a: 2, p: '100.6', q: '0.1', T: h + 2, m: false }, { a: 3, p: 'x', q: '1', T: h + 3 }, { a: 4, p: '1', q: '0', T: h + 4 }])
    check('Seite wie im Stream (m=true → Verkäufer aggressiv = 0), Unzahlen fallen weg', J(ev) === J([[h + 1, 100.5, 0.2, 0], [h + 2, 100.6, 0.1, 1]]), J(ev))
    const { alle, neu } = mischeTrades([[h + 2, 100.6, 0.1, 1], [h + 5, 1, 1, 1]], ev)
    check('Mischen: doppelte fallen weg, aufsteigend', neu === 1 && J(alle.map((e) => e[0])) === J([h + 1, h + 2, h + 5]), J(alle))
}

console.log('\nVormerken nur reifer Stunden\n')
{
    leereWarteschlange()
    check('laufende Stunde ist nicht reif', !istReif(h, h + STUNDE + REIFE_MS - 1))
    check('fünf Minuten nach Stundenende reif', istReif(h, h + STUNDE + REIFE_MS))
    check('unreife Stunde wird nicht vorgemerkt', vormerken('BTCUSDT', 'futures', h, [[h, h + 60_001]], h + STUNDE) === false && warteschlangeStand().anzahl === 0)
    check('ohne Lücken nichts vorgemerkt', vormerken('BTCUSDT', 'futures', h, [], h + 3 * STUNDE) === false)
    check('unbekannter Markt nicht vorgemerkt', vormerken('BTCUSDT', 'coinm', h, [[h, h + STUNDE]], h + 3 * STUNDE) === false)
}

console.log('\nFootprint-Antwort mit Lücke mitten in der Stunde\n')
{
    leereCache()
    const ev = trades([[h + 600_000, h + 900_000]])
    const quelle = {
        nachladen: false,
        stunden: async () => [{ h, geprueft: false }, { h: h + STUNDE, geprueft: true }],
        nutzlast: async (liste) => new Map(liste.map((x) => [x, zlib.gzipSync(Buffer.from(J(x === h ? ev : [])))])),
    }
    const jetzt = h + 3 * STUNDE
    const a = pruefeFootprintAnfrage({ symbol: 'BTCUSDT', interval: '15m', stufe: 10, von: h, bis: jetzt }, jetzt)
    const r = await baueFootprint(a, quelle, jetzt)
    check('abschnitte trennen an der Lücke, geprüfte Folgestunde zählt ganz', r.abschnitte.length === 2 && r.abschnitte[0][0] === h && r.abschnitte[1][1] === h + 2 * STUNDE, J(r.abschnitte))
    leereCache()
}

console.log(`\n${bestanden} bestanden, ${fehlgeschlagen} fehlgeschlagen`)
if (fehlgeschlagen) { console.log('Fehler:', fehler.join(', ')); process.exit(1) }
