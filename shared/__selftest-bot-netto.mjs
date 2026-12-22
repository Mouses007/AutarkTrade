/**
 * Selbsttest: Netto beendeter Pionex-Futures-Grid-Bots (shared/botNetto.js) gegen gespeicherte echte Antworten.
 * Aufruf: node shared/__selftest-bot-netto.mjs
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { nettoAusMarge, nettoAusGewinn, brauchtNettoKorrektur, tradeNettoKorrigiert, tagNettoKorrigiert, istSpotBot, botIdAusTradeId, tradeAusPionex, tagAusPionex, brauchtPionexAbgleich, investitionHeute, realisiertLaufend, brauchtPnlUsdtPruefung, tradePnlUsdtAbgleich, PNL_USDT_STAND } from './botNetto.js'
import { tradeInUsdt } from './coinM.js'

let ok = 0, fehl = 0
const p = (name, bed, zusatz = '') => {
    if (bed) { ok++; console.log(`  ✓ ${name}`) }
    else { fehl++; console.error(`  ✗ ${name}${zusatz ? ' — ' + zusatz : ''}`) }
}
const nahe = (a, b, tol = 1e-4) => Math.abs(a - b) <= tol

console.log('Echter XRP-Bot 15.11.2026 (beendet)')
const xrp = { marginBalance: '16.67057363816801', quoteInvestment: '11.52', extraMargin: '5', profitExited: '0.0069292', totalRealizedProfit: '0.2144000000000011', totalFee: '-0.05494197', totalFundingFee: '-0.00195519183199096' }
p('aus der Marge mit ausgetretenem Gewinn: +0.1575 (im Bot blieben 0.1506 = Pionex «Gesamt Profit» 0.15), nicht 0.2144', nahe(nettoAusMarge(xrp), 0.1575, 1e-4))
p('Pionex-Buchung Gewinn − Gebühren + Funding trifft dasselbe auf einen Zehntelcent', nahe(nettoAusGewinn(xrp.totalRealizedProfit, xrp.totalFee, xrp.totalFundingFee), nettoAusMarge(xrp), 0.001))
// Echter MYX-Bot (16.11.2026): Start 500 + 70 Extra-Marge, zurück 2298.39; Pionex schlug 847.22 Gewinn der Investition zu
const myx = { marginBalance: '2298.3870808', quoteInvestment: '1347.2181314', extraMargin: '70', profitExited: '847.21813141', totalRealizedProfit: '1752.7036018', totalFee: '-22.3570038', totalFundingFee: '-0.136835557' }
p('MYX: +1728.39 (zurück 2298.39 − eingezahlt 570), nicht +881.17', nahe(nettoAusMarge(myx), 2298.3870808 - 570, 0.01) && Math.abs(nettoAusMarge(myx) - nettoAusGewinn(myx.totalRealizedProfit, myx.totalFee, myx.totalFundingFee)) < 2)
p('ohne Marge oder Investition → null (dann die Näherung)', nettoAusMarge({ quoteInvestment: '10' }) === null && nettoAusMarge({ marginBalance: '', quoteInvestment: '10' }) === null && nettoAusMarge(null) === null)
p('Marge 0 ist gültig (Liquidation): ganzer Einsatz weg', nettoAusMarge({ marginBalance: '0', quoteInvestment: '4.09' }) === -4.09)
p('entnommener Gewinn zählt mit', nahe(nettoAusMarge({ marginBalance: '10', quoteInvestment: '10', profitWithdrawn: '0.5' }), 0.5))

console.log('Gespeicherte Antworten: Lücke = |Gebühren| − Funding')
const hier = path.dirname(fileURLToPath(import.meta.url))
const fix = JSON.parse(readFileSync(path.join(hier, '..', 'server', 'fixtures', 'pionex-bot-orders.json'), 'utf8'))
const beendet = fix.data.results.filter((o) => String(o.buOrderData?.status) !== 'running' && String(o.buOrderData?.investCoin).toUpperCase() === 'USDT')
p('mindestens ein beendeter USDT-Bot in der Fixture', beendet.length >= 1)
for (const o of beendet) {
    const d = o.buOrderData
    const m = nettoAusMarge(d), g = nettoAusGewinn(d.totalRealizedProfit, d.totalFee, d.totalFundingFee)
    const liquidiert = d.reasonBy === 'force_liquidation'
    p(`${d.reasonBy}: Marge ${m.toFixed(4)} ${liquidiert ? '≥' : '≈'} Näherung ${g.toFixed(4)}, beide unter totalRealizedProfit ${Number(d.totalRealizedProfit).toFixed(4)}`,
        m < Number(d.totalRealizedProfit) && (liquidiert ? m >= g - 1e-9 : nahe(m, g, 0.01)))
}

console.log('Bereits importierte Trades')
const alt = { id: 't1_0_abc', category: 'bot', botType: 'futures_grid', symbol: 'ZECUSDT', buyQuantity: 5, netProceeds: -13.0891, netSharePL: -13.0891, grossProceeds: -12.4256, grossSharePL: -12.4256, commission: 0.6635, tradingFee: 0.6635, fundingFee: 0, pnlUsdt: -13.0891, netWinsCount: 0, netLossCount: 1, grossWinsCount: 0, grossLossCount: 1 }
const neu = tradeNettoKorrigiert(alt)
p('USDT-M: Netto −13.0891 → −13.7526 (echt: −13.7526), altes Netto wird Brutto', nahe(neu.netProceeds, -13.7526) && nahe(neu.netSharePL, -13.7526) && nahe(neu.grossProceeds, -13.0891) && nahe(neu.pnlUsdt, -13.7526))
p('Gebühr und Funding bleiben, Marke gesetzt, Original unverändert', neu.commission === 0.6635 && neu.fundingFee === 0 && neu.nettoNachGebuehren === true && alt.netProceeds === -13.0891 && !alt.nettoNachGebuehren)
p('zweiter Lauf ändert nichts (idempotent)', tradeNettoKorrigiert(neu) === neu)
const gewinner = tradeNettoKorrigiert({ ...alt, netProceeds: 0.5, netSharePL: 0.5, tradingFee: 0.6, commission: 0.6, fundingFee: 0.02, netWinsCount: 1, netLossCount: 0 })
p('knapper Gewinn wird nach Gebühren zum Verlust (Zähler mit)', nahe(gewinner.netProceeds, -0.08) && gewinner.netWinsCount === 0 && gewinner.netLossCount === 1 && gewinner.grossWinsCount === 1)
p('erhaltenes Funding (+) erhöht das Netto', nahe(tradeNettoKorrigiert({ ...alt, netProceeds: 1, tradingFee: 0.1, commission: 0.1, fundingFee: 0.05 }).netProceeds, 0.95))

const futures = { id: 't1_1_px', category: 'futures', symbol: 'BTCUSDT', netProceeds: 5, tradingFee: 1 }
const spot = { id: 't1_2_sp', category: 'bot', botType: 'spot_grid', netProceeds: 2, tradingFee: 0.1 }
p('reguläre Futures und Spot-Grids bleiben unberührt (dieselbe Referenz)', tradeNettoKorrigiert(futures) === futures && tradeNettoKorrigiert(spot) === spot && !brauchtNettoKorrektur(futures) && !brauchtNettoKorrektur(spot) && istSpotBot('us_token_grid'))

const coinm = { id: 't1_3_cm', category: 'bot', botType: 'futures_grid', coinM: true, marginCoin: 'SOL', einheitUsdt: true, netProceeds: -2.28, netSharePL: -2.28, netCoin: 0.0252, feeCoin: 0.0563, fundingCoin: 0.0057, commission: 4.5, tradingFee: 4.5, fundingFee: 0.4 }
const cm = tradeNettoKorrigiert(coinm)
p('Coin-M: USDT-Netto bleibt (kam schon aus der Marge), netCoin +0.0252 → −0.0254', cm.netProceeds === -2.28 && nahe(cm.netCoin, -0.0254) && nahe(cm.grossCoin, 0.0252) && cm.nettoNachGebuehren === true)

console.log('Tageszeile')
const tag = tagNettoKorrigiert({ trades: [alt, futures], executions: [{ ...alt, trade: alt.id }] })
p('Zeile mit Bot: geändert, P&L neu summiert, Futures-Trade gleich', tag.geaendert && nahe(tag.pAndL.netProceeds, -13.7526 + 5) && tag.trades[1] === futures && nahe(tag.executions[0].netProceeds, -13.7526))
p('Zeile ohne offenen Bot-Trade: nichts zu tun', tagNettoKorrigiert({ trades: [futures, spot, neu] }).geaendert === false && tagNettoKorrigiert(null).geaendert === false)

console.log('Exakter Abgleich mit Pionex')
{
    const id = '11111111-2222-4333-8444-555555555555'
    p('Bot-Kennung aus der Trade-ID', botIdAusTradeId(`t1794700800_3_${id}`) === id && botIdAusTradeId('t1_2') === null && botIdAusTradeId('t1_0_px_42') === 'px_42')
    // liquidierter MYX-Bot: die Näherung der Migration (−177.90) war zu streng, eingezahlt und verloren sind 143.57
    const genaehert = { id: `t1_0_${id}`, category: 'bot', botType: 'futures_grid', symbol: 'MYXUSDT', buyQuantity: 1, netProceeds: -177.9, netSharePL: -177.9, grossProceeds: -93.64, commission: 84.74, tradingFee: 84.74, fundingFee: 0.48, pnlUsdt: -177.9, nettoNachGebuehren: true }
    const ex = tradeAusPionex(genaehert, -143.57)
    p('liquidiert: −177.90 → −143.57, Brutto = Netto + Gebühr − Funding, Marke', nahe(ex.netProceeds, -143.57) && nahe(ex.grossProceeds, -143.57 + 84.74 - 0.48) && nahe(ex.pnlUsdt, -143.57) && ex.nettoAusPionex === true && ex.netLossCount === 1 && ex.commission === 84.74)
    p('zweiter Lauf ändert nichts', tradeAusPionex(ex, -1) === ex && !brauchtPionexAbgleich(ex))
    p('Pionex kennt den Bot nicht mehr: Werte bleiben, Marke «unbekannt»', tradeAusPionex(genaehert, null).netProceeds === -177.9 && tradeAusPionex(genaehert, null).nettoAusPionex === 'unbekannt')
    const cm = tradeAusPionex({ id: 't1_1_cm', category: 'bot', botType: 'futures_grid', coinM: true, netProceeds: -2.28, netCoin: -0.03, feeCoin: 0.0563, fundingCoin: 0.0057 }, -0.0254)
    p('Coin-M: nur der Coin-Wert wird exakt, USDT bleibt', cm.netProceeds === -2.28 && nahe(cm.netCoin, -0.0254) && nahe(cm.grossCoin, -0.0254 + 0.0563 - 0.0057) && cm.nettoAusPionex === true)
    const fut = { id: 't1_2_px', category: 'futures', netProceeds: 5, grossProceeds: 6, commission: 1, symbol: 'BTCUSDT', grossWinsCount: 1, grossLossCount: 0, netWinsCount: 1, netLossCount: 0 }
    const tag = tagAusPionex({ trades: [genaehert, fut], executions: [{ ...genaehert, trade: genaehert.id }] }, new Map([[id, -143.57]]))
    p('Tageszeile: Bot exakt, Futures gleich, Summe neu, Execution mit', tag.geaendert && nahe(tag.trades[0].netProceeds, -143.57) && tag.trades[1] === fut && nahe(tag.pAndL.netProceeds, -138.57) && nahe(tag.executions[0].netProceeds, -143.57))
    p('Zeile ohne offenen Bot-Trade: nichts zu tun', tagAusPionex({ trades: [fut, ex] }, new Map()).geaendert === false)
}

console.log('Laufender Bot: nachgelegte Investition ist kein Gewinn (Widget und Displays, 24.11.2026)')
{
    // Muster vom 15.11.2026: «Investition erhöhen» 9.2 → 19.2; `usdtInvestment` bleibt auf 9.2 stehen
    const auf = { investCoin: 'USDT', usdtInvestment: '9.2', initUsdtInvestment: '9.2', quoteInvestment: '19.2', marginBalance: '19.12', extraMargin: '0' }
    p('USDT-Bot: Investition heute = 19.2, nicht 9.2', investitionHeute(auf) === 19.2)
    p('realisiert −0.08, nicht +9.92', nahe(realisiertLaufend(auf), -0.08))
    p('Extra-Marge zählt zur Basis', nahe(realisiertLaufend({ ...auf, marginBalance: '24.12', extraMargin: '5' }), -0.08))
    p('ausgetretener und entnommener Gewinn zählen zum Gewinn', nahe(realisiertLaufend({ ...auf, profitExited: '0.3', profitWithdrawn: '0.2' }), 0.42))
    p('ohne quoteInvestment bleibt usdtInvestment der Rückfall', investitionHeute({ usdtInvestment: '9.2' }) === 9.2 && investitionHeute({ initUsdtInvestment: '7' }) === 7)
    p('Coin-M: quoteInvestment in der Coin, Rückfall initQuoteInvestment', investitionHeute({ quoteInvestment: '1.5', usdtInvestment: '200' }, true) === 1.5 && investitionHeute({ initQuoteInvestment: '2' }, true) === 2)
    p('ohne Marge → null', realisiertLaufend({ quoteInvestment: '10' }) === null && realisiertLaufend(null) === null)
}

console.log('Coin-M: USDT-Wert der alten Formel (Audit 19.12.2026, H4)')
{
    // Bot in SOL: +0,0456 SOL Ergebnis, alte Formel zählte die nachgelegte Marge als Gewinn
    const roh = { id: 't1_0_B1', symbol: 'SOLUSD', category: 'bot', botType: 'grid', coinM: true, marginCoin: 'SOL', buyQuantity: 1,
        netProceeds: 0.0456, grossProceeds: 0.05, tradingFee: 0.004, commission: 0.004, fundingFee: -0.0004, pnlUsdt: 851.58, quoteCloseP: 84.6 }
    const alt = tradeInUsdt(roh)
    p('Ausgang: alter Wert im Netto', nahe(alt.netProceeds, 851.58) && alt.einheitUsdt === true)
    p('…braucht die Prüfung', brauchtPnlUsdtPruefung(alt))
    const neu = tradePnlUsdtAbgleich(alt, { coinM: true, pnlUsdt: 3.86, quoteCloseP: 84.6 })
    p('Netto = heutige Formel', nahe(neu.netProceeds, 3.86) && nahe(neu.pnlUsdt, 3.86))
    p('Brutto − Gebühr + Funding = Netto', nahe(neu.grossProceeds - neu.commission + neu.fundingFee, neu.netProceeds))
    p('Gebühr und Funding aus den Coin-Werten', nahe(neu.commission, 0.004 * 84.6) && nahe(neu.fundingFee, -0.0004 * 84.6))
    p('Coin-Werte unverändert', neu.netCoin === 0.0456 && neu.grossCoin === 0.05 && neu.feeCoin === 0.004)
    p('alter Wert bleibt für die Rücknahme', nahe(neu.pnlUsdtAlt, 851.58) && neu.pnlUsdtStand === PNL_USDT_STAND)
    p('Gewinnzähler folgen dem neuen Netto', neu.netWinsCount === 1 && nahe(neu.netWins, 3.86))
    p('zweiter Lauf ändert nichts', tradePnlUsdtAbgleich(neu, { coinM: true, pnlUsdt: 99 }) === neu && !brauchtPnlUsdtPruefung(neu))
    const gleich = tradePnlUsdtAbgleich(alt, { coinM: true, pnlUsdt: 851.581 })
    p('gleicher Wert: nur die Marke', nahe(gleich.netProceeds, 851.58) && gleich.pnlUsdtAlt === undefined && gleich.pnlUsdtStand === PNL_USDT_STAND)
    p('Pionex kennt den Bot nicht mehr: nichts ändern', tradePnlUsdtAbgleich(alt, null).netProceeds === alt.netProceeds && tradePnlUsdtAbgleich(alt, null).pnlUsdtStand === 'unbekannt')
    p('pnlUsdt 0 bei Coin-Ergebnis ≠ 0 gilt als nicht gemessen', tradePnlUsdtAbgleich(alt, { pnlUsdt: 0 }).netProceeds === alt.netProceeds)
    p('USDT-Bot und Spot-Grid brauchen sie nicht', !brauchtPnlUsdtPruefung({ category: 'bot', botType: 'grid', einheitUsdt: true }) && !brauchtPnlUsdtPruefung({ category: 'bot', botType: 'spot_grid', coinM: true, einheitUsdt: true }))
    const tag = tagAusPionex({ trades: [{ ...alt, nettoAusPionex: true, coinMGeprueft: true }], executions: [] }, new Map(), new Map([['B1', { coinM: true, pnlUsdt: 3.86, quoteCloseP: 84.6 }]]))
    p('Tageszeile: geändert, Tagessumme folgt', tag.geaendert && nahe(tag.pAndL.netProceeds, 3.86))
    // Zwangsliquidierter BTC-Bot (22.03.2026): Import ohne USDT-Wert und Kurs → zählte mit 0 als Gewinner
    const leer = tradeInUsdt({ ...roh, marginCoin: 'BTC', netProceeds: -0.00004, grossProceeds: -0.0000091569, tradingFee: 0.0000309443, commission: 0.0000309443, fundingFee: 0.0000001013, pnlUsdt: 0, quoteCloseP: undefined })
    p('Ausgang: ohne USDT-Wert, zählt 0 als Gewinner', leer.ohneUsdt === true && leer.netProceeds === 0 && leer.netWinsCount === 1)
    const voll = tradePnlUsdtAbgleich(leer, { coinM: true, pnlUsdt: -2.749866, quoteCloseP: 67773.55 })
    p('ohneUsdt wird nachgetragen: −2.75, Verlierer, Marke weg', nahe(voll.netProceeds, -2.749866) && voll.netLossCount === 1 && voll.netWinsCount === 0 && !voll.ohneUsdt)
    p('…Gebühr zum Schlusskurs, Identität stimmt', nahe(voll.commission, 0.0000309443 * 67773.55) && nahe(voll.grossProceeds - voll.commission + voll.fundingFee, voll.netProceeds))
    p('…zweiter Lauf ändert nichts', !brauchtPnlUsdtPruefung(voll))
    p('…kennt Pionex keinen Wert, bleibt die Lücke', tradePnlUsdtAbgleich(leer, { pnlUsdt: 0 }).ohneUsdt === true && tradePnlUsdtAbgleich(leer, null).netProceeds === 0)
}

console.log(`\n${ok} bestanden, ${fehl} fehlgeschlagen`)
process.exit(fehl ? 1 : 0)
