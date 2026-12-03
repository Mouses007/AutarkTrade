/**
 * Profilverschiebung — Einstieg, wenn der Handel den Wertbereich des vorigen Swings verlässt.
 *
 * Signal aus `shared/profilverschiebung.js`, derselben Rechnung wie der Chart-Indikator
 * „Profilverschiebung": je Abschnitt von Swing zu Swing ein Volumenprofil; liegt der POC
 * des laufenden Abschnitts über der VAH des vorigen und schliesst die Kerze darüber,
 * ist das ein Long (Short gespiegelt unter der VAL).
 *
 *   Einstieg   Marktorder zur Eröffnung der Folgekerze (das Signal steht erst mit dem
 *              Schluss der Signalkerze fest).
 *   Stop       am POC des vorigen Abschnitts (Vorgabe), jenseits seiner Value Area oder
 *              im ATR-Abstand — jeweils mit Puffer.
 *   Ziel       `tpRR` × Risiko; Break-even ab `breakEvenAtR`; Zeitausstieg `maxHoldCandles`.
 *   Filter     optional der Trendwächter (Long nur über, Short nur unter seiner Linie).
 *
 * Ein Setup je Abschnitt und Seite: der Schlüssel ist Seite + Beginn des laufenden
 * Abschnitts (`obCandleTime`), die Zone im Chart ist die vorige Value Area.
 *
 * detect() ist eine REINE Funktion: keine DB, kein Netz, kein Date.now().
 */
import { profilverschiebung } from '../../shared/profilverschiebung.js'
import { trendWaechter } from './indicators.js'

export const DETECTOR_VERSION = 1

export const INVALID_REASONS = {
    STOP_UNGUELTIG: 'invalid_stop',
    TREND_WAECHTER: 'trend_guard_filter',
}

const MARKT = 'market'

