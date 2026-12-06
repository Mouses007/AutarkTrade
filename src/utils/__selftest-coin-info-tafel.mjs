/**
 * Coin-Info-Tafel im Chart (`src/utils/chart/coinInfoTafel.js`): Kurztext und
 * die gemessenen Einschätzungspunkte.
 */
import { kurzText, einschaetzung, extremwert } from './chart/coinInfoTafel.js'

let n = 0
function pruefe(bed, text) {
    n++
    if (!bed) { console.error('FEHLER:', text); process.exit(1) }
}
const ids = (p) => p.map((x) => x.id)
const JETZT = Date.UTC(2026, 11, 6)
const TAG = 86_400_000

// Kurztext
pruefe(kurzText('Kurz.') === 'Kurz.', 'kurzer Text bleibt')
const lang = 'Bitcoin is the first decentralized cryptocurrency. It was created in 2009 by Satoshi Nakamoto. ' + 'More words here. '.repeat(20)
const k = kurzText(lang, 105)
pruefe(k === 'Bitcoin is the first decentralized cryptocurrency. It was created in 2009 by Satoshi Nakamoto.', 'ganze Sätze bis zur Grenze: ' + k)
const einSatz = 'word '.repeat(100)
const k2 = kurzText(einSatz, 100)
pruefe(k2.endsWith(' …') && k2.length <= 102, 'ein zu langer Satz wird an der Wortgrenze gekürzt')
pruefe(kurzText('', 100) === '' && kurzText(null) === '', 'leer bleibt leer')

// Einschätzung: rote Warnsignale zuerst
const info = {
    marketCapRang: 50, genesis: JETZT - 8 * 365 * TAG,
    markt: { preisUsd: 10, athUsd: 200, marktkapUsd: 1e9, fdvUsd: 1e9, umsatz24hUsd: 1e8 },
}
const p1 = einschaetzung(info, { warnungen: { delisting: 1, recht: 2 } }, { jetzt: JETZT })
pruefe(p1[0].id === 'warnRot' && p1[0].werte.n === 1, 'rote Warnsignale stehen vorne, gelbe dann nicht')
pruefe(ids(p1).includes('verwaesserungKeine'), 'FDV = Marktkap → keine Verwässerung')
pruefe(ids(p1).includes('handelRege'), '10 % Umsatz/Marktkap → reger Handel')
pruefe(ids(p1).includes('athWeit'), '95 % unter Allzeithoch')
pruefe(p1.length === 5, 'höchstens fünf Punkte')

// Gelb allein, hohe Verwässerung, dünner Handel, junger Coin
const p2 = einschaetzung({
    marketCapRang: 1500, genesis: JETZT - 60 * TAG,
    markt: { preisUsd: 1, athUsd: 1.05, marktkapUsd: 1e7, fdvUsd: 1e8, umsatz24hUsd: 5e4 },
}, { warnungen: { recht: 1 } }, { jetzt: JETZT, max: 10 })
pruefe(ids(p2).join(',') === 'warnGelb,verwaesserungHoch,handelDuenn,athNah,rangKlein,jung', 'Reihenfolge und Auswahl: ' + ids(p2).join(','))
pruefe(p2.find((x) => x.id === 'verwaesserungHoch').werte.pct === 90, '90 % noch nicht im Umlauf')

// Ohne Daten: keine erfundenen Punkte
pruefe(einschaetzung(null, null).length === 0, 'ohne Daten keine Punkte')
pruefe(einschaetzung({ markt: {} }, { warnungen: {} }).length === 0, 'leere Daten: keine Punkte')

// Extremwerte
const e = extremwert(50, 100, JETZT)
pruefe(e.wert === 100 && Math.round(e.abstandPct) === -50 && e.am === JETZT, 'Allzeithoch mit Abstand')
pruefe(extremwert(50, null, JETZT) === null, 'unbekannter Extremwert → null')
pruefe(extremwert(null, 100, null).abstandPct === null, 'ohne Kurs kein Abstand')

console.log(`${n} ok, 0 Fehler`)
