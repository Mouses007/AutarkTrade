/**
 * Geldfelder eines geschlossenen Pionex-Trades — EINE Rechnung für den
 * Schnellimport (`src/utils/quickImport.js`) und den Live-Pfad
 * (`src/utils/incoming.js`). Rein, ohne Netz.
 *
 * Gegenaudit B1 (21.12.2026): Bis hierher rechneten die beiden Wege einen
 * Spot-Grid verschieden. Der Schnellimport nahm gridProfit + realizedProfit
 * (netto 9.25, Gebühr 1.75, Menge 800 USDT), der Live-Pfad fiel über
 * `totalRealizedProfit ?? realizedPnl ?? …` auf gridProfit allein (netto 12.50,
 * Gebühr 0, Menge 1) — ein Positionsverlust von −300 wurde dort zu +12.50.
 *
 *   Spot-Grid:     netto = gridProfit + realizedProfit (beides schon nach Gebühren),
 *                  Gebühr = totalFeeInQuote; fehlt sie, ist sie unbekannt (nicht 0),
 *                  Menge = USDT-Investment, kein Funding.
 *   Futures-Grid:  netto = was aus der Marge zurückkam (`nettoBot`), sonst die
 *                  Näherung aus dem Gewinn vor Gebühren (shared/botNetto.js).
 *   Regulär:       der Server liefert das Wallet-Delta schon netto; fehlten ihm die Fills,
 *                  ist die Gebühr unbekannt, das Funding nennt Pionex nie.
 * brutto = netto + Gebühr − Funding.
 */
import { nettoAusGewinn } from './botNetto.js'

const zahl = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : null }

/** Ist diese Pionex-Position ein Spot-Bot (Spot-Grid, US-Token-Grid)? */
export function istPionexSpot(pos) {
    return !!pos?.spotGrid || /spot|token_grid/i.test(String(pos?.botType || ''))
}

/**
 * @returns {{ spot: boolean, bot: boolean, netPL: number, grossPL: number, tradingFee: number,
 *             fundingFee: number, fee: number, gebuehrUnbekannt: boolean, menge: number|null }}
 */
export function pionexGeldfelder(pos) {
    const spot = istPionexSpot(pos)
    const bot = spot || pos?.botType !== undefined || pos?.buOrderId !== undefined
    if (spot) {
        const netPL = (zahl(pos.gridProfit) ?? 0) + (zahl(pos.realizedProfit) ?? 0)
        const g = zahl(pos.totalFeeInQuote ?? pos.totalFee)
        const tradingFee = g != null ? Math.abs(g) : 0
        const menge = zahl(pos.usdtInvestment ?? pos.totalVolume)
        return { spot, bot, netPL, grossPL: netPL + tradingFee, tradingFee, fundingFee: 0, fee: tradingFee, gebuehrUnbekannt: g == null, menge: menge != null ? Math.abs(menge) : null }
    }
    const tradingFee = Math.abs(zahl(pos.totalFee ?? pos.fee ?? pos.tradingFee) ?? 0)
    const fundingFee = zahl(pos.totalFundingFee ?? pos.fundingFee ?? pos.funding) ?? 0
    let netPL
    if (bot) {
        const ausMarge = zahl(pos.nettoBot)
        netPL = ausMarge != null ? ausMarge : nettoAusGewinn(pos.totalRealizedProfit ?? pos.gridProfit ?? 0, tradingFee, fundingFee)
    } else {
        netPL = zahl(pos.totalRealizedProfit ?? pos.realizedPnl ?? pos.amountSettled ?? pos.gridProfit ?? pos.pnl) ?? 0
    }
    return { spot, bot, netPL, grossPL: netPL + tradingFee - fundingFee, tradingFee, fundingFee, fee: tradingFee, gebuehrUnbekannt: pos.gebuehrUnbekannt === true, menge: null }
}
