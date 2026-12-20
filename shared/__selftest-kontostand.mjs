/**
 * Selbsttest: Kontostand je Börse (shared/kontostand.js) — eine Regel für die
 * Dashboard-Karte und den KI-Agenten. Bis 10/2026 nahm der Agent bei einem
 * Börseneintrag ohne `start` die alte Sammel-Einzahlung, das Journal 0.
 *
 * Aufruf: node shared/__selftest-kontostand.mjs
 */
import { kontostand, nettoHauptkonto, unterkontoStand, offenVerbuchtSumme } from './kontostand.js'
import { kontostand as ausDashboard } from '../src/components/dashboard/rechnung.js'

let ok = 0, fehler = 0
const pruefe = (bed, text) => { if (bed) { ok++; console.log('  ✓ ' + text) } else { fehler++; console.log('  ✗ ' + text) } }

pruefe(ausDashboard === kontostand, 'Dashboard-Karte nutzt dieselbe Funktion')

const k = kontostand({ benutzer: { balances: { bitget: { start: 1000 } }, startBalance: 500 }, broker: 'bitget', allTimeNetPnL: 250, positionen: [], bonus: 0 })
pruefe(k.start === 1000 && k.aktuell === 1250, 'Start der Börse + Netto-Ergebnis')

const ohneStart = kontostand({ benutzer: { balances: { bitget: {} }, startBalance: 500 }, broker: 'bitget', allTimeNetPnL: 250 })
pruefe(ohneStart === null, 'Börseneintrag ohne Start: kein Stand (nicht die Sammel-Einzahlung)')

const alt = kontostand({ benutzer: { balances: {}, startBalance: 500 }, broker: 'pionex', allTimeNetPnL: -100 })
pruefe(alt.start === 500 && alt.aktuell === 400, 'ohne Börseneintrag: die alte Sammel-Einzahlung')

const mitPos = kontostand({
    benutzer: { balances: { bitunix: { start: 100 } } }, broker: 'bitunix', allTimeNetPnL: 0, bonus: 5,
    positionen: [{ status: 'open', broker: 'bitunix', unrealizedPNL: 10 }, { status: 'open', broker: 'bitget', unrealizedPNL: 99 }],
})
pruefe(mitPos.aktuell === 115 && mitPos.pnl === 10, 'offene Positionen der Börse und Bonus im Stand, Bonus nicht im Ergebnis')

// Audit M3: was die offene Position das Wallet schon gekostet hat
const offene = [
    { status: 'open', broker: 'bitunix', unrealizedPNL: -9, bitunixData: { realizedPNL: '-0.277' } },
    { status: 'open', broker: 'bitunix', unrealizedPNL: -0.65, bitunixData: { realizedPNL: '-0.365' } },
    { status: 'open', broker: 'bitunix', unrealizedPNL: 5, bitunixData: { realizedPNL: '-1', unterkonto: '716' } },
    { status: 'pending_evaluation', broker: 'bitunix', unrealizedPNL: 0, bitunixData: { realizedPNL: '-50' } },
    { status: 'open', broker: 'bitget', unrealizedPNL: 1, bitunixData: { realizedPNL: '-3' } },
]
const m3 = kontostand({ benutzer: { balances: { bitunix: { start: 1000 } } }, broker: 'bitunix', allTimeNetPnL: -500, positionen: offene, bonus: 0 })
pruefe(Math.abs(m3.offenVerbucht + 0.642) < 1e-9 && Math.abs(m3.aktuell - (1000 - 500 - 9.65 - 0.642)) < 1e-9, 'Gebühr und Funding offener Hauptkonto-Positionen gehen vom Stand ab')
pruefe(offenVerbuchtSumme(offene, 'bitget') === 0, '…nur Bitunix liefert den Wert')
const uk = unterkontoStand({ uid: '716', konto: { betrag: 20, seit: 1 }, ergebnisse: [], positionen: offene })
pruefe(Math.abs(uk.aktuell - 24) < 1e-9 && uk.offenVerbucht === -1, '…beim Unterkonto ebenso')

const tage = [
    { pAndL: { netProceeds: 10 }, trades: [{ netProceeds: 12 }, { netProceeds: -2, unterkonto: '716' }] },
    { pAndL: { netProceeds: -5 }, trades: [{ netProceeds: -5 }] },
    { pAndL: 'kaputt', trades: null },
]
pruefe(Math.abs(nettoHauptkonto(tage) - 7) < 1e-12, 'Σ Netto fürs Hauptkonto: Unterkonto-Trades zählen nicht mit')
pruefe(nettoHauptkonto(null) === 0, '…ohne Tage 0')

console.log(`kontostand: ${ok} bestanden, ${fehler} fehlgeschlagen`)
process.exit(fehler ? 1 : 0)
