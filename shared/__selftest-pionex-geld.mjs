/**
 * Pionex-Geldfelder: Schnellimport und Live-Pfad rechnen gleich (Gegenaudit B1, 21.12.2026).
 *
 *   node shared/__selftest-pionex-geld.mjs
 *
 * Zusätzlich ein Textprüfung: beide Buchungswege rufen `pionexGeldfelder` auf und
 * rechnen Pionex nicht mehr selbst.
 */
import fs from 'node:fs'
import { pionexGeldfelder, istPionexSpot } from './pionexGeld.js'

let ok = 0, fail = 0
const pruefe = (name, b, z = '') => { if (b) { ok++; console.log(`  ✓ ${name}`) } else { fail++; console.log(`  ✗ ${name}${z ? ' — ' + z : ''}`) } }
const nahe = (a, b) => Math.abs(a - b) < 1e-9

// Werte des Golden Master (src/utils/__selftest-journal.mjs, Bot 8)
const spot = { botType: 'spot_grid', spotGrid: true, gridProfit: '12.5', realizedProfit: '-3.25', totalFeeInQuote: '1.75', usdtInvestment: '800' }
const g = pionexGeldfelder(spot)
pruefe('Spot: netto 9.25', nahe(g.netPL, 9.25), String(g.netPL))
pruefe('Spot: brutto 11.00', nahe(g.grossPL, 11), String(g.grossPL))
pruefe('Spot: Gebühr 1.75, Funding 0', nahe(g.fee, 1.75) && g.fundingFee === 0)
pruefe('Spot: Menge 800', g.menge === 800)
const verlust = pionexGeldfelder({ ...spot, realizedProfit: '-300' })
pruefe('Spot mit Positionsverlust −300: −287.50 (Verlust)', nahe(verlust.netPL, -287.5), String(verlust.netPL))
// Live-Pfad: normalizeBotOrder setzt totalRealizedProfit: undefined — darf nicht auf gridProfit fallen
const live = pionexGeldfelder({ ...spot, totalRealizedProfit: undefined, totalFundingFee: undefined })
pruefe('Live-Form (totalRealizedProfit undefined) ergibt dasselbe', nahe(live.netPL, 9.25) && nahe(live.fee, 1.75))
const ohneGebuehr = pionexGeldfelder({ botType: 'spot_grid', gridProfit: '5', realizedProfit: '0' })
pruefe('Spot ohne Gebührenfeld: unbekannt, nicht still 0', ohneGebuehr.gebuehrUnbekannt === true)
pruefe('Spot-Merkmal: token_grid', istPionexSpot({ botType: 'us_token_grid' }))

const fg = pionexGeldfelder({ botType: 'futures_grid', buOrderId: 'x', nettoBot: '7.5', totalFee: '1', totalFundingFee: '-0.5' })
pruefe('Futures-Grid: netto aus der Marge', nahe(fg.netPL, 7.5) && nahe(fg.grossPL, 9))
const reg = pionexGeldfelder({ positionId: 'p', realizedPnl: '-7.5', fee: '1.1', fundingFee: '-0.4' })
pruefe('regulär: Wallet-Delta netto', !reg.bot && nahe(reg.netPL, -7.5) && nahe(reg.grossPL, -6))

for (const datei of ['src/utils/quickImport.js', 'src/utils/incoming.js']) {
    const t = fs.readFileSync(new URL(`../${datei}`, import.meta.url), 'utf8')
    pruefe(`${datei} nutzt pionexGeldfelder`, /pionexGeldfelder\(/.test(t))
    pruefe(`${datei} rechnet Pionex-Netto nicht mehr selbst`, !/nettoAusGewinn\(/.test(t))
}

console.log(`\n${ok} bestanden, ${fail} fehlgeschlagen`)
process.exit(fail ? 1 : 0)
