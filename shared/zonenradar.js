/**
 * Zonenradar — Preiszonen aus der Kerzenstruktur. Eigene Umsetzung allgemein bekannter
 * Price-Action-Begriffe (Fair Value Gap, Order Block, Breaker, Equal Highs/Lows,
 * Liquidity Sweep); kein fremder Code, nur die öffentlichen Definitionen.
 *
 *   Lücke        drei Kerzen, zwischen Kerze 1 und Kerze 3 bleibt Platz: aufwärts liegt das
 *                Tief von Kerze 3 über dem Hoch von Kerze 1 (Zone = dazwischen), abwärts
 *                umgekehrt. Mindesthöhe `lueckeMinAtr` × ATR(14). Die Zone beginnt an
 *                Kerze 1. Schliesst später eine Kerze jenseits der Zone (Aufwärtslücke:
 *                unter ihr Tief), ist sie aufgebraucht; mit `umkehren` lebt sie als
 *                umgekehrte Lücke mit der Gegenrolle weiter, bis eine Kerze wieder
 *                jenseits schliesst. `ungueltigDocht`: schon ein Docht genügt.
 *   Block        bricht ein Schluss über das letzte bestätigte Swing-Hoch (Pivot mit
 *                `swingLaenge` Kerzen zu beiden Seiten), ist die letzte fallende Kerze
 *                zwischen diesem Hoch und dem Ausbruch der Aufwärtsblock (ganze Spanne
 *                Tief–Hoch); ohne fallende Kerze die mit dem tiefsten Tief. Abwärts
 *                gespiegelt. Ein Schluss jenseits macht ihn ungültig; mit `breaker`
 *                wird er zum Breaker mit der Gegenrolle, bis wieder ein Schluss
 *                jenseits liegt.
 *   Gleich       zwei aufeinanderfolgende bestätigte Swing-Hochs (bzw. -Tiefs) liegen
 *                höchstens `gleichAtr` × ATR auseinander: dort liegt Liquidität. Die
 *                Linie gilt, bis ein Docht darüber (darunter) hinausgeht — dann „geholt".
 *   Griff        eine Kerze sticht mit dem Docht über ein noch nicht geholtes,
 *                bestätigtes Swing-Hoch, schliesst aber darunter (Tief gespiegelt), und
 *                der Docht jenseits ist mindestens `griffDocht` × so lang wie der Körper.
 *
 * Kein Blick nach vorn: ein Pivot gilt erst `swingLaenge` Kerzen später, jede Zone
 * entsteht an der Kerze, die sie vollständig macht (`entstehT`), und jede Änderung
 * hängt nur an Kerzen bis zu ihr. Rein, ohne Netz. Kerzen `{t,o,h,l,c}` aufsteigend,
 * nur geschlossene.
 */
import { atr } from './indicators.js'

export const ZONENRADAR_VORGABEN = {
    luecken: true,
    lueckeMinAtr: 0.1,
    umkehren: true,
    ungueltigDocht: false,
    bloecke: true,
    breaker: true,
    swingLaenge: 5,
    gleich: true,
    gleichAtr: 0.2,
    griffe: true,
    griffDocht: 1,
    maxJeArt: 6,
    maxHistorie: 1500,
}

function zahlAus(v, vorgabe) {
    const n = Number(v)
    return Number.isFinite(n) ? n : vorgabe
}

/** Bestätigte Pivots: Index i, bestätigt an i + L. */
function pivots(k, L, hoch) {
    const aus = []
    for (let i = L; i < k.length - L; i++) {
        const v = hoch ? k[i].h : k[i].l
        let ok = true
        for (let j = i - L; j <= i + L && ok; j++) {
            if (j !== i) ok = hoch ? k[j].h < v : k[j].l > v
        }
        if (ok) aus.push(i)
    }
    return aus
}

/**
 * Lebenslauf einer Zone mit Rollentausch. `seite` 'long' = Unterstützung (unten handeln),
 * 'short' = Widerstand. Geht ab Index `ab` durch die Kerzen.
 * @returns {{ seite, umgekehrt, endeI, beruehrtI }}
 */
