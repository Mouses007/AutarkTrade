/**
 * Profilverschiebung — wandert der Wert des Marktes von einem Swing zum nächsten?
 *
 * Eigene Umsetzung einer allgemein bekannten Volumenprofil-Idee (Value Area eines
 * Abschnitts, Point of Control, „Value Migration"); kein fremder Code.
 *
 *   Swings     bestätigte Pivots mit `swingLaenge` Kerzen zu beiden Seiten, abwechselnd
 *              Hoch und Tief (zwei gleiche hintereinander: das extremere gilt). Ein Pivot
 *              ist erst `swingLaenge` Kerzen später bekannt.
 *   Abschnitt  die Kerzen von einem Swing zum nächsten. Sein Volumenprofil
 *              (`shared/volumenprofil.js`, `zeilen` Zeilen, Value Area `va`) liefert POC,
 *              VAH und VAL.
 *   Laufend    die Kerzen vom letzten bekannten Swing bis jetzt — ihr Profil wächst mit.
 *   Signal     Long, sobald der POC des laufenden Abschnitts ÜBER der VAH des vorigen
 *              liegt (der Markt handelt jetzt mehrheitlich über dem alten Wertbereich) und
 *              die Kerze über dieser VAH schliesst; Short gespiegelt unter der VAL. Erst ab
 *              `minKerzen` Kerzen im laufenden Abschnitt, ein Signal je Abschnitt und Seite.
 *   Stop       `stopArt`: 'poc' = POC des vorigen Abschnitts, 'va' = die gegenüberliegende
 *              Kante der vorigen Value Area (Long: VAL), 'atr' = `stopAtr` × ATR(14) vom
 *              Schluss; jeweils mit `stopPufferAtr` × ATR Abstand.
 *
 * Jede Aussage an Kerze i hängt nur an Kerzen bis i. Rein, ohne Netz. Kerzen
 * `{t,o,h,l,c,v}` aufsteigend, nur geschlossene.
 */
import { atr } from './indicators.js'
import { volumenprofil } from './volumenprofil.js'

export const PROFIL_VORGABEN = {
    swingLaenge: 6,
    zeilen: 30,
    va: 70,                 // Prozent
    minKerzen: 5,
    stopArt: 'poc',
    stopAtr: 1.5,
    stopPufferAtr: 0.1,
    maxHistorie: 3000,
}

const zahl = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d)

/**
 * @returns {{
 *   abschnitte: Array<{ vonT, bisT, poc, vah, val }>,
 *   laufend: { vonT, poc, vah, val } | null,
 *   signale: Array<{ seite:'long'|'short', i, t, preis, stop, vorher: { poc, vah, val } }>,
 *   werte: Array<{ poc, vah, val, laufPoc } | null>   // je Kerze: voriger Abschnitt + laufender POC
 * }}
 */
