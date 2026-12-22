/** Selbsttest: Trade-Ring mit Vorlauf (Gegenaudit 22a, CL-22-1). Aufruf: node src/utils/__selftest-trade-ring.mjs */
import { TradeRing } from './tradeRing.js'
let ok = 0, fehl = 0
const p = (n, b, z = '') => { if (b) { ok++; console.log(`  ✓ ${n}`) } else { fehl++; console.error(`  ✗ ${n} ${z}`) } }
const ring = (cap, von, bis) => { const r = new TradeRing(cap); for (let t = von; t <= bis; t++) r.push(t, 100 + t, 1, t % 2); return r }
const zeiten = (r) => Array.from({ length: r.count }, (_, i) => r.ts[r.idxFromEnd(r.count - 1 - i)])

const a = ring(100, 50, 60)
a.stelleVoran(ring(100, 1, 55))
p('Vorlauf davor, Überlappung einmal, aufsteigend', JSON.stringify(zeiten(a)) === JSON.stringify(Array.from({ length: 60 }, (_, i) => i + 1)))
p('Preis und Seite wandern mit', a.price[a.idxFromEnd(59)] === 101 && a.buy[a.idxFromEnd(59)] === 1 && a.buy[a.idxFromEnd(58)] === 0)
p('ältester Eintrag', a.aeltester() === 1 && new TradeRing(5).aeltester() === 0)
const eng = ring(10, 50, 55)
eng.stelleVoran(ring(100, 1, 49))
p('passt nicht alles: die ältesten fallen weg, live bleibt', JSON.stringify(zeiten(eng)) === JSON.stringify([46, 47, 48, 49, 50, 51, 52, 53, 54, 55]))
const voll = ring(10, 41, 55)
voll.stelleVoran(ring(100, 1, 40))
p('voller Ring bleibt, wie er ist', JSON.stringify(zeiten(voll)) === JSON.stringify([46, 47, 48, 49, 50, 51, 52, 53, 54, 55]))
const leer = new TradeRing(10); leer.stelleVoran(ring(100, 1, 5))
p('leerer Ring übernimmt alles', leer.count === 5)
console.log(`\n${ok} bestanden, ${fehl} fehlgeschlagen`); process.exit(fehl ? 1 : 0)
