/**
 * Bitunix-Altbestand gegen die Positions-Historie der Börse richten
 * (Audit 19.12.2026, H2/M2/N1/N2/N4).
 *
 * Von Januar bis Mai 2026 schrieben ältere Codestände falsche Geldfelder:
 * Gebühr doppelt abgezogen (48 Trades), Funding doppelt gezählt (47), Funding
 * in der Gebühr statt im Funding-Feld, vier Trades mit falscher Richtung,
 * gekürzte Preise. Die Börse hat alle Positionen noch: je `positionId` werden
 * die Felder nach dem Kanon (`bitunixBetraege`) neu gesetzt und die
 * Tagessummen neu gebildet.
 *
 * NICHT angefasst werden: Zeiten und Tageszuordnung, Mengen, Notizen, Tags,
 * Trades ohne Gegenstück in der Historie (die bleiben, wie sie sind, und
 * stehen in `ohneBeleg`).
 *
 * Nachtragen (eigener Schritt, `trageNach`): Positionen der Börse, die im
 * Journal fehlen, als Trade in der Form des Schnell-Imports
 * (`createBitunixTradeObj` in src/utils/quickImport.js) an ihren Schlusstag
 * hängen. Am 20.12.2026 für neun Positionen von Februar bis April gebraucht.
 *
 * Rein: keine Datenbank, kein Netz. Selbsttest `__selftest-bitunix-altbestand.mjs`,
 * Aufruf über `scripts/bitunix-altbestand.mjs`.
 */
import { bitunixBetraege } from './bitunix-konten.js'
import { istGewinn } from '../shared/gewinn.js'
import { tagesSummen } from '../shared/coinM.js'
import { journalTagVon, tagIn } from '../shared/journalTag.js'
import { ZEITZONE_VORGABE } from '../shared/zeitzone.js'

const GELD_TOLERANZ = 1e-6
const zahl = (x) => { const n = Number(x); return Number.isFinite(n) ? n : null }
const ungleich = (a, b, tol = GELD_TOLERANZ) => zahl(a) === null || Math.abs(zahl(a) - b) > tol

/** `positionId` aus der Trade-ID `t<Tag>_<Index>_<positionId>`. */
export function positionIdVon(id) {
    const teile = String(id || '').split('_')
    return teile.length >= 3 ? teile.slice(2).join('_') : ''
}

/** Map positionId → Position; eine Unterkonto-Kennung bleibt erhalten. */
export function historieMap(positionen) {
    const m = new Map()
    for (const p of positionen || []) {
        const id = String(p?.positionId ?? '')
        if (id) m.set(id, p)
    }
    return m
}

function geldFelder(t, brutto, netto, gebuehr, funding) {
    const gw = istGewinn(brutto), nw = istGewinn(netto)
    const menge = Number(t.buyQuantity) || 0
    return {
        grossProceeds: brutto, netProceeds: netto, grossSharePL: brutto, netSharePL: netto,
        commission: gebuehr, tradingFee: gebuehr, fundingFee: funding,
        grossWins: gw ? brutto : 0, grossLoss: gw ? 0 : brutto,
        netWins: nw ? netto : 0, netLoss: nw ? 0 : netto,
        grossWinsCount: gw ? 1 : 0, grossLossCount: gw ? 0 : 1,
        netWinsCount: nw ? 1 : 0, netLossCount: nw ? 0 : 1,
        grossWinsQuantity: gw ? menge : 0, grossLossQuantity: gw ? 0 : menge,
        netWinsQuantity: nw ? menge : 0, netLossQuantity: nw ? 0 : menge,
        grossSharePLWins: gw ? brutto : 0, grossSharePLLoss: gw ? 0 : brutto,
        netSharePLWins: nw ? netto : 0, netSharePLLoss: nw ? 0 : netto,
        highGrossSharePLWin: gw ? brutto : 0, highGrossSharePLLoss: gw ? 0 : brutto,
        highNetSharePLWin: nw ? netto : 0, highNetSharePLLoss: nw ? 0 : netto,
    }
}

/**
 * Einen Trade (oder seine Execution) nach der Position richten.
 * @returns {{trade: object, aenderungen: Array<{feld, alt, neu}>}}
 */
