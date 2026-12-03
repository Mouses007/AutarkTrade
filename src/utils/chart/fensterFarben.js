/**
 * Farben je Punkt und Divergenz-Linien für die Indikator-Fenster — rein
 * (Selbsttest `src/utils/__selftest-fenster-farben.mjs`). Ziel: auf einen Blick
 * sehen, was die Tabelle (`fensterKennzahlen.js`) in Worten sagt.
 *
 * Jede Funktion liefert eine Reihe Farben gleicher Länge wie die Kerzen
 * (`null` = Grundfarbe der Serie). Das Register legt sie als `_farbe_<key>`
 * ab, `IndikatorZeichner.punkt` setzt sie je Punkt.
 *
 * Gerechnet wird je Kerze nur mit dem, was bis zu ihr bekannt war — eine
 * Farbe von gestern ändert sich nicht durch eine Kerze von heute.
 */
import { stufe as atrStufe, fundingStufe, rangProzent } from './fensterKennzahlen.js'

export const FARBE = {
    gruen: '#26a69a',
    rot: '#ef5350',
    grau: '#787b86',
    orange: '#ffb74d',
    blau: '#42a5f5',
    violett: '#ab47bc',
}
const alpha = (hex, a) => {
    const n = parseInt(hex.slice(1), 16)
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`
}

/** ADX: grau ohne Trend (< 20), sonst grün bei Käufer-, rot bei Verkäufer-Druck. */
export function adxFarben(adx, plus, minus) {
    return adx.map((v, i) => {
        if (!Number.isFinite(v) || !Number.isFinite(plus[i]) || !Number.isFinite(minus[i])) return null
        if (v < 20) return FARBE.grau
        return plus[i] >= minus[i] ? FARBE.gruen : FARBE.rot
    })
}

/**
 * ATR: Farbe nach Rang unter den letzten `fenster` Werten bis zu dieser Kerze —
 * ruhig blau, normal grau, erhöht orange, hoch rot.
 */
export function atrFarben(atrReihe, fenster = 200) {
    const FARBEN = { sehrRuhig: FARBE.blau, ruhig: FARBE.blau, normal: FARBE.grau, erhoeht: FARBE.orange, hoch: FARBE.rot }
    return atrReihe.map((v, i) => {
        if (!(v > 0)) return null
        const f = []
        for (let j = Math.max(0, i - fenster + 1); j <= i; j++) if (atrReihe[j] > 0) f.push(atrReihe[j])
        if (f.length < 20) return null
        return FARBEN[atrStufe(rangProzent(f, v))]
    })
}

/**
 * OBV: grün, wenn er über `n` Kerzen steigt, rot, wenn er fällt — und orange,
 * wo Kurs und OBV gegeneinander laufen (Verteilung/Akkumulation).
 */
export function obvFarben(kerzen, obvReihe, n = 20) {
    return obvReihe.map((v, i) => {
        if (i < n || !Number.isFinite(v) || !Number.isFinite(obvReihe[i - n])) return null
        const dObv = v - obvReihe[i - n]
        const dKurs = kerzen[i].c - kerzen[i - n].c
        const kursPct = kerzen[i - n].c > 0 ? (dKurs / kerzen[i - n].c) * 100 : 0
        if (Math.abs(kursPct) > 0.3 && Math.sign(dKurs) !== Math.sign(dObv) && dObv !== 0) return FARBE.orange
        return dObv >= 0 ? FARBE.gruen : FARBE.rot
    })
}

/** Volumen: Balken nach Kerzenrichtung, kräftig ab `stark` × Schnitt (Schnitt ohne die Kerze selbst). */
export function volumenFarben(kerzen, laenge = 20, stark = 2) {
    return kerzen.map((k, i) => {
        const hoch = k.c >= k.o
        if (i < laenge) return alpha(hoch ? FARBE.gruen : FARBE.rot, 0.35)
        let s = 0
        for (let j = i - laenge; j < i; j++) s += Number(kerzen[j].v) || 0
        const schnitt = s / laenge
        const kraeftig = schnitt > 0 && k.v >= stark * schnitt
        return alpha(hoch ? FARBE.gruen : FARBE.rot, kraeftig ? 0.95 : 0.35)
    })
}

/** Funding: normal gedämpft, erhöht orange, hoch rot, negativ violett. */
export function fundingFarben(hist) {
    const F = { normal: alpha(FARBE.gruen, 0.45), erhoeht: FARBE.orange, hoch: FARBE.rot, negativ: FARBE.violett }
    return hist.map((v) => (Number.isFinite(v) ? F[fundingStufe(v)] : null))
}

/** Long-Anteil: grün über 50, rot darunter, orange in Extremen (Rang ≥ 90 / ≤ 10 bis hierher). */
export function longAnteilFarben(werte, fenster = 200) {
    return werte.map((v, i) => {
        if (!Number.isFinite(v)) return null
        const f = []
        for (let j = Math.max(0, i - fenster + 1); j <= i; j++) if (Number.isFinite(werte[j])) f.push(werte[j])
        if (f.length >= 20) {
            const p = rangProzent(f, v)
            if (p >= 90 || p <= 10) return FARBE.orange
        }
        return v >= 50 ? FARBE.gruen : FARBE.rot
    })
}

// Die Rechnung liegt in `shared/` — der Server (Indikator-Alarme) nutzt dieselbe.
export { divergenzen, DIV_ARTEN } from '../../../shared/divergenzen.js'

/** Die gewählten Arten aus den Indikator-Parametern (`divRegulaer`/`divVersteckt`/`divUebertrieben`). */
export function divArtenAus(p) {
    return [p.divRegulaer !== false && 'regulaer', p.divVersteckt && 'versteckt', p.divUebertrieben && 'uebertrieben'].filter(Boolean)
}
