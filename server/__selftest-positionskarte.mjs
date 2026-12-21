/**
 * Positionskarte: Liquidation, Marktpreis, Marge und Schlusszeit je Börse
 * (Gegenaudit 02.1, 02.2, CL-02-1, CL-03-1 — 21.12.2026).
 *
 *   node server/__selftest-positionskarte.mjs
 *
 * Bis hierher stand bei regulären Positionen der MARKTPREIS unter «Liquidation»,
 * die Adapter füllten einen fehlenden Preis mit dem jeweils anderen, Bitgets
 * Marge (marginSize) kam als 0 an, ein XRP-Bot ohne liquidationPrice zeigte keine
 * Liquidation, und eine über position-history gebuchte Bitget-Position trug die
 * Eröffnung als Schlusszeit. Reine Funktionen, echte Fixtures, kein Netz.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

process.env.DB_FILE = process.env.AT_DB_FILE = path.join(os.tmpdir(), `at-poskarte-${process.pid}.db`)
process.env.AT_SECRET = process.env.AT_SECRET || 'selbsttest-positionskarte-geheimnis-0123456789'

const bitget = await import('./bitget-api.js')
const bitunix = await import('./bitunix-api.js')
const { liqLaufenderBot } = await import('./pionex-api.js')

let ok = 0, fail = 0
const pruefe = (name, b, z = '') => { if (b) { ok++; console.log(`  ✓ ${name}`) } else { fail++; console.log(`  ✗ ${name}${z ? ' — ' + z : ''}`) } }
const lies = (n) => JSON.parse(fs.readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8'))

// 02.1 / CL-02-1: Bitget
const bg = bitget.normalizeOpenPosition({ positionId: '1', symbol: 'BTCUSDT', holdSide: 'long', openPriceAvg: '95000', markPrice: '100000', liquidationPrice: '70000', marginSize: '50', total: '0.01' })
pruefe('Bitget: Liquidation 70000', Number(bg.liqPrice) === 70000, String(bg.liqPrice))
pruefe('Bitget: Marktpreis 100000', Number(bg.markPrice) === 100000)
pruefe('Bitget: Marge aus marginSize 50', bg.margin === 50, String(bg.margin))
const bgOhneMark = bitget.normalizeOpenPosition({ positionId: '2', symbol: 'BTCUSDT', holdSide: 'long', liquidationPrice: '70', total: '1' })
pruefe('Bitget ohne Marktpreis: kein Liquidationspreis als Mark', !(Number(bgOhneMark.markPrice) > 0))

// 02.1: Bitunix
const bx = bitunix.normalizeOpenPosition({ positionId: '3', symbol: 'ETHUSDT', side: 'LONG', markPrice: '100', liqPrice: '70' })
pruefe('Bitunix: Liquidation 70, Mark 100', Number(bx.liqPrice) === 70 && Number(bx.markPrice) === 100)
const bxOhneLiq = bitunix.normalizeOpenPosition({ positionId: '4', symbol: 'ETHUSDT', side: 'LONG', markPrice: '100' })
pruefe('Bitunix ohne Liq: Marktpreis wird nicht zur Liquidation', !(Number(bxOhneLiq.liqPrice) > 0))

// 02.2: Bitget position-history
const zu = bitget.normalizeClosedPosition({ ctime: '1781125200000', utime: '1781298600000' })
pruefe('Bitget geschlossen: Schluss aus utime', String(zu.mtime) === '1781298600000')

// CL-03-1: Pionex-Bots wie die Bot-Seite
const xrp = lies('pionex-bot-xrp-2026-11-15.json')
const xrpBot = { buOrderId: 'xrp', buOrderType: 'futures_grid', base: 'XRP.PERP', quote: 'USDT', buOrderData: xrp.buOrderData }
const lx = liqLaufenderBot(xrpBot, 0.959)
pruefe('XRP long (liquidationPrice "0"): 0.5612', Math.abs(lx - 0.5612) < 0.001, String(lx))
const sui = lies('pionex-bot-orders.json').data.results.find((o) => String(o.base).startsWith('SUI'))
const ls = liqLaufenderBot(sui, null)
pruefe('SUI (nur liquidationPrice): 1.0397', Math.abs(ls - 1.0397) < 0.001, String(ls))

// Karte: Liquidation nicht mehr aus dem Marktpreis
const vue = fs.readFileSync(new URL('../src/views/Incoming.vue', import.meta.url), 'utf8')
pruefe('Karte: kein «Liquidation» aus pos.markPrice', !/t\('incoming\.liquidation'\) \}\} \{\{ parseFloat\(pos\.markPrice/.test(vue))
const inc = fs.readFileSync(new URL('../src/utils/incoming.js', import.meta.url), 'utf8')
pruefe('Sync: Marktpreis ohne Rückfall auf den Liquidationspreis', !/markPrice \?\? apiPos\.mark_price \?\? apiPos\.liqPrice/.test(inc))

for (const f of [process.env.DB_FILE, `${process.env.DB_FILE}-wal`, `${process.env.DB_FILE}-shm`]) fs.rmSync(f, { force: true })
console.log(`\n${ok} bestanden, ${fail} fehlgeschlagen`)
process.exit(fail ? 1 : 0)