function lebenslauf(k, z, ab, { umkehren, docht }) {
    let seite = z.seite, umgekehrt = false, beruehrtI = null
    for (let j = ab; j < k.length; j++) {
        const x = k[j]
        const unter = docht ? x.l < z.unten : x.c < z.unten
        const ueber = docht ? x.h > z.oben : x.c > z.oben
        if (seite === 'long' ? unter : ueber) {
            if (!umkehren || umgekehrt) return { seite, umgekehrt, endeI: j, beruehrtI }
            seite = seite === 'long' ? 'short' : 'long'
            umgekehrt = true
            beruehrtI = null
            continue
        }
        if (beruehrtI === null && x.l <= z.oben && x.h >= z.unten) beruehrtI = j
    }
    return { seite, umgekehrt, endeI: null, beruehrtI }
}

/**
 * @returns {{
 *   zonen: Array<{art:'luecke'|'block', seite:'long'|'short', umgekehrt:boolean, vonT, entstehT, bisT:number|null, oben, unten, beruehrt:boolean}>,
 *   linien: Array<{art:'gleich', seite:'oben'|'unten', vonT, bisT:number|null, preis, geholt:boolean}>,
 *   marken: Array<{art:'griff', seite:'long'|'short', t, preis}>
 * }}
 *   `bisT` = Kerze, an der die Zone endete; null = gilt noch (bis zum rechten Rand).
 *   `seite` ist die AKTUELLE Rolle (nach einem Rollentausch die Gegenrolle).
 */
