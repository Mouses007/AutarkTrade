/**
 * Selbsttest Zonenradar (shared/zonenradar.js): Lücken, Blöcke, gleiche Hochs/Tiefs,
 * Liquiditätsgriffe — von Hand gebaute Fälle plus „kein Blick nach vorn".
 *   node shared/__selftest-zonenradar.mjs
 */
import fs from 'node:fs'
import { zonenradar } from './zonenradar.js'

let bestanden = 0, fehlgeschlagen = 0
function check(name, ok, detail = '') {
    if (ok) { bestanden++; console.log(`  \x1b[32m✓\x1b[0m ${name}`) }
    else { fehlgeschlagen++; console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${detail}` : ''}`) }
}
const H = 3_600_000
const reihe = (rows) => rows.map(([o, h, l, c], i) => ({ t: i * H, o, h, l, c, v: 100 }))
// Ruhige Vorlaufkerzen, damit die ATR steht
const ruhe = (n, preis = 100) => Array.from({ length: n }, () => [preis, preis + 1, preis - 1, preis])

console.log('\nZonenradar')

{
    // Aufwärtslücke: Kerze 1 Hoch 101, Kerze 3 Tief 104 → Zone 101–104, danach kein Rückfall
    const k = reihe([...ruhe(20), [100, 101, 99, 100.5], [100.5, 106, 100.5, 105.5], [105.5, 108, 104, 107], [107, 109, 105, 108], [108, 110, 106, 109]])
    const r = zonenradar(k, { bloecke: false, gleich: false, griffe: false })
    const z = r.zonen.find((x) => x.art === 'luecke' && x.seite === 'long')
    check('Aufwärtslücke 101–104 erkannt, beginnt an Kerze 1', z && z.unten === 101 && z.oben === 104 && z.vonT === 20 * H && z.entstehT === 22 * H, JSON.stringify(z))
    check('…und gilt noch (bisT null)', z && z.bisT === null)
    // Schluss unter 101 → umgekehrt (Widerstand); danach Schluss über 104 → weg
    const k2 = reihe([...k.map((x) => [x.o, x.h, x.l, x.c]), [109, 109, 99, 100], [100, 103, 99.5, 102.5], [102.5, 106, 102, 105.5]])
    const r2 = zonenradar(k2, { bloecke: false, gleich: false, griffe: false, maxJeArt: 50 })
    const alle = r2.alleZonen.filter((x) => x.art === 'luecke' && x.vonT === 20 * H)
    check('Schluss unter der Lücke kehrt sie um, Schluss darüber beendet sie', alle.length === 1 && alle[0].umgekehrt && alle[0].bisT === 27 * H, JSON.stringify(alle))
    const ohne = zonenradar(k2, { bloecke: false, gleich: false, griffe: false, umkehren: false, maxJeArt: 50 }).alleZonen.find((x) => x.vonT === 20 * H)
    check('ohne Umkehren endet sie am ersten Schluss darunter', ohne && !ohne.umgekehrt && ohne.bisT === 25 * H, JSON.stringify(ohne))
    const klein = zonenradar(k, { bloecke: false, gleich: false, griffe: false, lueckeMinAtr: 5 })
    check('Mindesthöhe in ATR filtert kleine Lücken', !klein.zonen.some((x) => x.vonT === 20 * H))
}

{
    // Block: Swing-Hoch 105 (Pivot, L=2), danach fallende Kerze, dann Ausbruch über 105
    const k = reihe([...ruhe(20),
        [100, 102, 99, 101], [101, 105, 100, 104], [104, 104, 101, 102], [102, 103, 100, 101],
        [101, 102, 98, 99],              // letzte fallende Kerze vor dem Ausbruch → Block 98–102
        [99, 104, 99, 103.5], [103.5, 107, 103, 106.5],   // Schluss 106.5 > 105 → Bruch
        [106.5, 108, 105, 107]])
    const r = zonenradar(k, { luecken: false, gleich: false, griffe: false, swingLaenge: 2 })
    const b = r.zonen.find((x) => x.art === 'block' && x.seite === 'long')
    check('Aufwärtsblock = letzte fallende Kerze vor dem Bruch (98–102)', b && b.unten === 98 && b.oben === 102 && b.vonT === 24 * H && b.entstehT === 26 * H, JSON.stringify(r.zonen))
    const k2 = reihe([...k.map((x) => [x.o, x.h, x.l, x.c]), [107, 107, 96, 97]])
    const r2 = zonenradar(k2, { luecken: false, gleich: false, griffe: false, swingLaenge: 2, maxJeArt: 50 })
    const b2 = r2.alleZonen.find((x) => x.art === 'block' && x.vonT === 24 * H)
    check('Schluss unter dem Block macht ihn zum Breaker (Widerstand)', b2 && b2.umgekehrt && b2.seite === 'short' && b2.bisT === null, JSON.stringify(b2))
}

