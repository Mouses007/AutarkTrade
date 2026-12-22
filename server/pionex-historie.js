/**
 * Vollständigkeit der Pionex-Abrufe — rein, die Abrufe kommen als Funktion herein.
 *
 * Gegenaudit O4, O5, 03.1, CL-03-3: Die Historie las genau eine Seite (100), Fills
 * ebenso, laufende Bots auch nur die erste. Und Fills wurden nach Symbol und Zeitfenster
 * verteilt: zwei Positionen im Abstand von 2 s oder Long und Short gleichzeitig bekamen
 * dieselbe Gebühr doppelt. Ohne Fills stand eine Gebühr von 0 da, als wäre sie gemessen.
 */
import { journalSymbol } from './pionex-symbole.js'

const z = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : null }
const ms = (v) => parseInt(v ?? 0) || 0
const MAX_SEITEN = 30

/**
 * Alle Einträge eines Zeitfensters. Eine volle Seite heisst: da ist noch mehr. Weiter geht
 * es am Rand der Seite — nach hinten oder vorn, je nachdem, wie die Antwort sortiert ist.
 * Der Rand gehört dazu (gleiche Zeitstempel), Doppelte fallen über die Kennung weg.
 *
 * @param {(p: {startTime, endTime, limit}) => Promise<object[]>} hole
 * @returns {Promise<{liste: object[], vollstaendig: boolean}>}
 */
export async function holeFenster(hole, { startTime, endTime, limit = 100, id, zeit, maxSeiten = MAX_SEITEN }) {
    const alle = new Map()
    let von = startTime, bis = endTime
    for (let seite = 0; seite < maxSeiten; seite++) {
        const liste = await hole({ startTime: von, endTime: bis, limit })
        if (!Array.isArray(liste)) throw new Error('Pionex: Antwort ohne Liste')
        const vorher = alle.size
        for (const x of liste) alle.set(String(id(x)), x)
        if (liste.length < limit) return { liste: [...alle.values()], vollstaendig: true }
        const zeiten = liste.map(zeit).filter((t) => t > 0)
        // Volle Seite ohne neuen Eintrag: lauter gleiche Zeitstempel am Rand — mehr gibt die Abfrage nicht her
        if (!zeiten.length || alle.size === vorher) return { liste: [...alle.values()], vollstaendig: false }
        const aufsteigend = zeit(liste[0]) < zeit(liste[liste.length - 1])
        if (aufsteigend) von = Math.max(...zeiten); else bis = Math.min(...zeiten)
    }
    return { liste: [...alle.values()], vollstaendig: false }
}

/** Alle Bot-Aufträge eines Status über `nextPageToken`. Wirft, wenn die Kette nicht zu Ende kommt. */
export async function alleBots(hole, status, { limit = null, maxSeiten = MAX_SEITEN } = {}) {
    let alle = [], token = null
    for (let seite = 0; seite < maxSeiten; seite++) {
        const r = await hole({ status, ...(limit ? { limit } : {}), ...(token ? { pageToken: token } : {}) })
        const liste = r?.data?.results
        if (!Array.isArray(liste)) throw new Error('Pionex: Antwort ohne Bot-Liste')
        alle = alle.concat(liste)
        const weiter = r.data.nextPageToken
        if (!weiter || !liste.length) return alle
        if (weiter === token) break
        token = weiter
    }
    throw new Error('Pionex: Bot-Liste unvollständig (zu viele Seiten)')
}

const richtung = (p) => (String(p.positionSide || p.side || '').toUpperCase() === 'SHORT' ? 'SHORT' : 'LONG')
const groesse = (p) => Math.abs(z(p.sizeShort ?? p.sizeLong ?? p.netSize) ?? 0)
const TOLERANZ_MS = 3000

/**
 * Jede Fill genau EINER Position zuordnen: gleiches Symbol, im Zeitfenster (±3 s), auf der
 * Seite noch Menge offen (Long eröffnet mit BUY und schliesst mit SELL, Short umgekehrt).
 * Bei mehreren gewinnt die, in deren Fenster die Fill wirklich liegt, dann die zeitlich
 * nächste passende Kante. Nennt die Fill eine `positionSide`, muss sie stimmen.
 *
 * @returns {Map<string, {gebuehr: number, gedeckt: boolean}>} positionId → Gebühr; `gedeckt`
 *          = die Fills erklären die ganze Menge. Sonst ist die Gebühr unbekannt, nicht klein.
 */