const params = [
    // ── Profil ────────────────────────────────────────────────
    { key: 'swingLaenge', type: 'integer', default: 6, min: 2, max: 50, step: 1, group: 'structure' },
    { key: 'zeilen', type: 'integer', default: 30, min: 5, max: 200, step: 1, group: 'structure' },
    { key: 'vaProzent', type: 'number', default: 70, min: 10, max: 99, step: 1, group: 'structure' },
    { key: 'minKerzen', type: 'integer', default: 5, min: 2, max: 100, step: 1, group: 'structure' },
    // ── Filter ────────────────────────────────────────────────
    { key: 'trendWaechterFilter', type: 'boolean', default: false, group: 'filter' },
    { key: 'twLaenge', type: 'integer', default: 10, min: 2, max: 100, step: 1, group: 'filter' },
    { key: 'twFaktor', type: 'number', default: 3, min: 0.5, max: 10, step: 0.1, group: 'filter' },
    {
        key: 'direction', type: 'select', default: 'both', group: 'filter',
        options: [{ value: 'both', labelKey: 'strategies.profilverschiebung.dirBoth' },
                  { value: 'long', labelKey: 'strategies.profilverschiebung.dirLong' },
                  { value: 'short', labelKey: 'strategies.profilverschiebung.dirShort' }],
    },
    // Nur Signale der letzten N Kerzen werden angelegt (ältere sind vorbei).
    { key: 'scanWindowCandles', type: 'integer', default: 3, min: 1, max: 50, step: 1, group: 'entry' },
    // ── Ausstieg ──────────────────────────────────────────────
    {
        key: 'stopArt', type: 'select', default: 'poc', group: 'exit',
        options: [{ value: 'poc', labelKey: 'strategies.profilverschiebung.stopPoc' },
                  { value: 'va', labelKey: 'strategies.profilverschiebung.stopVa' },
                  { value: 'atr', labelKey: 'strategies.profilverschiebung.stopAtrOpt' }],
    },
    { key: 'stopAtr', type: 'number', default: 1.5, min: 0.2, max: 10, step: 0.1, group: 'exit' },
    { key: 'stopPufferAtr', type: 'number', default: 0.1, min: 0, max: 3, step: 0.05, group: 'exit' },
    { key: 'tpRR', type: 'number', default: 2, min: 0.5, max: 10, step: 0.25, group: 'exit' },
    { key: 'breakEvenAtR', type: 'number', default: 1, min: 0, max: 10, step: 0.1, group: 'exit' },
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

    // ══ Phase A: neue Setups ══════════════════════════════════════════════
    const ab = Math.max(0, n - p.scanWindowCandles)
    const r = profilverschiebung(candles, {
        swingLaenge: p.swingLaenge, zeilen: p.zeilen, va: p.vaProzent, minKerzen: p.minKerzen,
        stopArt: p.stopArt, stopAtr: p.stopAtr, stopPufferAtr: p.stopPufferAtr,
        maxHistorie: n, pruefenAb: ab, strengAb: true,
    })
    const tw = p.trendWaechterFilter ? trendWaechter(candles, { period: p.twLaenge, mult: p.twFaktor }).richtung : null
    const bekannt = new Set(knownSetupKeys)
    for (const s of openSetups) bekannt.add(`${s.direction}|${s.obCandleTime}`)

    for (const s of r.signale) {
        if (s.i < ab) continue
        if (p.direction !== 'both' && s.seite !== p.direction) continue
        const key = `${s.seite}|${s.abschnittT}`
        if (bekannt.has(key)) continue
        bekannt.add(key)
        diagnostics.sweepsFound++
        // Gegen den Trendwächter: das Setup entsteht trotzdem und wird sofort verworfen — so
        // ist der Abschnitt erledigt und meldet nicht Kerzen später noch einmal (der Chart
        // zeigt je Abschnitt und Seite nur das erste Signal).
        const twGegen = Boolean(tw && tw[s.i] !== (s.seite === 'long' ? 1 : -1))
        const k = candles[s.i]
        setups.push({
            direction: s.seite,
            status: 'waiting_retest',
            sweepLevel: s.seite === 'long' ? s.vorher.vah : s.vorher.val,
            sweepPrice: k.c,
            sweepCandleTime: k.t,
            // Zone im Chart: die vorige Value Area, ab Beginn des laufenden Abschnitts
            obHigh: s.vorher.vah,
            obLow: s.vorher.val,
            obCandleTime: s.abschnittT,
            impulseExtreme: s.stop,
            // Vorläufig: der echte Einstieg ist die Eröffnung der Folgekerze
            entry: k.c,
            stopLoss: s.stop,
            takeProfit: 0,
            rr: 0,
            signalT: k.t,
            twGegen,
            confirmations: {
                entryTrigger: MARKT,
                pocVorher: Number(s.vorher.poc.toPrecision(8)),
                vah: Number(s.vorher.vah.toPrecision(8)),
                val: Number(s.vorher.val.toPrecision(8)),
            },
            detectorVersion: DETECTOR_VERSION,
            watchFrom: k.t,
            tradeableFrom: k.t,
        })
        diagnostics.setupsCreated++
    }

    // ══ Phase B: Markt-Einstieg zur Eröffnung der Folgekerze ══════════════
    for (const s of openSetups) {
        if (s.status !== 'waiting_retest' && s.status !== 'armed') continue
        if (s.twGegen) {
            events.push({ id: s.id, status: 'invalidated', invalidReason: INVALID_REASONS.TREND_WAECHTER, candleTime: s.signalT || s.watchFrom })
            continue
        }
        const seit = Number(s.watchFrom || s.obCandleTime) || 0
        const j = candles.findIndex((c) => c.t > seit)
        if (j === -1) continue
        const k = candles[j]
        const entry = k.o
        const long = s.direction === 'long'
        // Eröffnet die Kerze schon jenseits des Stops, gibt es keinen sinnvollen Einstieg.
        if (long ? !(entry > s.stopLoss) : !(entry < s.stopLoss)) {
            events.push({ id: s.id, status: 'invalidated', invalidReason: INVALID_REASONS.STOP_UNGUELTIG, candleTime: k.t })
            continue
        }
        const risiko = Math.abs(entry - s.stopLoss)
        const takeProfit = p.tpRR > 0 ? (long ? entry + p.tpRR * risiko : entry - p.tpRR * risiko) : 0
        events.push({
            id: s.id, status: 'triggered', triggeredAt: k.t, candleTime: k.t,
            entry, stopLoss: s.stopLoss, takeProfit, rr: p.tpRR,
            entryAtOpen: true,
            confirmations: { ...(s.confirmations || {}), entryTrigger: MARKT },
        })
    }

    return { setups, events, diagnostics }
}

export default {
    id: 'profilverschiebung',
    name: 'Profilverschiebung',
    description: 'Einstieg, wenn der POC des laufenden Swings den Wertbereich (Value Area) des vorigen verlässt; Stop am vorigen POC, Ziel in R.',
    version: DETECTOR_VERSION,
    // GEMESSEN 26.11.2026 (BTC/ETH/SOL, je zwei Jahre 2022–24 und 2024–26, Vorgaben,
    // Kosten-Vorgaben des Labors): 4h Ø R −0,08 bis +0,30, mit Trendwächter alle sechs Läufe
    // ≥ 0 (+0,02 bis +0,44, aber nur 19–56 Trades je Lauf); 1h um null (−0,08 bis +0,16);
    // 15m in fünf von sechs Läufen −0,09 bis −0,21 R — dort fressen die Kosten das Signal.
    // Darum nur 1h und 4h.
    supportedTimeframes: ['1h', '4h'],
    // Zwei vollständige Swing-Abschnitte plus Vorlauf für die ATR
    warmupCandles: 300,
    params,
    paramGroups,
    detect,
}