export function profilverschiebung(kerzen, opt = {}) {
    const p = { ...PROFIL_VORGABEN, ...opt }
    const k = (kerzen || []).slice(-Math.max(100, Math.round(zahl(p.maxHistorie, 3000))))
    const n = k.length
    const leer = { abschnitte: [], laufend: null, signale: [], werte: new Array(n).fill(null) }
    if (n < 20) return leer
    const L = Math.max(2, Math.round(zahl(p.swingLaenge, 6)))
    const zeilen = Math.max(5, Math.round(zahl(p.zeilen, 30)))
    const va = Math.min(0.99, Math.max(0.1, zahl(p.va, 70) / 100))
    const minK = Math.max(2, Math.round(zahl(p.minKerzen, 5)))
    const a = atr(k, 14)

    const profil = (von, bis) => volumenprofil(k.slice(von, bis + 1), { zeilen, va })
    const abschnitte = []
    const cache = new Map()
    const abschnittVon = (s0, s1) => {
        const key = `${s0.i}|${s1.i}`
        if (!cache.has(key)) {
            const pr = profil(s0.i, s1.i)
            cache.set(key, pr ? { vonT: k[s0.i].t, bisT: k[s1.i].t, poc: pr.poc, vah: pr.vah, val: pr.val } : null)
        }
        return cache.get(key)
    }

    const signale = []
    const werte = new Array(n).fill(null)
    // `opt.pruefenAb` (Index): die Strategie braucht nur die jüngsten Kerzen. Ab dem Swing,
    // an dem der dort laufende Abschnitt beginnt, wird gerechnet; davor nur die Swing-Folge.
    // `opt.strengAb`: wirklich erst ab `pruefenAb` — ein früheres Signal desselben Abschnitts
    // kennt der Aufrufer dann selbst (die Strategie über den Setup-Schlüssel je Abschnitt).
    const pruefenAb = Math.max(0, Math.min(n, Math.round(zahl(p.pruefenAb, 0))))
    let startAb = 0
    if (pruefenAb > 0) {
        const f = folgeBis(k, L, pruefenAb)
        startAb = f.length ? f[f.length - 1].i : 0
    }
    let gemeldet = { key: null, long: false, short: false }
    for (let i = 0; i < n; i++) {
        // Die Swings, wie sie an Kerze i bekannt waren (ein späteres, extremeres Swing
        // gleicher Art darf ein früheres erst ab seiner Bestätigung ersetzen).
        const bisher = folgeBis(k, L, i)
        if (bisher.length < 2) continue
        const s1 = bisher[bisher.length - 1], s0 = bisher[bisher.length - 2]
        // Vor `pruefenAb` nichts rechnen — ausser im Abschnitt, der dort noch läuft:
        // sonst ginge verloren, dass er schon gemeldet hat.
        if (i < pruefenAb && (p.strengAb || s1.i < startAb)) continue
        const vor = abschnittVon(s0, s1)
        if (!vor) continue
        const anzahl = i - s1.i + 1
        const lauf = anzahl >= 2 ? profil(s1.i, i) : null
        werte[i] = { poc: vor.poc, vah: vor.vah, val: vor.val, laufPoc: lauf ? lauf.poc : null }
        const key = `${s0.i}|${s1.i}`
        if (gemeldet.key !== key) gemeldet = { key, long: false, short: false }
        if (!lauf || anzahl < minK) continue
        const atrW = a[i]
        if (atrW == null) continue
        const puffer = zahl(p.stopPufferAtr, 0.1) * atrW
        const c = k[i].c
        if (!gemeldet.long && lauf.poc > vor.vah && c > vor.vah) {
            const stop = p.stopArt === 'va' ? vor.val - puffer : p.stopArt === 'atr' ? c - zahl(p.stopAtr, 1.5) * atrW : vor.poc - puffer
            // Nur ein ausgegebenes Signal zählt als gemeldet (sonst sperrte ein Signal mit
            // unbrauchbarem Stop den Abschnitt — die Strategie sähe das nicht).
            if (stop < c) {
                gemeldet.long = true
                signale.push({ seite: 'long', i, t: k[i].t, abschnittT: k[s1.i].t, preis: c, stop, vorher: { poc: vor.poc, vah: vor.vah, val: vor.val } })
            }
        }
        if (!gemeldet.short && lauf.poc < vor.val && c < vor.val) {
            const stop = p.stopArt === 'va' ? vor.vah + puffer : p.stopArt === 'atr' ? c + zahl(p.stopAtr, 1.5) * atrW : vor.poc + puffer
            // Nur ein ausgegebenes Signal zählt als gemeldet (sonst sperrte ein Signal mit
            // unbrauchbarem Stop den Abschnitt — die Strategie sähe das nicht).
            if (stop > c) {
                gemeldet.short = true
                signale.push({ seite: 'short', i, t: k[i].t, abschnittT: k[s1.i].t, preis: c, stop, vorher: { poc: vor.poc, vah: vor.vah, val: vor.val } })
            }
        }
    }

    // Abgeschlossene Abschnitte und der laufende (Stand: letzte Kerze)
    const ende = folgeBis(k, L, n - 1)
    for (let m = 1; m < ende.length; m++) {
        const s = abschnittVon(ende[m - 1], ende[m])
        if (s) abschnitte.push(s)
    }
    let laufend = null
    if (ende.length) {
        const s = ende[ende.length - 1]
        const pr = n - s.i >= 2 ? profil(s.i, n - 1) : null
        if (pr) laufend = { vonT: k[s.i].t, poc: pr.poc, vah: pr.vah, val: pr.val }
    }
    return { abschnitte, laufend, signale, werte }
}

/**
 * Die Swing-Folge, wie sie an Kerze i bekannt war: nur Pivots mit Bestätigung ≤ i,
 * abwechselnd. Schnell über die Rohfolge: `swingFolge` auf allen Kerzen kann ein
 * Swing durch ein späteres, extremeres gleicher Art ersetzt haben — das darf an
 * Kerze i noch nicht gelten.
 */
const folgeCache = new WeakMap()
function folgeBis(k, L, i) {
    let c = folgeCache.get(k)
    if (!c || c.L !== L) {
        // Alle Roh-Pivots einmal, nach Bestätigung sortiert
        const roh = []
        for (let x = L; x < k.length - L; x++) {
            let hoch = true, tief = true
            for (let j = x - L; j <= x + L && (hoch || tief); j++) {
                if (j === x) continue
                if (!(k[j].h < k[x].h)) hoch = false
                if (!(k[j].l > k[x].l)) tief = false
            }
            if (hoch) roh.push({ i: x, hoch: true, bestaetigtI: x + L })
            if (tief) roh.push({ i: x, hoch: false, bestaetigtI: x + L })
        }
        c = { L, roh, stand: [], bisI: -1, zeiger: 0 }
        folgeCache.set(k, c)
    }
    // Inkrementell fortschreiben (Aufrufe kommen mit steigendem i); sonst neu ab Anfang.
    if (i < c.bisI) { c.stand = []; c.zeiger = 0; c.bisI = -1 }
    while (c.zeiger < c.roh.length && c.roh[c.zeiger].bestaetigtI <= i) {
        const s = c.roh[c.zeiger++]
        const letzte = c.stand[c.stand.length - 1]
        if (letzte && letzte.hoch === s.hoch) {
            const extremer = s.hoch ? k[s.i].h > k[letzte.i].h : k[s.i].l < k[letzte.i].l
            if (extremer) c.stand[c.stand.length - 1] = s
            continue
        }
        if (letzte && letzte.i === s.i) continue
        c.stand.push(s)
    }
    c.bisI = i
    return c.stand
}