export function ordneFills(positionen, fills) {
    const stand = positionen.map((p) => ({
        id: String(p.positionId ?? p.id ?? ''), symbol: journalSymbol(p.symbol), seite: richtung(p),
        auf: ms(p.createdTime ?? p.createTime), zu: ms(p.updatedTime ?? p.updateTime), menge: groesse(p),
        rest: { BUY: groesse(p), SELL: groesse(p) }, gebuehr: 0, treffer: 0,
    }))
    const gesehen = new Set()
    for (const f of [...(fills || [])].sort((a, b) => ms(a.timestamp) - ms(b.timestamp))) {
        const fid = String(f.id ?? `${f.orderId}|${f.timestamp}|${f.price}|${f.size}`)
        if (gesehen.has(fid)) continue
        gesehen.add(fid)
        const t = ms(f.timestamp), seite = String(f.side || '').toUpperCase(), menge = Math.abs(z(f.size) ?? 0)
        const ps = String(f.positionSide || '').toUpperCase()
        let best = null
        for (const s of stand) {
            if (s.symbol !== journalSymbol(f.symbol) || (['LONG', 'SHORT'].includes(ps) && ps !== s.seite)) continue
            const draussen = Math.max(0, s.auf - t, s.zu ? t - s.zu : 0)
            if (draussen > TOLERANZ_MS) continue
            // ohne Menge an der Position (ältere Antwort) lässt sich nur nach der Zeit zuordnen
            if (s.menge > 0 && seite in s.rest && s.rest[seite] < menge * 0.999) continue
            const eroeffnet = seite === (s.seite === 'LONG' ? 'BUY' : 'SELL')
            const abstand = Math.abs(t - (eroeffnet ? s.auf : s.zu || s.auf))
            if (!best || draussen < best.draussen || (draussen === best.draussen && abstand < best.abstand)) best = { s, draussen, abstand }
        }
        if (!best) continue
        const s = best.s
        s.treffer++
        if (seite in s.rest) s.rest[seite] -= menge
        if ((f.feeType || 'TRADING') === 'TRADING') s.gebuehr += Math.abs(z(f.fee) ?? 0)
    }
    return new Map(stand.map((s) => [s.id, {
        gebuehr: s.gebuehr,
        gedeckt: s.treffer > 0 && (!(s.menge > 0) || (s.rest.BUY <= s.menge * 0.01 && s.rest.SELL <= s.menge * 0.01)),
    }]))
}

/** So lange wird eine Position ohne vollständige Fills zurückgehalten, danach mit «Gebühr unbekannt» gebucht. */
export const FILL_WARTEZEIT_MS = 24 * 3600_000

/**
 * Geschlossene reguläre Futures-Positionen samt Gebühren aus ihren Fills.
 *
 * @param {(p) => Promise<object[]>} holePositionen  {startTime, endTime, limit}
 * @param {(p) => Promise<object[]>} holeFills       {symbol, startTime, endTime, limit}
 * @returns {Promise<{eintraege: {position, gebuehr: number, gebuehrUnbekannt: boolean}[], vollstaendig: boolean}>}
 */
export async function holeFuturesHistorie(holePositionen, holeFills, { startTime, endTime, jetzt = Date.now(), nur = null }) {
    const h = await holeFenster(holePositionen, { startTime, endTime, id: (p) => p.positionId ?? p.id, zeit: (p) => ms(p.updatedTime ?? p.updateTime) })
    let vollstaendig = h.vollstaendig
    const jeSymbol = new Map()
    for (const p of h.liste) jeSymbol.set(p.symbol, [...(jeSymbol.get(p.symbol) || []), p])
    const eintraege = []
    for (const [symbol, positionen] of jeSymbol) {
        if (nur && !positionen.some((p) => String(p.positionId) === nur)) continue
        const auf = Math.min(...positionen.map((p) => ms(p.createdTime ?? p.createTime) || startTime))
        const zu = Math.max(...positionen.map((p) => ms(p.updatedTime ?? p.updateTime) || endTime))
        let fills = null
        try {
            const f = await holeFenster((o) => holeFills({ symbol, ...o }), {
                // Pionex lehnt eine zukünftige endTime ab
                startTime: auf - 5000, endTime: Math.min(zu + 5000, jetzt), id: (x) => x.id ?? `${x.orderId}|${x.timestamp}|${x.price}|${x.size}`, zeit: (x) => ms(x.timestamp),
            })
            fills = f.liste
        } catch (e) { console.warn(` -> Pionex fills error (${symbol}):`, e.message) }
        const zu2 = ordneFills(positionen, fills || [])
        for (const position of positionen) {
            const g = zu2.get(String(position.positionId ?? position.id ?? ''))
            const fehlt = !g?.gedeckt
            if (fehlt) {
                // Frisch geschlossen: später nochmals versuchen statt eine Gebühr von 0 zu buchen
                if (jetzt - ms(position.updatedTime ?? position.updateTime) < FILL_WARTEZEIT_MS) { vollstaendig = false; continue }
            }
            eintraege.push({ position, gebuehr: g?.gebuehr || 0, gebuehrUnbekannt: fehlt })
        }
    }
    return { eintraege, vollstaendig }
}