export function tradeAusHistorie(t, p) {
    const aenderungen = []
    let neu = t
    const setze = (felder, feld, alt, wert) => { neu = { ...neu, ...felder }; aenderungen.push({ feld, alt, neu: wert }) }

    const { netto, brutto, tradingFee, fundingFee } = bitunixBetraege(p)
    if (ungleich(t.netProceeds, netto) || ungleich(t.grossProceeds, brutto) || ungleich(t.commission, tradingFee)
        || ungleich(t.tradingFee, tradingFee) || ungleich(t.fundingFee, fundingFee)) {
        if (ungleich(t.netProceeds, netto)) aenderungen.push({ feld: 'netProceeds', alt: t.netProceeds, neu: netto })
        if (ungleich(t.grossProceeds, brutto)) aenderungen.push({ feld: 'grossProceeds', alt: t.grossProceeds, neu: brutto })
        if (ungleich(t.commission, tradingFee)) aenderungen.push({ feld: 'commission', alt: t.commission, neu: tradingFee })
        if (ungleich(t.fundingFee, fundingFee)) aenderungen.push({ feld: 'fundingFee', alt: t.fundingFee, neu: fundingFee })
        if (!aenderungen.length) aenderungen.push({ feld: 'tradingFee', alt: t.tradingFee, neu: tradingFee })
        neu = { ...neu, ...geldFelder(t, brutto, netto, tradingFee, fundingFee) }
    }

    const seite = (p.side === 'LONG' || p.side === 'BUY') ? 'B' : (p.side === 'SHORT' || p.side === 'SELL') ? 'SS' : null
    if (seite && t.side !== seite) setze({ side: seite, strategy: seite === 'B' ? 'long' : 'short' }, 'side', t.side, seite)

    for (const [feld, roh] of [['entryPrice', p.entryPrice], ['exitPrice', p.closePrice]]) {
        const wert = zahl(roh)
        if (wert === null || wert <= 0) continue
        if (ungleich(t[feld], wert, Math.abs(wert) * 1e-9)) setze({ [feld]: wert }, feld, t[feld], wert)
    }

    if (p.unterkonto && String(t.unterkonto || '') !== String(p.unterkonto)) {
        setze({ unterkonto: String(p.unterkonto) }, 'unterkonto', t.unterkonto ?? null, String(p.unterkonto))
    }
    return { trade: neu, aenderungen }
}

const summierbar = (t) => ['grossProceeds', 'netProceeds', 'commission', 'grossWinsCount', 'grossLossCount', 'netWinsCount', 'netLossCount']
    .every((f) => zahl(t?.[f]) !== null) && !!t?.symbol

function summenGleich(alt, neu) {
    const p = alt?.pAndL || {}, q = neu.pAndL
    for (const f of ['grossProceeds', 'netProceeds', 'fees']) if (ungleich(p[f], q[f])) return false
    for (const f of ['grossWinsCount', 'grossLossCount', 'netWinsCount', 'netLossCount', 'trades']) if (zahl(p[f]) !== q[f]) return false
    const b = Array.isArray(alt?.blotter) ? alt.blotter : null
    if (!b || b.length !== neu.blotter.length) return false
    for (const z of neu.blotter) {
        const a = b.find((x) => x?.symbol === z.symbol)
        if (!a || ungleich(a.netProceeds, z.netProceeds) || ungleich(a.grossProceeds, z.grossProceeds) || ungleich(a.fees, z.fees) || zahl(a.trades) !== z.trades) return false
    }
    return true
}

/**
 * Ältere Tageszeilen führen in `pAndL` mehr Summen als der heutige Import
 * (`grossWins`, `netLoss`, `commission`, `buyQuantity` …). Sie bleiben, aber
 * neu summiert, damit nach der Korrektur kein alter Wert stehen bleibt.
 * Höchstwerte (`high…`) sind keine Summen und fallen weg.
 */
export function weitereSummen(alt, trades) {
    const aus = {}
    if (!alt || typeof alt !== 'object' || Array.isArray(alt)) return aus
    for (const [k, v] of Object.entries(alt)) {
        if (k.startsWith('high')) continue
        if (typeof v !== 'number' || !trades.every((t) => zahl(t?.[k]) !== null)) { aus[k] = v; continue }
        aus[k] = trades.reduce((s, t) => s + Number(t[k]), 0)
    }
    return aus
}

/**
 * Eine Tageszeile richten. `zeile`: JSON-Felder schon geparst.
 * @returns {{geaendert, trades, executions, blotter, pAndL, liste, ohneBeleg, summenNeu, summenAusgelassen}}
 */
