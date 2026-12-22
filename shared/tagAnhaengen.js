/**
 * Trades an eine Tageszeile hängen — rein, der Server ruft es in einer Transaktion auf.
 *
 * Gegenaudit O6: Schnell-Import, Live-Pfad und manueller Trade lasen den Tag, hängten im
 * Browser an und schrieben die ganze Zeile zurück. Taten das zwei Geräte zugleich, verlor
 * das erste seinen Trade; gab es den Tag noch nicht, entstanden zwei Zeilen.
 */
import { tagesSummen } from './coinM.js'

/** `positionId` aus `t<Stempel>_<Index>_<positionId>`; sonst die ganze Kennung. */
const kennung = (id) => { const t = String(id ?? '').split('_'); return t.length >= 3 ? t.slice(2).join('_') : String(id ?? '') }

/**
 * @param {{trades: Array, executions: Array}|null} zeile  bestehender Tag, JSON geparst
 * @returns {{zeile: object|null, neu: number, doppelt: number}} `zeile` null = nichts zu schreiben
 */
export function haengeTradesAn(zeile, trades, executions) {
    const da = Array.isArray(zeile?.trades) ? zeile.trades : [], ausf = Array.isArray(zeile?.executions) ? zeile.executions : []
    const bekannt = new Set([...da, ...ausf].map((t) => kennung(t?.id)))
    const dazu = []
    for (const t of trades) { const k = kennung(t?.id); if (bekannt.has(k)) continue; bekannt.add(k); dazu.push(t) }
    if (!dazu.length) return { zeile: null, neu: 0, doppelt: trades.length }
    const ids = new Set(dazu.map((t) => t.id))
    const alle = [...da, ...dazu]
    return {
        zeile: { trades: alle, executions: [...ausf, ...executions.filter((e) => ids.has(e.trade ?? e.id))], ...tagesSummen(alle.map(mitZahlen)) },
        neu: dazu.length, doppelt: trades.length - dazu.length,
    }
}

const FELDER = ['grossProceeds', 'netProceeds', 'commission', 'grossWinsCount', 'grossLossCount', 'netWinsCount', 'netLossCount']
const mitZahlen = (t) => ({ ...t, ...Object.fromEntries(FELDER.map((f) => [f, Number(t?.[f]) || 0])) })
