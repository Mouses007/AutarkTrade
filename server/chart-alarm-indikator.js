/**
 * Indikator-Alarme des Chart-Arbeitsplatzes (RSI, MACD) — rein, ohne Netz und
 * Datenbank (Selbsttest: `server/__selftest-chart-alarm-indikator.mjs`).
 *
 * Ein Indikator-Alarm meldet, was auf der jüngsten geschlossenen Kerze passiert:
 *
 *   RSI   zone       der RSI fällt UNTER die untere Linie (überverkauft, Seite long)
 *                    oder steigt ÜBER die obere (überkauft, Seite short) — beim
 *                    Überqueren, nicht solange er jenseits bleibt
 *         divergenz  eine Divergenz zwischen Kurs und RSI ist mit dieser Kerze bestätigt
 *   MACD  kreuz      die MACD-Linie kreuzt die Signallinie (nach oben = long)
 *         null       die MACD-Linie kreuzt die Nulllinie
 *         divergenz  Divergenz zwischen Kurs und MACD-Linie (oder Histogramm)
 *   Trendwächter  wechsel  der Trend kippt mit dieser Kerze (aufwärts = long)
 *   Profilverschiebung  signal  „Versch. ▲/▼“ auf dieser Kerze (shared/profilverschiebung.js)
 *   Zonenradar  luecke   eine neue Lücke ist mit dieser Kerze entstanden (aufwärts = long)
 *               block    ein neuer Block ist mit dieser Kerze entstanden (Bruch des Swings)
 *               griff    Liquiditätsgriff auf dieser Kerze (über einem Hoch = short)
 *   Die drei neuen rechnen mit denselben Funktionen wie ihr Chart-Indikator und dessen
 *   Einstellungs-Schlüsseln (`laenge`/`mult`, `pv…`, `zr…`).
 *
 * Aufbau wie Momentum- und LSOB-Alarm: ein Symbol ODER Watchlists, mehrere
 * Zeiteinheiten, je Paar Symbol × Zeiteinheit; nur geschlossene Kerzen, nur die
 * jüngste, eine Kerze meldet einmal (`juengsteKerze`).
 *
 * Gerechnet wird mit denselben Funktionen wie im Chart (`shared/indicators.js`,
 * `shared/divergenzen.js`), auf dem Schlusskurs. Eine Divergenz gilt — wie im
 * Chart — erst `DIV_L` Kerzen nach ihrem zweiten Pivot; der Alarm kommt also mit
 * dieser Verzögerung, nie vorher (kein Blick in die Zukunft). Über
 * `INDIKATOR_KERZEN` Kerzen sind RSI und EMA eingeschwungen; ein Chart mit
 * längerer Historie zeigt in den hinteren Nachkommastellen dasselbe.
 */
import { rsi, macd } from '../shared/indicators.js'
import { divergenzen } from '../shared/divergenzen.js'
import { trendWaechter } from '../shared/indicators.js'
import { profilverschiebung } from '../shared/profilverschiebung.js'
import { zonenradar } from '../shared/zonenradar.js'
import { nurGeschlossene, juengsteKerze, MOMENTUM_ZEITEBENEN, TF_MS, tfText } from './chart-alarm-momentum.js'

export const INDIKATOR_ZEITEBENEN = MOMENTUM_ZEITEBENEN
export const INDIKATOR_EREIGNISSE = {
    rsi: ['zone', 'divergenz'], macd: ['kreuz', 'null', 'divergenz'],
    trendwaechter: ['wechsel'], profilverschiebung: ['signal'], zonenradar: ['luecke', 'block', 'griff'],
}
export const INDIKATOR_NAMEN = Object.keys(INDIKATOR_EREIGNISSE)
export const INDIKATOR_RICHTUNGEN = ['beide', 'long', 'short']
/** 500 Kerzen: Gewicht 5 bei Binance wie 1000, aber genug zum Einschwingen von RSI und EMA 26. */
export const INDIKATOR_KERZEN = 500
export const INDIKATOR_MIN_KERZEN = 60
/** Pivot-Breite der Divergenzen — dieselbe wie im Chart (`divergenzen`, Vorgabe). */
export const DIV_L = 5