export function korrigiereTag(zeile, map) {
    const trades = Array.isArray(zeile?.trades) ? zeile.trades : []
    const liste = []
    const ohneBeleg = []
    const neueTrades = trades.map((t) => {
        const p = map.get(positionIdVon(t?.id))
        if (!p) { ohneBeleg.push(t?.id); return t }
        const r = tradeAusHistorie(t, p)
        if (r.aenderungen.length) liste.push({ id: t.id, symbol: t.symbol, aenderungen: r.aenderungen })
        return r.trade
    })
    const executions = Array.isArray(zeile?.executions)
        ? zeile.executions.map((e) => {
            const p = map.get(positionIdVon(e?.trade ?? e?.id))
            return p ? tradeAusHistorie(e, p).trade : e
        })
        : zeile?.executions

    // Tagessummen: nur, wenn jeder Trade des Tages summierbar ist
    let blotter = zeile?.blotter, pAndL = zeile?.pAndL, summenNeu = false, summenAusgelassen = false
    if (neueTrades.length && neueTrades.every(summierbar)) {
        const s = tagesSummen(neueTrades)
        if (!summenGleich(zeile, s) || liste.length) {
            blotter = s.blotter
            pAndL = { ...weitereSummen(zeile?.pAndL, neueTrades), ...s.pAndL }
            summenNeu = true
        }
    } else if (neueTrades.length) {
        summenAusgelassen = true
    }
    return { geaendert: liste.length > 0 || summenNeu, trades: neueTrades, executions, blotter, pAndL, liste, ohneBeleg, summenNeu, summenAusgelassen }
}

/** Trade in der Form des Schnell-Imports; `index` = Platz im Tag (Teil der ID). */
export function tradeAusPosition(p, index, zone = ZEITZONE_VORGABE) {
    const { netto, brutto, tradingFee, fundingFee } = bitunixBetraege(p)
    const schluss = parseInt(p.mtime || p.ctime)
    const td = journalTagVon(schluss, zone)
    const side = (p.side === 'LONG' || p.side === 'BUY') ? 'B' : 'SS'
    const menge = parseFloat(p.maxQty || 1)
    const t = {
        id: `t${td}_${index}_${p.positionId}`,
        account: 'bitunix', broker: 'bitunix', td, currency: 'USDT', type: 'futures',
        side, strategy: side === 'B' ? 'long' : 'short', symbol: p.symbol,
        buyQuantity: menge, sellQuantity: menge,
        entryPrice: parseFloat(p.entryPrice || 0), exitPrice: parseFloat(p.closePrice || 0),
        entryTime: Math.floor(parseInt(p.ctime) / 1000), exitTime: Math.floor(schluss / 1000),
    }
    const trade = { ...t, ...geldFelder(t, brutto, netto, tradingFee, fundingFee), executionsCount: 1, tradesCount: 1, openPosition: false, category: 'futures' }
    if (p.unterkonto) trade.unterkonto = String(p.unterkonto)
    return trade
}

/** Positionen ab `abMs` (Schlusszeit), die in keiner Tageszeile stehen. */
export function fehlendePositionen(tage, map, abMs) {
    const im = new Set()
    for (const z of tage || []) for (const t of Array.isArray(z?.trades) ? z.trades : []) im.add(positionIdVon(t?.id))
    return [...map.values()].filter((p) => Number(p.mtime) >= abMs && !im.has(String(p.positionId)))
        .sort((a, b) => Number(a.mtime) - Number(b.mtime))
}

/**
 * Fehlende Positionen auf ihre Schlusstage verteilen.
 * `tage`: [{dateUnix, trades, executions, blotter, pAndL, …}] geparst.
 * @returns {Array<{dateUnix, date, neu: boolean, zeile: object|null, trades, executions, blotter, pAndL, dazu: Array}>}
 */
