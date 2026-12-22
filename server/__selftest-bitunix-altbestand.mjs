/**
 * Selbsttest Bitunix-Altbestand — ohne Netz, ohne Datenbank.
 *
 *   node server/__selftest-bitunix-altbestand.mjs
 *
 * Die Fehlerbilder des Audits vom 19.12.2026 (H2), je mit Gegenprobe: ein
 * richtiger Trade bleibt Bit für Bit, ein Trade ohne Gegenstück auch.
 */
import { historieMap, korrigiereTag, tradeAusHistorie, positionIdVon, tradeAusPosition, fehlendePositionen, trageNach, bucheUm } from './bitunix-altbestand.js'

let bestanden = 0
let fehlgeschlagen = 0
function check(name, ok, detail) {
    if (ok) { bestanden++; console.log(`  \x1b[32m✓\x1b[0m ${name}`) }
    else { fehlgeschlagen++; console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${detail}` : ''}`) }
}
const nah = (a, b) => Math.abs(a - b) < 1e-9

// Position: netto −7,14, Gebühr 0,62, Funding −0,58 bezahlt → brutto −5,94
const pos = { positionId: '900', symbol: 'BTCUSDT', side: 'SELL', entryPrice: '67266.5', closePrice: '67400.25', realizedPNL: '-7.14', fee: '0.62', funding: '-0.58' }
const basis = { id: 't1_0_900', symbol: 'BTCUSDT', side: 'SS', strategy: 'short', buyQuantity: 0.02, entryPrice: 67266.5, exitPrice: 67400.25 }
const geld = (net, gross, fee, fund) => ({ netProceeds: net, grossProceeds: gross, commission: fee, tradingFee: fee, fundingFee: fund,
    grossWinsCount: gross > 0 ? 1 : 0, grossLossCount: gross > 0 ? 0 : 1, netWinsCount: net > 0 ? 1 : 0, netLossCount: net > 0 ? 0 : 1, netWins: net > 0 ? net : 0, netLoss: net > 0 ? 0 : net })
const richtig = { ...basis, ...geld(-7.14, -5.94, 0.62, -0.58) }

check('positionId aus der Trade-ID', positionIdVon('t1767744000_3_1392829702413647875') === '1392829702413647875' && positionIdVon('x') === '')
{
    const r = tradeAusHistorie(richtig, pos)
    check('richtiger Trade bleibt dasselbe Objekt', r.trade === richtig && r.aenderungen.length === 0)
}
{
    // Gebühr doppelt abgezogen
    const r = tradeAusHistorie({ ...basis, ...geld(-7.76, -5.94, 0.62, -0.58) }, pos)
    check('Gebühr doppelt: Netto = realizedPNL', nah(r.trade.netProceeds, -7.14) && r.aenderungen.some(a => a.feld === 'netProceeds'))
    check('…Brutto − Gebühr + Funding = Netto', nah(r.trade.grossProceeds - r.trade.commission + r.trade.fundingFee, r.trade.netProceeds))
}
{
    // Funding doppelt gezählt und in der Gebühr statt im Funding-Feld
    const r = tradeAusHistorie({ ...basis, ...geld(-7.72, -5.94, 1.2, 0), fundingFee: undefined }, pos)
    check('Funding doppelt: Netto, Gebühr und Funding-Feld gerichtet', nah(r.trade.netProceeds, -7.14) && nah(r.trade.commission, 0.62) && nah(r.trade.fundingFee, -0.58))
    check('…Verlustfelder folgen', nah(r.trade.netLoss, -7.14) && r.trade.netLossCount === 1 && r.trade.netWins === 0 && nah(r.trade.netLossQuantity, 0.02))
}
{
    const r = tradeAusHistorie({ ...richtig, side: 'B', strategy: 'long' }, pos)
    check('falsche Richtung: side und strategy', r.trade.side === 'SS' && r.trade.strategy === 'short' && r.aenderungen.length === 1)
    const k = tradeAusHistorie({ ...richtig, exitPrice: 67400 }, pos)
    check('gekürzter Preis', k.trade.exitPrice === 67400.25 && k.aenderungen[0].feld === 'exitPrice')
    const u = tradeAusHistorie(richtig, { ...pos, unterkonto: '700000001' })
    check('Unterkonto-Kennung nachgetragen', u.trade.unterkonto === '700000001')
    const v = tradeAusHistorie({ ...richtig, netProceeds: 5, netWinsCount: 1, netLossCount: 0 }, pos)
    check('Vorzeichenwechsel: Gewinner wird Verlierer', v.trade.netWinsCount === 0 && v.trade.netLossCount === 1)
}