const VORGABEN = {
    rsi: { laenge: 14, oben: 70, unten: 30 },
    macd: { schnell: 12, langsam: 26, signal: 9 },
    trendwaechter: { laenge: 10, mult: 3 },
    profilverschiebung: { pvSwing: 6, pvZeilen: 30, pvVa: 70, pvMinKerzen: 5 },
    zonenradar: { zrLueckeMinAtr: 0.1, zrSwing: 5, zrGriffDocht: 1 },
}
/** [min, max, ganzzahlig] */
const GRENZEN = {
    rsi: { laenge: [1, 200, true], oben: [50, 100], unten: [0, 50] },
    macd: { schnell: [1, 200, true], langsam: [1, 400, true], signal: [1, 100, true] },
    trendwaechter: { laenge: [2, 200, true], mult: [0.5, 10] },
    profilverschiebung: { pvSwing: [2, 50, true], pvZeilen: [5, 200, true], pvVa: [10, 99], pvMinKerzen: [2, 100, true] },
    zonenradar: { zrLueckeMinAtr: [0, 5], zrSwing: [1, 50, true], zrGriffDocht: [0, 10] },
}

/** Nur bekannte Einstellungen des Indikators, in ihren Grenzen; Vorgaben weglassen. */
export function indikatorParams(indikator, roh) {
    const aus = {}
    const g = GRENZEN[indikator]
    if (!g || !roh || typeof roh !== 'object') return aus
    for (const [k, [min, max, ganz]] of Object.entries(g)) {
        const n = Number(roh[k])
        if (roh[k] == null || roh[k] === '' || !Number.isFinite(n)) continue
        const v = Math.max(min, Math.min(max, ganz ? Math.round(n) : n))
        if (v !== VORGABEN[indikator][k]) aus[k] = v
    }
    if (indikator !== 'rsi' && indikator !== 'macd') return aus
    // Divergenz-Arten wie im Indikator: regulär ist die Vorgabe, die anderen kommen dazu
    if (roh.divVersteckt === true) aus.divVersteckt = true
    if (roh.divUebertrieben === true) aus.divUebertrieben = true
    if (roh.divRegulaer === false && (aus.divVersteckt || aus.divUebertrieben)) aus.divRegulaer = false
    if (indikator === 'macd' && roh.divBasis === 'hist') aus.divBasis = 'hist'
    return aus
}

const zahl = (x) => typeof x === 'number' && Number.isFinite(x)
const divArten = (p) => [p.divRegulaer !== false && 'regulaer', p.divVersteckt && 'versteckt', p.divUebertrieben && 'uebertrieben'].filter(Boolean)

/** Divergenzen, deren zweiter Pivot mit der letzten Kerze bestätigt ist. */
function neueDivergenzen(chart, werte, p, o = {}) {
    const n = chart.length
    return divergenzen(chart, werte, { ...o, L: DIV_L, arten: divArten(p) })
        .filter((d) => d.i2 === n - 1 - DIV_L)
        .map((d) => ({ typ: 'divergenz', seite: d.art === 'bullisch' ? 'long' : 'short', art: d.typ, wert: d.v2 }))
}

/**
 * Was zeigt die jüngste geschlossene Kerze? ALLE Ereignisse des Indikators —
 * `passtEreignis` wählt danach, was der Alarm hören will.
 * @param {Array} chart  geschlossene Kerzen {t,o,h,l,c} aufsteigend
 * @returns {Array<{typ, seite: 'long'|'short', wert?, grenze?, art?}>}
 */