export function trageNach(tage, positionen, zone = ZEITZONE_VORGABE) {
    const jeTag = new Map()
    for (const p of positionen) {
        const td = journalTagVon(parseInt(p.mtime || p.ctime), zone)
        if (!jeTag.has(td)) jeTag.set(td, [])
        jeTag.get(td).push(p)
    }
    const aus = []
    for (const [td, liste] of jeTag) {
        const zeile = (tage || []).find((z) => Number(z.dateUnix) === td) || null
        const trades = zeile && Array.isArray(zeile.trades) ? [...zeile.trades] : []
        const executions = zeile && Array.isArray(zeile.executions) ? [...zeile.executions] : []
        const dazu = []
        for (const p of liste) {
            const t = tradeAusPosition(p, trades.length, zone)
            trades.push(t); executions.push({ ...t, trade: t.id }); dazu.push(t)
        }
        const summen = trades.every(summierbar) ? tagesSummen(trades) : null
        aus.push({
            dateUnix: td, date: tagIn(td * 1000, zone), neu: !zeile, zeile, trades, executions, dazu,
            blotter: summen ? summen.blotter : zeile?.blotter,
            pAndL: summen ? { ...weitereSummen(zeile?.pAndL, trades), ...summen.pAndL } : zeile?.pAndL,
            summenAusgelassen: !summen,
        })
    }
    return aus.sort((a, b) => a.dateUnix - b.dateUnix)
}

/**
 * Trades, die unter der falschen Börse verbucht sind, in die Tageszeile der
 * richtigen Börse legen und ihre Geldfelder setzen (20.12.2026: drei
 * Bitget-Trades vom Januar/Februar standen in Bitunix-Tagen, ihr Netto war
 * der Wert VOR Gebühren und Funding). Die Trade-ID bleibt, damit Notizen,
 * Tags und Bewertungen weiter passen.
 * `zeilen`: alle Tageszeilen beider Börsen, JSON geparst, mit id/dateUnix/date/broker.
 * `auftraege`: [{positionId, netto, brutto, gebuehr, funding}]
 * @returns {{schritte: Array<{art:'aendern'|'loeschen'|'anlegen', vorher, trades, executions, blotter, pAndL, date, dateUnix, broker}>, nichtGefunden: string[], liste: Array}}
 */
export function bucheUm(zeilen, auftraege, von, nach) {
    const stand = new Map()          // Schlüssel broker|dateUnix → Arbeitskopie
    const kopie = (z) => ({ vorher: z, date: z.date, dateUnix: Number(z.dateUnix), broker: z.broker,
        trades: [...(Array.isArray(z.trades) ? z.trades : [])], executions: [...(Array.isArray(z.executions) ? z.executions : [])] })
    const hole = (broker, dateUnix, date) => {
        const k = `${broker}|${dateUnix}`
        if (!stand.has(k)) {
            const z = (zeilen || []).find((x) => x.broker === broker && Number(x.dateUnix) === Number(dateUnix))
            stand.set(k, z ? kopie(z) : { vorher: null, date, dateUnix: Number(dateUnix), broker, trades: [], executions: [] })
        }
        return stand.get(k)
    }
    const nichtGefunden = [], liste = []
    for (const a of auftraege || []) {
        const quelle = (zeilen || []).find((z) => z.broker === von && (Array.isArray(z.trades) ? z.trades : []).some((t) => positionIdVon(t?.id) === String(a.positionId)))
        if (!quelle) { nichtGefunden.push(String(a.positionId)); continue }
        const q = hole(von, quelle.dateUnix, quelle.date)
        const alt = q.trades.find((t) => positionIdVon(t?.id) === String(a.positionId))
        q.trades = q.trades.filter((t) => t !== alt)
        q.executions = q.executions.filter((e) => e?.trade !== alt.id && e?.id !== alt.id)
        const neu = { ...alt, account: nach, broker: nach, ...geldFelder(alt, a.brutto, a.netto, a.gebuehr, a.funding), category: alt.category || 'futures' }
        const z = hole(nach, quelle.dateUnix, quelle.date)
        z.trades.push(neu); z.executions.push({ ...neu, trade: neu.id })
        liste.push({ id: neu.id, symbol: neu.symbol, date: quelle.date, nettoAlt: Number(alt.netProceeds), nettoNeu: a.netto })
    }
    const schritte = []
    for (const s of stand.values()) {
        if (!s.trades.length) { if (s.vorher) schritte.push({ ...s, art: 'loeschen' }); continue }
        const summen = s.trades.every(summierbar) ? tagesSummen(s.trades) : null
        schritte.push({ ...s, art: s.vorher ? 'aendern' : 'anlegen',
            blotter: summen ? summen.blotter : s.vorher?.blotter,
            pAndL: summen ? { ...weitereSummen(s.vorher?.pAndL, s.trades), ...summen.pAndL } : s.vorher?.pAndL })
    }
    return { schritte, nichtGefunden, liste }
}
