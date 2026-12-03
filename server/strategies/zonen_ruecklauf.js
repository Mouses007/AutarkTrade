/**
 * Zonen-Rücklauf — Einstieg beim ersten Rücklauf in eine frische Lücke oder einen frischen
 * Block des Zonenradars (`shared/zonenradar.js`, dieselbe Rechnung wie der Chart-Indikator).
 *
 *   Zone       eine Lücke (drei Kerzen, Platz zwischen Kerze 1 und 3) oder ein Block (letzte
 *              Gegenkerze vor dem Bruch eines Swings). Aufwärts-Zone = Long, abwärts = Short.
 *   Setup      entsteht mit der Kerze, die die Zone vollständig macht.
 *   Einstieg   Limit an der nahen Kante (Long: Oberkante), gültig `maxWarteKerzen` Kerzen.
 *   Stop       hinter der fernen Kante, `stopPufferAtr` × ATR(14) Abstand.
 *   Ziel       `tpRR` × Risiko; Break-even ab `breakEvenAtR`; Zeitausstieg `maxHoldCandles`.
 *   Filter     Mindesthöhe der Zone in ATR (zu flache bringen nur Gebühren), optional der
 *              Trendwächter an der Entstehungskerze.
 *
 * detect() ist eine REINE Funktion: keine DB, kein Netz, kein Date.now().
 */
import { zonenradar } from '../../shared/zonenradar.js'
import { atr, trendWaechter } from './indicators.js'

export const DETECTOR_VERSION = 1

export const INVALID_REASONS = {
    NICHT_GEFUELLT: 'limit_expired',
    STOP_UNGUELTIG: 'invalid_stop',
    TREND_WAECHTER: 'trend_guard_filter',
    ZU_FLACH: 'zone_too_small',
}

const params = [
    // ── Zonen ─────────────────────────────────────────────────
    {
        key: 'zonenArt', type: 'select', default: 'beide', group: 'structure',
        options: [{ value: 'beide', labelKey: 'strategies.zonen_ruecklauf.artBeide' },
                  { value: 'luecke', labelKey: 'strategies.zonen_ruecklauf.artLuecke' },
                  { value: 'block', labelKey: 'strategies.zonen_ruecklauf.artBlock' }],
    },
    { key: 'swingLaenge', type: 'integer', default: 5, min: 1, max: 50, step: 1, group: 'structure' },
    { key: 'minHoeheAtr', type: 'number', default: 0.3, min: 0, max: 5, step: 0.05, group: 'structure' },
    // ── Filter ────────────────────────────────────────────────
    { key: 'trendWaechterFilter', type: 'boolean', default: false, group: 'filter' },
    { key: 'twLaenge', type: 'integer', default: 10, min: 2, max: 100, step: 1, group: 'filter' },
    { key: 'twFaktor', type: 'number', default: 3, min: 0.5, max: 10, step: 0.1, group: 'filter' },
    {
        key: 'direction', type: 'select', default: 'both', group: 'filter',
        options: [{ value: 'both', labelKey: 'strategies.zonen_ruecklauf.dirBoth' },
                  { value: 'long', labelKey: 'strategies.zonen_ruecklauf.dirLong' },
                  { value: 'short', labelKey: 'strategies.zonen_ruecklauf.dirShort' }],
    },
    // ── Einstieg ──────────────────────────────────────────────
    { key: 'maxWarteKerzen', type: 'integer', default: 30, min: 1, max: 500, step: 1, group: 'entry' },
    { key: 'scanWindowCandles', type: 'integer', default: 3, min: 1, max: 50, step: 1, group: 'entry' },
    // ── Ausstieg ──────────────────────────────────────────────
    { key: 'stopPufferAtr', type: 'number', default: 0.1, min: 0, max: 3, step: 0.05, group: 'exit' },
    { key: 'tpRR', type: 'number', default: 2, min: 0.5, max: 10, step: 0.25, group: 'exit' },
    { key: 'breakEvenAtR', type: 'number', default: 0, min: 0, max: 10, step: 0.1, group: 'exit' },
    { key: 'maxHoldCandles', type: 'integer', default: 0, min: 0, max: 2000, step: 1, group: 'exit' },
]

const paramGroups = [
    { id: 'structure', labelKey: 'strategies.groups.structure' },
    { id: 'filter', labelKey: 'strategies.groups.filter' },
    { id: 'entry', labelKey: 'strategies.groups.entry' },
    { id: 'exit', labelKey: 'strategies.groups.exit' },
]