export function indikatorEreignisse(chart, indikator, params = {}) {
    const n = chart?.length || 0
    if (n < 3 || !VORGABEN[indikator]) return []
    const p = { ...VORGABEN[indikator], ...params }
    const aus = []
    const letzteT = chart[n - 1].t
    if (indikator === 'trendwaechter') {
        const tw = trendWaechter(chart, { period: p.laenge, mult: p.mult })
        if (tw.wechsel[n - 1]) aus.push({ typ: 'wechsel', seite: tw.richtung[n - 1] === 1 ? 'long' : 'short', wert: tw.linie[n - 1] })
        return aus
    }
    if (indikator === 'profilverschiebung') {
        const r = profilverschiebung(chart, { swingLaenge: p.pvSwing, zeilen: p.pvZeilen, va: p.pvVa, minKerzen: p.pvMinKerzen, maxHistorie: n, pruefenAb: n - 1 })
        for (const s of r.signale) if (s.i === n - 1) aus.push({ typ: 'signal', seite: s.seite, wert: s.seite === 'long' ? s.vorher.vah : s.vorher.val })
        return aus
    }
    if (indikator === 'zonenradar') {
        const r = zonenradar(chart, { lueckeMinAtr: p.zrLueckeMinAtr, swingLaenge: p.zrSwing, griffDocht: p.zrGriffDocht, gleich: false, maxHistorie: n, maxJeArt: 1000 })
        // Neu entstanden: die Ursprungsrolle zählt (eine Lücke kann später schon umgekehrt sein — nicht an ihrer ersten Kerze)
        for (const z of r.alleZonen) {
            if (z.entstehT !== letzteT) continue
            aus.push({ typ: z.art === 'block' ? 'block' : 'luecke', seite: z.seite, oben: z.oben, unten: z.unten })
        }
        for (const m of r.marken) if (m.t === letzteT) aus.push({ typ: 'griff', seite: m.seite, wert: m.swingPreis })
        return aus
    }
    if (indikator === 'rsi') {
        const w = rsi(chart, p.laenge)
        const a = w[n - 2], b = w[n - 1]
        if (zahl(a) && zahl(b)) {
            if (a >= p.unten && b < p.unten) aus.push({ typ: 'zone', seite: 'long', wert: b, grenze: p.unten })
            if (a <= p.oben && b > p.oben) aus.push({ typ: 'zone', seite: 'short', wert: b, grenze: p.oben })
        }
        aus.push(...neueDivergenzen(chart, w, p))
    } else {
        const o = { fast: p.schnell, slow: p.langsam, signal: p.signal }
        const linie = macd(chart, { ...o, line: 'macd' })
        const hist = macd(chart, { ...o, line: 'hist' })
        const ha = hist[n - 2], hb = hist[n - 1]
        if (zahl(ha) && zahl(hb)) {
            if (ha <= 0 && hb > 0) aus.push({ typ: 'kreuz', seite: 'long', wert: linie[n - 1] })
            if (ha >= 0 && hb < 0) aus.push({ typ: 'kreuz', seite: 'short', wert: linie[n - 1] })
        }
        const la = linie[n - 2], lb = linie[n - 1]
        if (zahl(la) && zahl(lb)) {
            if (la <= 0 && lb > 0) aus.push({ typ: 'null', seite: 'long', wert: lb })
            if (la >= 0 && lb < 0) aus.push({ typ: 'null', seite: 'short', wert: lb })
        }
        // MACD skaliert mit dem Kurs: Mindestunterschied relativ, wie im Chart
        aus.push(...neueDivergenzen(chart, p.divBasis === 'hist' ? hist : linie, p, { minDiffRel: 0.05 }))
    }
    return aus
}

export function passtEreignis(bedingung, e) {
    const erlaubt = INDIKATOR_EREIGNISSE[bedingung?.indikator] || []
    const welche = erlaubt.includes(bedingung?.ereignis) ? bedingung.ereignis : erlaubt[0]
    if (welche !== e.typ) return false
    const r = bedingung?.richtung || 'beide'
    return r === 'beide' || r === e.seite
}

/**
 * Meldet das Paar auf seiner jüngsten geschlossenen Kerze?
 * @param {object} o.bedingung  { indikator, ereignis, richtung, params }
 * @param {object} o.kerzen     { [tf]: [...] }
 * @returns {{ ausloesen: boolean, grund?: string, kerzeT?: number, ereignisse?: Array, preis?: number }}
 */
