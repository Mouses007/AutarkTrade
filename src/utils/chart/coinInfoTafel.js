/**
 * Coin-Info-Tafel im Chart (Seitenleiste „Coin Info", 06.12.2026): die
 * wichtigsten Stammdaten des offenen Coins auf einen Blick. Rein — keine
 * Abrufe. Daten kommen aus `/api/coin-radar/coin-info` (CoinGecko, 24 h
 * Vorrat) und `/api/coin-radar/ansicht/lage` (Warnsignale, gespeicherte
 * KI-Recherche), dieselben Quellen wie die Coin-Ansicht im Coin-Radar.
 *
 * Die „Einschätzung" sind gemessene Eigenschaften in kurzen Sätzen
 * (Verwässerung, Handelsintensität, Abstand zum Allzeithoch, Alter, Rang,
 * Warnsignale) — keine Prognose, keine Empfehlung. Jeder Punkt trägt einen
 * i18n-Schlüssel `chart.coinInfo.punkt.<id>` und einen Ton (gut/warn/schlecht/neutral).
 */
import { abstandZu, alterMonate, verwaesserung } from '../coinAnsicht.js'

const positiv = (x) => { const n = Number(x); return Number.isFinite(n) && n > 0 ? n : null }

/**
 * Die ersten ganzen Sätze einer Beschreibung bis `max` Zeichen. Ein einzelner
 * zu langer Satz wird an einer Wortgrenze gekürzt und bekommt „…".
 */
export function kurzText(text, max = 240) {
    const s = String(text || '').replace(/\s+/g, ' ').trim()
    if (s.length <= max) return s
    // Satzende: Punkt/!/? gefolgt von Leerzeichen und Grossbuchstabe (nicht bei „z. B." oder „v2.0")
    const saetze = s.match(/[^.!?]+[.!?]+(?=\s+[A-ZÄÖÜ]|$)/g) || []
    let aus = ''
    for (const satz of saetze) {
        if ((aus + satz).trim().length > max) break
        aus += satz
    }
    aus = aus.trim()
    if (aus.length >= 40) return aus
    const schnitt = s.slice(0, max)
    const wort = schnitt.lastIndexOf(' ')
    return (wort > max * 0.6 ? schnitt.slice(0, wort) : schnitt).replace(/[,;:\s]+$/, '') + ' …'
}

/**
 * Kurze, gemessene Einschätzungspunkte. Höchstens `max`, die wichtigsten zuerst
 * (Warnsignale vor allem anderen).
 *
 * @param {object|null} info  `info` aus `/api/coin-radar/coin-info`
 * @param {object|null} lage  Antwort von `/api/coin-radar/ansicht/lage`
 * @param {object} [opt]      `jetzt`, `max`, `ersterTag` (erster Handelstag, wenn CoinGecko kein Genesis-Datum kennt)
 * @returns {Array<{id:string, ton:'gut'|'warn'|'schlecht'|'neutral', werte:object}>}
 */
export function einschaetzung(info, lage, { jetzt = Date.now(), max = 5, ersterTag = null } = {}) {
    const punkte = []
    const m = info?.markt || {}

    // Warnsignale aus den Meldungen eines Jahres (rot = Sicherheit/Delisting/Tokenzweck)
    const w = lage?.warnungen || {}
    const rot = (w.sicherheit || 0) + (w.delisting || 0) + (w.tokenZweck || 0)
    const gelb = (w.recht || 0) + (w.angebot || 0)
    if (rot > 0) punkte.push({ id: 'warnRot', ton: 'schlecht', werte: { n: rot } })
    else if (gelb > 0) punkte.push({ id: 'warnGelb', ton: 'warn', werte: { n: gelb } })

    const v = verwaesserung(m.marktkapUsd, m.fdvUsd)
    if (v?.stufe === 'hoch') punkte.push({ id: 'verwaesserungHoch', ton: 'schlecht', werte: { pct: Math.round(v.offenPct) } })
    else if (v?.stufe === 'mittel') punkte.push({ id: 'verwaesserungMittel', ton: 'warn', werte: { pct: Math.round(v.offenPct) } })
    else if (v?.stufe === 'keine') punkte.push({ id: 'verwaesserungKeine', ton: 'gut', werte: {} })

    const kap = positiv(m.marktkapUsd), ums = positiv(m.umsatz24hUsd)
    if (kap !== null && ums !== null) {
        const pct = (ums / kap) * 100
        if (pct >= 50) punkte.push({ id: 'handelHeiss', ton: 'warn', werte: { pct: Math.round(pct) } })
        else if (pct >= 8) punkte.push({ id: 'handelRege', ton: 'gut', werte: { pct: Math.round(pct) } })
        else if (pct < 1) punkte.push({ id: 'handelDuenn', ton: 'warn', werte: { pct: pct.toFixed(1) } })
    }

    const ath = abstandZu(m.preisUsd, m.athUsd)
    if (ath !== null && ath <= -90) punkte.push({ id: 'athWeit', ton: 'schlecht', werte: { pct: Math.round(-ath) } })
    else if (ath !== null && ath >= -10) punkte.push({ id: 'athNah', ton: 'gut', werte: { pct: Math.round(-ath) } })

    const rang = Number(info?.marketCapRang)
    if (Number.isFinite(rang) && rang > 0 && rang <= 100) punkte.push({ id: 'rangTop', ton: 'gut', werte: { rang } })
    else if (Number.isFinite(rang) && rang > 1000) punkte.push({ id: 'rangKlein', ton: 'warn', werte: { rang } })

    const monate = alterMonate(info?.genesis ?? ersterTag ?? null, jetzt)
    if (monate !== null && monate < 6) punkte.push({ id: 'jung', ton: 'warn', werte: { n: monate } })
    else if (monate !== null && monate >= 60) punkte.push({ id: 'etabliert', ton: 'gut', werte: { n: Math.floor(monate / 12) } })

    return punkte.slice(0, max)
}

/** Allzeithoch/-tief als Zeile: Wert, Datum, Abstand des Kurses in % (null, wenn unbekannt). */
export function extremwert(preis, wert, am) {
    const w = positiv(wert)
    if (w === null) return null
    return { wert: w, am: positiv(am), abstandPct: abstandZu(preis, w) }
}