function detect({ candles, params: p, openSetups = [], knownSetupKeys = [] }) {
    const setups = []
    const events = []
    const diagnostics = { sweepsFound: 0, setupsCreated: 0, rejected: {}, rejections: [] }
    const reject = (reason, key) => {
        diagnostics.rejected[reason] = (diagnostics.rejected[reason] || 0) + 1
        diagnostics.rejections.push({ reason, key })
    }
    if (!Array.isArray(candles) || candles.length < 60) return { setups, events, diagnostics }
    const n = candles.length
    const a = atr(candles, 14)

    // ══ Phase A: neue Zonen der letzten Kerzen ════════════════════════════
    const ab = Math.max(0, n - p.scanWindowCandles)
    const r = zonenradar(candles, {
        luecken: p.zonenArt !== 'block', bloecke: p.zonenArt !== 'luecke', umkehren: false, breaker: false,
        gleich: false, griffe: false, swingLaenge: p.swingLaenge, lueckeMinAtr: 0, maxJeArt: 100000,
        maxHistorie: n, neuAb: ab,
    })
    const tw = p.trendWaechterFilter ? trendWaechter(candles, { period: p.twLaenge, mult: p.twFaktor }).richtung : null
    const idx = new Map(candles.map((k, i) => [k.t, i]))
    const bekannt = new Set(knownSetupKeys)
    for (const s of openSetups) bekannt.add(`${s.direction}|${s.obCandleTime}`)

    for (const z of r.alleZonen) {
        const i = idx.get(z.entstehT)
        if (i == null || i < ab) continue
        // Die Ursprungsrolle zählt: eine Zone, die an ihrer ersten Kerze schon umgekehrt ist, gibt es nicht.
        const dir = z.seite
        if (p.direction !== 'both' && dir !== p.direction) continue
        const key = `${dir}|${z.vonT}`
        if (bekannt.has(key)) continue
        // Den Schlüssel erst mit dem Setup vergeben: eine Lücke und ein Block können an derselben
        // Kerze beginnen — eine abgelehnte (zu flache) Lücke darf den Block nicht sperren.
        diagnostics.sweepsFound++
        const atrW = a[i]
        if (atrW == null || (z.oben - z.unten) < p.minHoeheAtr * atrW) { reject(INVALID_REASONS.ZU_FLACH, key); continue }
        if (tw && tw[i] !== (dir === 'long' ? 1 : -1)) { reject(INVALID_REASONS.TREND_WAECHTER, key); continue }
        const long = dir === 'long'
        const entry = long ? z.oben : z.unten
        const stopLoss = long ? z.unten - p.stopPufferAtr * atrW : z.oben + p.stopPufferAtr * atrW
        const risiko = Math.abs(entry - stopLoss)
        if (!(risiko > 0)) { reject(INVALID_REASONS.STOP_UNGUELTIG, key); continue }
        const takeProfit = long ? entry + p.tpRR * risiko : entry - p.tpRR * risiko
        bekannt.add(key)
        setups.push({
            direction: dir,
            status: 'waiting_retest',
            sweepLevel: entry,
            sweepPrice: candles[i].c,
            sweepCandleTime: z.entstehT,
            obHigh: z.oben,
            obLow: z.unten,
            obCandleTime: z.vonT,
            impulseExtreme: stopLoss,
            entry,
            stopLoss,
            takeProfit,
            rr: p.tpRR,
            confirmations: { zone: z.art, hoeheAtr: Number(((z.oben - z.unten) / atrW).toFixed(2)) },
            detectorVersion: DETECTOR_VERSION,
            watchFrom: z.entstehT,
            tradeableFrom: z.entstehT,
        })
        diagnostics.setupsCreated++
    }

    // ══ Phase B: Limit an der nahen Kante ═════════════════════════════════
    for (const s of openSetups) {
        if (s.status !== 'waiting_retest' && s.status !== 'armed') continue
        const seit = Number(s.watchFrom) || 0
        const start = candles.findIndex((c) => c.t > seit)
        if (start === -1) continue
        const long = s.direction === 'long'
        let erledigt = false
        for (let j = start; j < n && j < start + p.maxWarteKerzen; j++) {
            const k = candles[j]
            if (long ? k.l <= s.entry : k.h >= s.entry) {
                events.push({ id: s.id, status: 'triggered', triggeredAt: k.t, candleTime: k.t,
                    entry: s.entry, stopLoss: s.stopLoss, takeProfit: s.takeProfit, rr: s.rr, confirmations: s.confirmations || {} })
                erledigt = true
                break
            }
        }
        if (!erledigt && n - start >= p.maxWarteKerzen) {
            events.push({ id: s.id, status: 'expired', invalidReason: INVALID_REASONS.NICHT_GEFUELLT,
                candleTime: candles[Math.min(n - 1, start + p.maxWarteKerzen - 1)].t })
        }
    }
    return { setups, events, diagnostics }
}

export default {
    id: 'zonen_ruecklauf',
    name: 'Zonen-Rücklauf',
    description: 'Limit an der Kante einer frischen Lücke oder eines frischen Blocks (Zonenradar), Stop hinter der Zone, Ziel in R. Gemessen 2022–2026 auf BTC/ETH/SOL: ohne Kante (Ø R negativ) — ein Ausgangspunkt für eigene Filter, keine fertige Strategie.',
    version: DETECTOR_VERSION,
    // GEMESSEN 26.11.2026 (BTC/ETH/SOL, je zwei Jahre 2022–24 und 2024–26, Vorgaben, Kosten-
    // Vorgaben des Labors): jeder Rücklauf in jede frische Zone hat keine Kante. 4h Ø R −0,14
    // bis −0,01 (ein Lauf +0,01 mit Trendwächter), 1h −0,19 bis −0,06, 15m −0,12 bis −0,46
    // (bis −98 % Konto). Der Trendwächter-Filter ändert daran wenig. Ohne weiteren Filter ist
    // das kein Handelssystem — 15m ist deshalb gesperrt.
    supportedTimeframes: ['1h', '4h'],
    warmupCandles: 300,
    params,
    paramGroups,
    detect,
}