export function zonenradar(kerzen, opt = {}) {
    const p = { ...ZONENRADAR_VORGABEN, ...opt }
    const k = (kerzen || []).slice(-Math.max(50, Math.round(zahlAus(p.maxHistorie, 1500))))
    const zonen = [], linien = [], marken = []
    if (k.length < 5) return { zonen, linien, marken }
    const a = atr(k, 14)
    const L = Math.max(1, Math.round(zahlAus(p.swingLaenge, 5)))
    const maxJe = Math.max(1, Math.round(zahlAus(p.maxJeArt, 6)))
    const lauf = { umkehren: false, docht: Boolean(p.ungueltigDocht) }
    // `neuAb` (Index): nur Zonen, die ab dieser Kerze entstehen — für die Strategie, die je Takt
    // nur die jüngsten braucht. Swings werden trotzdem über alle Kerzen bestimmt.
    const neuAb = Math.max(0, Math.round(zahlAus(p.neuAb, 0)))

    // ── Lücken ───────────────────────────────────────────────────────────
    if (p.luecken) {
        const min = Math.max(0, zahlAus(p.lueckeMinAtr, 0.1))
        for (let i = Math.max(2, neuAb); i < k.length; i++) {
            const atrW = a[i] ?? a[i - 1]
            const grenze = atrW != null ? min * atrW : 0
            const auf = k[i].l - k[i - 2].h
            const ab = k[i - 2].l - k[i].h
            let z = null
            if (auf > 0 && auf >= grenze) z = { seite: 'long', unten: k[i - 2].h, oben: k[i].l }
            else if (ab > 0 && ab >= grenze) z = { seite: 'short', unten: k[i].h, oben: k[i - 2].l }
            if (!z) continue
            const r = lebenslauf(k, z, i + 1, { ...lauf, umkehren: Boolean(p.umkehren) })
            zonen.push({ art: 'luecke', seite: r.seite, umgekehrt: r.umgekehrt, vonT: k[i - 2].t, entstehT: k[i].t,
                bisT: r.endeI == null ? null : k[r.endeI].t, oben: z.oben, unten: z.unten, beruehrt: r.beruehrtI != null })
        }
    }

    const hochs = pivots(k, L, true)
    const tiefs = pivots(k, L, false)

    // ── Blöcke ───────────────────────────────────────────────────────────
    if (p.bloecke) {
        for (const long of [true, false]) {
            const pv = long ? hochs : tiefs
            let n = 0                       // nächster noch nicht bestätigter Pivot
            let aktiv = -1                  // jüngster bestätigter, noch nicht gebrochener Swing
            for (let i = 0; i < k.length; i++) {
                while (n < pv.length && pv[n] + L <= i) { aktiv = pv[n]; n++ }
                if (aktiv < 0) continue
                const linie = long ? k[aktiv].h : k[aktiv].l
                if (long ? !(k[i].c > linie) : !(k[i].c < linie)) continue
                if (i < neuAb) { aktiv = -1; continue }
                // Gebrochen: letzte Gegenkerze zwischen Swing und Ausbruch
                let b = -1
                for (let j = i - 1; j >= aktiv; j--) {
                    if (long ? k[j].c < k[j].o : k[j].c > k[j].o) { b = j; break }
                }
                if (b < 0) {
                    b = aktiv
                    for (let j = aktiv; j < i; j++) if (long ? k[j].l < k[b].l : k[j].h > k[b].h) b = j
                }
                const z = { seite: long ? 'long' : 'short', unten: k[b].l, oben: k[b].h }
                if (z.oben > z.unten) {
                    const r = lebenslauf(k, z, i + 1, { ...lauf, umkehren: Boolean(p.breaker) })
                    zonen.push({ art: 'block', seite: r.seite, umgekehrt: r.umgekehrt, vonT: k[b].t, entstehT: k[i].t,
                        bisT: r.endeI == null ? null : k[r.endeI].t, oben: z.oben, unten: z.unten, beruehrt: r.beruehrtI != null })
                }
                aktiv = -1                  // ein Block je Swing
            }
        }
    }

    // ── Gleiche Hochs/Tiefs ──────────────────────────────────────────────
    if (p.gleich) {
        const tol = Math.max(0, zahlAus(p.gleichAtr, 0.1))
        for (const oben of [true, false]) {
            const pv = oben ? hochs : tiefs
            for (let n = 1; n < pv.length; n++) {
                const i0 = pv[n - 1], i1 = pv[n]
                const bestaetigt = i1 + L
                const atrW = a[bestaetigt] ?? a[i1]
                if (atrW == null) continue
                const p0 = oben ? k[i0].h : k[i0].l, p1 = oben ? k[i1].h : k[i1].l
                if (Math.abs(p1 - p0) > tol * atrW) continue
                const preis = oben ? Math.max(p0, p1) : Math.min(p0, p1)
                // Zwischen den beiden darf der Preis nicht schon darüber gewesen sein
                let sauber = true
                for (let j = i0 + 1; j < i1 && sauber; j++) sauber = oben ? k[j].h <= preis : k[j].l >= preis
                if (!sauber) continue
                let ende = null
                for (let j = bestaetigt + 1; j < k.length; j++) {
                    if (oben ? k[j].h > preis : k[j].l < preis) { ende = j; break }
                }
                linien.push({ art: 'gleich', seite: oben ? 'oben' : 'unten', vonT: k[i0].t, entstehT: k[bestaetigt].t,
                    bisT: ende == null ? null : k[ende].t, preis, geholt: ende != null })
            }
        }
    }

    // ── Liquiditätsgriffe ────────────────────────────────────────────────
    if (p.griffe) {
        const verh = Math.max(0, zahlAus(p.griffDocht, 1))
        for (const oben of [true, false]) {
            const pv = oben ? hochs : tiefs
            const offen = []                // bestätigte, noch nicht geholte Swings
            let n = 0
            for (let i = 0; i < k.length; i++) {
                while (n < pv.length && pv[n] + L <= i) { offen.push(pv[n]); n++ }
                const x = k[i]
                const koerper = Math.abs(x.c - x.o)
                for (let m = offen.length - 1; m >= 0; m--) {
                    const s = offen[m]
                    const preis = oben ? k[s].h : k[s].l
                    const sticht = oben ? x.h > preis : x.l < preis
                    if (!sticht) continue
                    offen.splice(m, 1)      // geholt — so oder so nur einmal
                    const zurueck = oben ? x.c < preis : x.c > preis
                    const docht = oben ? x.h - Math.max(x.o, x.c) : Math.min(x.o, x.c) - x.l
                    if (zurueck && docht >= verh * koerper) marken.push({ art: 'griff', seite: oben ? 'short' : 'long', t: x.t, preis: oben ? x.h : x.l, swingPreis: preis, swingT: k[s].t })
                }
            }
        }
        marken.sort((x, y) => x.t - y.t)
    }

    // Nur die jüngsten je Art und Rolle, gültige zuerst — sonst wird der Chart unlesbar.
    const begrenzt = []
    for (const art of ['luecke', 'block']) {
        for (const seite of ['long', 'short']) {
            const g = zonen.filter((z) => z.art === art && z.seite === seite && z.bisT == null).slice(-maxJe)
            begrenzt.push(...g)
        }
    }
    const lin = []
    for (const seite of ['oben', 'unten']) lin.push(...linien.filter((l) => l.seite === seite && !l.geholt).slice(-maxJe))
    return {
        zonen: begrenzt.sort((x, y) => x.vonT - y.vonT),
        linien: lin,
        marken: marken.slice(-maxJe * 4),
        alleZonen: zonen,
        alleLinien: linien,
    }
}