export function pruefeIndikator({ bedingung, tf, kerzen, jetzt, gemeldetBis = 0, abMs = 0 }) {
    if (!TF_MS[tf] || !INDIKATOR_ZEITEBENEN.includes(tf)) return { ausloesen: false, grund: 'zeiteinheit' }
    const indikator = bedingung?.indikator
    if (!INDIKATOR_EREIGNISSE[indikator]) return { ausloesen: false, grund: 'indikator' }
    const chart = nurGeschlossene(kerzen?.[tf], tf, jetzt)
    const lage = juengsteKerze({ tf, chart, jetzt, gemeldetBis, abMs, minKerzen: INDIKATOR_MIN_KERZEN })
    if (lage.grund) return { ausloesen: false, ...lage }
    const letzte = lage.letzte
    const alle = indikatorEreignisse(chart, indikator, indikatorParams(indikator, bedingung?.params))
    const ereignisse = alle.filter((e) => passtEreignis(bedingung, e))
    if (!ereignisse.length) return { ausloesen: false, grund: alle.length ? 'passtNicht' : 'keinEreignis', kerzeT: letzte.t }
    return { ausloesen: true, kerzeT: letzte.t, ereignisse, preis: letzte.c }
}

const NAME = { rsi: 'RSI', macd: 'MACD', trendwaechter: 'Trendwächter', profilverschiebung: 'Profilverschiebung', zonenradar: 'Zonenradar' }
const DIV_ART = { regulaer: '', versteckt: 'versteckte ', uebertrieben: 'übertriebene ' }
const rund = (x) => (zahl(x) ? String(Math.round(x * 10) / 10) : '')
const rund4 = (x) => (zahl(x) ? String(Number(x.toPrecision(6))) : '')

/** „fällt unter 30 (28.4)" / „kreuzt die Signallinie nach oben" / „bullische Divergenz". */
export function ereignisText(e) {
    if (e.typ === 'zone') return e.seite === 'long' ? `fällt unter ${e.grenze} (${rund(e.wert)})` : `steigt über ${e.grenze} (${rund(e.wert)})`
    if (e.typ === 'kreuz') return `kreuzt die Signallinie nach ${e.seite === 'long' ? 'oben' : 'unten'}`
    if (e.typ === 'null') return `kreuzt die Nulllinie nach ${e.seite === 'long' ? 'oben' : 'unten'}`
    if (e.typ === 'wechsel') return `kippt ${e.seite === 'long' ? 'aufwärts' : 'abwärts'} (Linie ${rund4(e.wert)})`
    if (e.typ === 'signal') return `Verschiebung ${e.seite === 'long' ? 'aufwärts über die VAH' : 'abwärts unter die VAL'} ${rund4(e.wert)}`
    if (e.typ === 'luecke') return `neue Lücke ${e.seite === 'long' ? 'aufwärts' : 'abwärts'} ${rund4(e.unten)}–${rund4(e.oben)}`
    if (e.typ === 'block') return `neuer Block ${e.seite === 'long' ? 'aufwärts' : 'abwärts'} ${rund4(e.unten)}–${rund4(e.oben)}`
    if (e.typ === 'griff') return `Liquiditätsgriff ${e.seite === 'short' ? 'über' : 'unter'} ${rund4(e.wert)}`
    return `${DIV_ART[e.art] || ''}${e.seite === 'long' ? 'bullische' : 'bärische'} Divergenz`
}

/** Text einer (gebündelten) Auslösung — derselbe für Push, Handy, Mail und die Meldung im Browser. */
export function indikatorText(alarm, treffer, zahlText = String) {
    const name = NAME[alarm.bedingung?.indikator] || 'Indikator'
    const ort = (tr) => `${tr.symbol}${tr.markt === 'spot' ? ' Spot' : ''} ${tfText(tr.tf)}`
    const was = (tr) => tr.ereignisse.map(ereignisText).join(', ')
    const zeile = (tr) => `${ort(tr)}: ${name} ${was(tr)} — Kurs ${zahlText(tr.preis)}`
    const titel = treffer.length === 1 ? `${name} ${ort(treffer[0])}: ${was(treffer[0])}` : `${name}: ${treffer.length} Signale`
    const text = `${treffer.map(zeile).join('\n')}${alarm.notiz ? `\n${alarm.notiz}` : ''}`
    return { titel, text }
}