{
    // Gleiche Hochs 110 und 110.05, dazwischen tiefer; später ein Docht darüber → geholt
    const k = reihe([...ruhe(20),
        [100, 104, 99, 103], [103, 110, 102, 108], [108, 106, 103, 104], [104, 105, 101, 102], [102, 106, 101, 105],
        [105, 110.05, 104, 107], [107, 107, 103, 104], [104, 105, 101, 102], [102, 104, 100, 103]])
    const r = zonenradar(k, { luecken: false, bloecke: false, griffe: false, swingLaenge: 2, gleichAtr: 0.2 })
    const l = r.linien.find((x) => x.seite === 'oben')
    check('gleiche Hochs erkannt (Linie auf dem höheren, 110.05)', l && l.preis === 110.05 && !l.geholt, JSON.stringify(r.linien))
    const k2 = reihe([...k.map((x) => [x.o, x.h, x.l, x.c]), [103, 111, 102, 104]])
    const r2 = zonenradar(k2, { luecken: false, bloecke: false, griffe: true, swingLaenge: 2, gleichAtr: 0.2 })
    check('Docht darüber holt die Liquidität (Linie verschwindet)', !r2.linien.some((x) => x.seite === 'oben'))
    check('…und ist ein Liquiditätsgriff (Schluss zurück unter dem Hoch, langer Docht)',
        r2.marken.some((m) => m.seite === 'short' && m.t === 29 * H), JSON.stringify(r2.marken))
    const r3 = zonenradar(k2, { luecken: false, bloecke: false, swingLaenge: 2, griffDocht: 20 })
    check('Griff braucht das Docht-Körper-Verhältnis', !r3.marken.some((m) => m.t === 29 * H))
}

{
    // Kein Blick nach vorn: was bis Kerze n entstanden ist, sieht auf den ersten n Kerzen gleich aus
    const roh = JSON.parse(fs.readFileSync(new URL('../server/fixtures/chart-btc-4h-dreieck.json', import.meta.url), 'utf8')).kerzen
    const k = roh.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
    const voll = zonenradar(k, { maxJeArt: 1000 })
    const schluessel = (z) => `${z.art}|${z.vonT}|${z.oben}|${z.unten}`
    let ok = true, detail = ''
    for (const n of [60, 120, 200, 260]) {
        const teil = zonenradar(k.slice(0, n), { maxJeArt: 1000 })
        const letzte = k[n - 1].t
        const erwartet = voll.alleZonen.filter((z) => z.entstehT <= letzte).map(schluessel).sort().join()
        const ist = teil.alleZonen.map(schluessel).sort().join()
        if (erwartet !== ist) { ok = false; detail = `n=${n}` }
        if (teil.alleZonen.some((z) => z.entstehT > letzte)) { ok = false; detail = `Zukunft n=${n}` }
        const erwL = voll.alleLinien.filter((l) => l.entstehT <= letzte).map((l) => `${l.vonT}|${l.preis}`).sort().join()
        if (erwL !== teil.alleLinien.map((l) => `${l.vonT}|${l.preis}`).sort().join()) { ok = false; detail = `Linien n=${n}` }
    }
    check('kein Blick nach vorn (echte BTC-4h-Kerzen, vier Schnitte)', ok, detail)
    check('auf echten Kerzen entsteht von jeder Art etwas',
        ['luecke', 'block'].every((a) => voll.alleZonen.some((z) => z.art === a)) && voll.alleLinien.length > 0 && voll.marken.length > 0,
        `${voll.alleZonen.length} Zonen, ${voll.alleLinien.length} Linien, ${voll.marken.length} Griffe`)
    check('gezeigt werden höchstens maxJeArt gültige je Art und Rolle', (() => {
        const r = zonenradar(k, { maxJeArt: 2 })
        return ['luecke', 'block'].every((a) => ['long', 'short'].every((s) => r.zonen.filter((z) => z.art === a && z.seite === s).length <= 2))
            && r.zonen.every((z) => z.bisT === null)
    })())
}

console.log(`\n${bestanden} bestanden, ${fehlgeschlagen} fehlgeschlagen\n`)
process.exit(fehlgeschlagen ? 1 : 0)