const map = historieMap([pos, { positionId: '901', symbol: 'ETHUSDT', side: 'BUY', entryPrice: '2000', closePrice: '2010', realizedPNL: '3', fee: '0.4', funding: '0' }])
{
    const eth = { id: 't1_1_901', symbol: 'ETHUSDT', side: 'B', strategy: 'long', buyQuantity: 1, entryPrice: 2000, exitPrice: 2010, ...geld(3, 3.4, 0.4, 0) }
    const fremd = { id: 't1_2_555', symbol: 'SUIUSDT', side: 'B', buyQuantity: 1, ...geld(-47.77, -47, 0.77, 0) }
    const falsch = { ...basis, ...geld(-7.76, -5.94, 0.62, -0.58) }
    const zeile = {
        trades: [falsch, eth, fremd], executions: [{ ...falsch, trade: falsch.id }, { ...eth, trade: eth.id }],
        blotter: { BTCUSDT: {} }, pAndL: { netProceeds: -52.53, grossProceeds: -49.54, fees: 1.79, grossWinsCount: 1, grossLossCount: 2, trades: 3, netLoss: -55.53, highNetSharePLWin: 3 },
    }
    const k = korrigiereTag(zeile, map)
    check('Tag: geändert, ein Trade in der Liste', k.geaendert && k.liste.length === 1 && k.liste[0].id === falsch.id)
    check('…Trade ohne Gegenstück unverändert und gemeldet', k.trades[2] === fremd && k.ohneBeleg[0] === fremd.id)
    check('…richtiger Trade unverändert', k.trades[1] === eth)
    check('…Execution mitgezogen', nah(k.executions[0].netProceeds, -7.14) && k.executions[0].trade === falsch.id)
    check('…Tagessumme = Σ Trades', nah(k.pAndL.netProceeds, -7.14 + 3 - 47.77) && k.pAndL.trades === 3 && k.pAndL.netWinsCount === 1 && k.pAndL.netLossCount === 2)
    check('…alte Zusatzsumme neu summiert, Höchstwert weg', nah(k.pAndL.netLoss, -7.14 - 47.77) && !('highNetSharePLWin' in k.pAndL))
    check('…Blotter als Liste je Symbol', Array.isArray(k.blotter) && k.blotter.length === 3 && nah(k.blotter.find(b => b.symbol === 'BTCUSDT').netProceeds, -7.14))
    const nochmal = korrigiereTag({ trades: k.trades, executions: k.executions, blotter: k.blotter, pAndL: k.pAndL }, map)
    check('zweiter Lauf ändert nichts', !nochmal.geaendert)
}
{
    const unvollst = { id: 't1_0_777', symbol: 'SOLUSDT', netProceeds: -17.29 }
    const zeile = { trades: [unvollst], executions: [], blotter: [], pAndL: { netProceeds: -17.29, trades: 0 } }
    const k = korrigiereTag(zeile, map)
    check('Trade mit unvollständigen Feldern: Tagessummen bleiben, wie sie sind', !k.geaendert && k.summenAusgelassen && k.pAndL === zeile.pAndL)
}

// Nachtragen fehlender Positionen
{
    const T = Date.UTC(2026, 3, 4)           // 04.04.2026 00:00 UTC
    const p1 = { positionId: '910', symbol: 'BTCUSDT', side: 'SELL', maxQty: '0.0204', entryPrice: '67266', closePrice: '67320', realizedPNL: '-1.67', fee: '0.5766', funding: '0', ctime: String(T + 18 * 3600000), mtime: String(T + 19 * 3600000) }
    const p2 = { positionId: '911', symbol: 'BNBUSDT', side: 'BUY', maxQty: '1.51', entryPrice: '630.2', closePrice: '628', realizedPNL: '-3.69', fee: '0.399', funding: '0', ctime: String(T - 50 * 86400000), mtime: String(T - 49 * 86400000 + 5000) }
    const alt = { positionId: '912', symbol: 'BTCUSDT', side: 'BUY', realizedPNL: '1', fee: '0.1', funding: '0', ctime: '1700000000000', mtime: '1700000100000' }
    const da = tradeAusPosition({ ...p1, positionId: '900' }, 0, 'UTC')
    const tage = [{ id: 7, dateUnix: String(T / 1000), trades: [da], executions: [{ ...da, trade: da.id }], blotter: [], pAndL: {} }]
    const m = historieMap([p1, p2, alt, { ...p1, positionId: '900' }])
    const f = fehlendePositionen(tage, m, Date.UTC(2026, 0, 1))
    check('fehlend: nur was ab dem Stichtag schloss und nicht im Journal steht', f.length === 2 && f[0].positionId === '911' && f[1].positionId === '910')
    const t = tradeAusPosition(p1, 1, 'UTC')
    check('Trade wie im Schnell-Import: ID, Tag, Richtung, Zeiten in Sekunden', t.id === `t${T / 1000}_1_910` && t.td === T / 1000 && t.side === 'SS' && t.strategy === 'short' && t.exitTime === (T + 19 * 3600000) / 1000 && t.category === 'futures')
    check('…Geldfelder nach dem Kanon', nah(t.netProceeds, -1.67) && nah(t.grossProceeds, -1.67 + 0.5766) && nah(t.commission, 0.5766) && t.netLossCount === 1 && nah(t.netLossQuantity, 0.0204))
    const plan = trageNach(tage, f, 'UTC')
    check('Plan: ein neuer Tag, ein bestehender', plan.length === 2 && plan[0].neu && plan[0].date === '2026-02-14' && !plan[1].neu && plan[1].zeile.id === 7)
    check('…bestehender Tag: angehängt, ID mit nächstem Index, Execution dabei', plan[1].trades.length === 2 && plan[1].trades[1].id.endsWith('_1_910') && plan[1].executions[1].trade === plan[1].trades[1].id)
    check('…Tagessummen = Σ Trades', nah(plan[1].pAndL.netProceeds, -3.34) && plan[1].pAndL.trades === 2 && plan[1].blotter.length === 1)
    check('…die alte Zeile bleibt unverändert (für die Rücknahme)', tage[0].trades.length === 1)
    check('danach fehlt nichts mehr', fehlendePositionen([...tage.map((z, i) => ({ ...z, trades: plan[1].trades })), { trades: plan[0].trades }], m, Date.UTC(2026, 0, 1)).length === 0)
}

// Umbuchen zu einer anderen Börse
{
    const T = Date.UTC(2026, 0, 7)
    const p = (id, pnl) => ({ positionId: id, symbol: 'SUIUSDT', side: 'BUY', maxQty: '10', entryPrice: '2', closePrice: '1', realizedPNL: String(pnl), fee: '0.5', funding: '0', ctime: String(T + 3600000), mtime: String(T + 7200000) })
    const a = tradeAusPosition(p('801', -5), 0), b = tradeAusPosition(p('802', -47.77), 1), c = { ...tradeAusPosition(p('803', -1), 0), id: `t${T / 1000 + 86400}_0_803`, td: T / 1000 + 86400 }
    const zeilen = [
        { id: 1, broker: 'bitunix', date: '2026-01-07', dateUnix: String(T / 1000), trades: [a, b], executions: [{ ...a, trade: a.id }, { ...b, trade: b.id }], blotter: [], pAndL: {} },
        { id: 2, broker: 'bitunix', date: '2026-01-08', dateUnix: String(T / 1000 + 86400), trades: [c], executions: [{ ...c, trade: c.id }], blotter: [], pAndL: {} },
    ]
    const r = bucheUm(zeilen, [{ positionId: '802', netto: -49.49, brutto: -47.77, gebuehr: 1.72, funding: 0 }, { positionId: '803', netto: -1.5, brutto: -1, gebuehr: 0.3, funding: -0.2 }, { positionId: '999', netto: 0, brutto: 0, gebuehr: 0, funding: 0 }], 'bitunix', 'bitget')
    const art = (br, d) => r.schritte.find((x) => x.broker === br && x.date === d)
    check('umbuchen: Quelltag behält den Rest, Summen neu', art('bitunix', '2026-01-07').art === 'aendern' && art('bitunix', '2026-01-07').trades.length === 1 && nah(art('bitunix', '2026-01-07').pAndL.netProceeds, -5) && art('bitunix', '2026-01-07').executions.length === 1)
    check('…leerer Quelltag wird gelöscht', art('bitunix', '2026-01-08').art === 'loeschen')
    const z = art('bitget', '2026-01-07')
    check('…Zieltag angelegt, ID bleibt, Börse und Beträge gesetzt', z.art === 'anlegen' && z.trades[0].id === b.id && z.trades[0].broker === 'bitget' && nah(z.trades[0].netProceeds, -49.49) && nah(z.trades[0].grossProceeds, -47.77) && nah(z.trades[0].commission, 1.72) && z.executions[0].trade === b.id && nah(z.pAndL.netProceeds, -49.49))
    check('…Funding übernommen, Unbekanntes gemeldet, Eingabe unberührt', nah(art('bitget', '2026-01-08').trades[0].fundingFee, -0.2) && r.nichtGefunden.join() === '999' && zeilen[0].trades.length === 2)
}

console.log(`\n${bestanden} bestanden, ${fehlgeschlagen} fehlgeschlagen\n`)
process.exit(fehlgeschlagen ? 1 : 0)
