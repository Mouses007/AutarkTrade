/**
 * Bot-Steuerung (Schritt 5): baut die Anfragen an Pionex — rein, ohne Netz.
 *
 * Die EINZIGE Stelle im Server, an der schreibende Bot-Pfade von Pionex
 * stehen (`server/execution/__selftest-broker-registry.mjs` prüft das). Jede
 * Aktion hat, wo Pionex eine anbietet, eine Prüfabfrage (Dry-Run); gesendet
 * wird nur nach Prüfung, Einwilligung und Haken (Routen in steuerung-routen.js).
 *
 * Formate nach der Pionex-API-Doku (abgerufen 11.11.2026,
 * https://www.pionex.com/docs/api-docs/bot-api/futures-grid.md). Nur
 * Futures-Grids (auch Coin-M); der Hebel eines laufenden Bots lässt sich über
 * die API NICHT ändern (adjustParams hat kein Feld dafür) — das geht nur in
 * der Pionex-App oder mit einem neuen Bot.
 *
 * Coin-M ist invers: Eingaben in USD je Coin werden in den Instrument-Preis
 * (Coin je USDT) umgerechnet, Unter- und Obergrenze tauschen dabei die Plätze.
 */
import { liqRisiko } from './pionex-bots.js'

const PFAD = '/api/v1/bot/orders/futuresGrid'
const SPOT_PFAD = '/api/v1/bot/orders/spotGrid'
/** Ab dem Wievielfachen des heutigen Einsatzes ein Betrag als möglicher Tippfehler gilt (100 statt 10). */
export const GROSS_FAKTOR = 3
export const AKTIONEN = ['band', 'investieren', 'margeDazu', 'margeWeg', 'stops', 'reduzieren', 'pausieren', 'fortsetzen', 'beenden', 'starten']
export const STEUERBAR = new Set(['futures_grid', 'coinm_grid', 'spot_grid'])
/**
 * Spot-Grid (14.11.2026): nur Starten (mit checkParams) und Beenden. Für Band,
 * Nachschiessen und Gewinn-Entnahme hat Pionex keine Prüfabfrage — ungeprüft
 * senden wir dort nichts. `create` nimmt höchstens 200 Grids.
 */
export const SPOT_AKTIONEN = ['beenden', 'starten']
export const SPOT_MAX_GRIDS = 200

const istZahl = (v) => typeof v === 'number' && Number.isFinite(v)
const leer = (v) => v === undefined || v === null || v === ''
/**
 * Zahl aus einer Eingabe: nur Dezimalschreibweise (Komma oder Punkt), sonst NaN.
 * Audit SEC-04: `Number()` nahm „0x10" als 16 und „1e3" als 1000 an.
 */
export const zahl = (v) => {
    if (leer(v)) return null
    if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? v : NaN
    const t = String(v).trim()
    return /^\d+([.,]\d+)?$/.test(t) ? Number(t.replace(',', '.')) : NaN
}

/** Nachkommastellen eines API-Preises („0.0105263" → 7). */
export function stellenVon(...texte) {
    let n = 0
    for (const t of texte) {
        const s = String(t ?? '')
        const i = s.indexOf('.')
        if (i >= 0) n = Math.max(n, s.length - i - 1)
    }
    return Math.min(n, 12)
}

/**
 * Preis in USD je Coin → Preis-Text des Instruments. Gerundet auf die
 * Preispräzision des Kontrakts (`stellen`, aus Pionex' Symboltabelle:
 * `quotePrecision`, z. B. USDT_SOL_PERP 7, USDT_BTC_PERP 11). Ohne Tabelle
 * Rückfall auf die Stellen der heutigen API-Preise des Bots, mindestens
 * 6 signifikante Stellen (Audit SEC-03: aus 95 000 USD wurde sonst 95 238).
 */
export function instrumentPreis(bot, usd, stellen = null) {
    if (!istZahl(usd) || usd <= 0) return null
    const p = bot.coinM ? 1 / usd : usd
    let n = Number.isInteger(stellen) && stellen >= 0 ? stellen : null
    if (n == null) {
        const roh = bot.roh || {}
        const ausBand = stellenVon(roh.top, roh.bottom)
        n = ausBand > 0 ? ausBand : Math.min(12, Math.max(0, 6 - Math.floor(Math.log10(p)) - 1))
    }
    return p.toFixed(n).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')
}

/** Der tatsächlich gesendete Preis zurück in USD je Coin (für die Anzeige „nachher"). */
export function usdAusInstrument(bot, text) {
    const n = Number(text)
    if (!(n > 0)) return null
    return bot.coinM ? 1 / n : n
}

/** Weicht der gerundete Preis um mehr als 0,05 % von der Eingabe ab? */
function gerundetWarnung(eingaben, warnungen) {
    for (const [ein, aus] of eingaben) {
        if (istZahl(ein) && istZahl(aus) && Math.abs(aus - ein) / ein > 0.0005) { warnungen.push('gerundet'); return }
    }
}

function basisQuote(bot) {
    return bot.coinM ? { base: 'USDT.PERP', quote: bot.coin } : { base: `${bot.coin}.PERP`, quote: 'USDT' }
}

function seitenPruefung(bot, sl, tp, kurs) {
    if (bot.richtung === 'NEUTRAL' && (sl != null || tp != null)) return 'neutralStop'
    const long = bot.richtung !== 'SHORT'
    if (sl != null && (!(sl > 0) || (istZahl(kurs) && (long ? sl >= kurs : sl <= kurs)))) return 'stopLoss'
    if (tp != null && (!(tp > 0) || (istZahl(kurs) && (long ? tp <= kurs : tp >= kurs)))) return 'takeProfit'
    return null
}

/** Preis eines Stops, oder null, wenn er keiner ist (Quote, Betrag) oder fehlt. */
export const stopPreis = (stop) => (stop && /price/.test(String(stop.art || '')) && stop.wert != null ? stop.wert : null)

/**
 * Sendet diese Aktion einen Preis aus der Eingabe? Dann braucht es die Preispräzision
 * aus Pionex' Symboltabelle (Gegenaudit CL-04-1): Ohne sie rundet `instrumentPreis` auf
 * die Stellen des Bot-Bands — ein Long-Stop von 0.56 ging als «0.6» über den Kurs. Die
 * Route sendet dann nicht. Einen Stop ENTFERNEN, Marge, Pausieren und Beenden bleiben frei.
 */
export function brauchtPraezision(aktion, eingabe = {}) {
    if (aktion === 'band' || aktion === 'starten') return true
    return aktion === 'stops' && (!leer(eingabe?.stopLoss) || !leer(eingabe?.takeProfit))
}

/** Heutige Einstellung in Anzeigeform (USD je Coin, Margin-Münze). */
export function einstellungVon(bot) {
    return {
        unten: bot.grid?.unten ?? null, oben: bot.grid?.oben ?? null, anzahl: bot.grid?.anzahl ?? null, art: bot.grid?.art ?? null,
        hebel: bot.hebel ?? null, einsatz: bot.einsatz?.basis ?? bot.einsatz?.aktuell ?? null, extraMarge: bot.einsatz?.extraMarge ?? null,
        // nur Preis-Stops sind ein Preis: ein Stop als Quote (`profit_ratio` −0.2) stand sonst als «−0.2 USD» da (Audit STG-11)
        stopLoss: stopPreis(bot.stops?.stopLoss), takeProfit: stopPreis(bot.stops?.takeProfit),
        status: bot.status, liquidation: liqRisiko(bot.richtung, bot.liquidation, bot.kurs),
        trigger: bot.trigger?.preis ?? null,
    }
}

/**
 * Trigger-Preis eines neuen Bots (18.11.2026): Pionex startet ihn erst, wenn der Kurs den Preis erreicht
 * (`condition` + `conditionDirection` in `create`, `condition` + `condition_direction` in `checkParams`,
 * Doku gelesen 17.11.2026). Die App wartet auf nichts und startet nichts von sich aus.
 * Richtung: «-1» = der Kurs fällt auf den Preis, «1» = er steigt darauf. Coin-M ist invers (Preis in
 * Coin je USDT): dort ist ein fallender Coin-Kurs ein steigender Instrument-Preis.
 * @returns null (kein Trigger), {fehler} oder {usd, text, richtung}
 */
export const TRIGGER_MIN_ABSTAND = 0.001
export function triggerAus(bot, eingabe, kurs, ip, unten, oben) {
    const t = zahl(eingabe?.trigger)
    if (t == null) return null
    if (!istZahl(t) || t <= 0) return { fehler: 'trigger' }
    // Praktisch am Kurs: das wäre ein sofortiger Start mit unklarer Richtung
    if (Math.abs(t / kurs - 1) < TRIGGER_MIN_ABSTAND) return { fehler: 'triggerNah' }
    // Der Bot startet AM Trigger: dort muss das Band liegen, nicht am heutigen Kurs
    if (!(unten < t && t < oben)) return { fehler: 'triggerAusserhalb' }
    const text = ip(t)
    if (!(Number(text) > 0)) return { fehler: 'trigger' }
    // Gegenaudit 04.1: geprüft wird auch der GERUNDETE Trigger, denn der wird gesendet
    const usd = usdAusInstrument(bot, text)
    if (Math.abs(usd / kurs - 1) < TRIGGER_MIN_ABSTAND || (usd < kurs) !== (t < kurs)) return { fehler: 'triggerNah' }
    const faellt = t < kurs
    return { usd, text, richtung: (bot.coinM ? !faellt : faellt) ? '-1' : '1' }
}

/**
 * Anfrage für eine Aktion bauen.
 * @returns {{fehler}} oder {aktion, pruefen: {pfad, body}|null, senden: {pfad, body}, nachher, warnungen}
 */
export function baueAktion(bot, aktion, eingabe = {}, { kurs = bot?.kurs, stellen = null } = {}) {
    if (!bot || !STEUERBAR.has(bot.typ)) return { fehler: 'typ' }
    if (!AKTIONEN.includes(aktion)) return { fehler: 'aktion' }
    if (aktion !== 'starten' && !bot.laufend) return { fehler: 'nichtLaufend' }
    if (bot.typ === 'spot_grid') return baueSpotAktion(bot, aktion, eingabe, { kurs, stellen })
    const id = bot.id
    const warnungen = []
    const ip = (usd) => instrumentPreis(bot, usd, stellen)
    const openPrice = istZahl(kurs) && kurs > 0 ? Number(ip(kurs)) : null
    // als Text in Dezimalschreibweise: `String(7e-7)` wäre «7e-7» (Audit STG-12)
    const openPriceText = openPrice == null ? null : ip(kurs)
    const basis = bot.einsatz?.basis ?? bot.einsatz?.aktuell ?? null

    if (aktion === 'reduzieren') {
        // Position teilweise zum Marktpreis verkaufen, der Bot läuft weiter (Teilgewinn). reduceNum ist
        // eine ganze Zahl in Pionex' Mengen-Schritten; welcher Anteil das ist, sagt reduceCheck mit
        // `maxReduceNum` — die Route rechnet den Anteil in % darauf um (Doku 14.11.2026).
        const n = zahl(eingabe.reduceNum)
        if (!Number.isInteger(n) || n < 1) return { fehler: 'betrag' }
        if (openPrice == null) return { fehler: 'kurs' }
        const body = { buOrderId: id, openPrice: openPriceText, reduceNum: n }
        return { aktion, pruefen: { pfad: `${PFAD}/reduceCheck`, body }, senden: { pfad: `${PFAD}/reduce`, body }, nachher: { reduceNum: n }, warnungen: ['marktpreis', 'teilverkauf'] }
    }

    if (aktion === 'band') {
        const unten = zahl(eingabe.unten) ?? bot.grid?.unten, oben = zahl(eingabe.oben) ?? bot.grid?.oben
        const anzahl = zahl(eingabe.anzahl) ?? bot.grid?.anzahl
        if (!istZahl(unten) || !istZahl(oben) || unten <= 0 || oben <= unten) return { fehler: 'band' }
        if (!Number.isInteger(anzahl) || anzahl < 2 || anzahl > 500) return { fehler: 'anzahl' }
        if (istZahl(kurs) && (oben < kurs / 5 || unten > kurs * 5)) return { fehler: 'weitWeg' }
        if (openPrice == null) return { fehler: 'kurs' }
        const top = ip(bot.coinM ? unten : oben), bottom = ip(bot.coinM ? oben : unten)
        const body = { buOrderId: id, type: 'adjust_params', extraMargin: false, openPrice, top, bottom, row: anzahl, keepInvestment: true }
        // Anzeige: was wirklich gesendet wird, in USD zurückgerechnet
        const untenGesendet = usdAusInstrument(bot, bot.coinM ? top : bottom), obenGesendet = usdAusInstrument(bot, bot.coinM ? bottom : top)
        // Gegenaudit 04.1: das gerundete Band darf nicht zusammenfallen
        if (!(untenGesendet > 0 && obenGesendet > untenGesendet)) return { fehler: 'band' }
        warnungen.push('marktpreis')
        gerundetWarnung([[unten, untenGesendet], [oben, obenGesendet]], warnungen)
        if (istZahl(kurs) && (kurs < unten || kurs > oben)) warnungen.push('kursAusserhalb')
        if (bot.richtung !== 'SHORT' && istZahl(bot.grid?.unten) && unten < bot.grid.unten) warnungen.push('liqNaeherBand')
        if (bot.richtung === 'SHORT' && istZahl(bot.grid?.oben) && oben > bot.grid.oben) warnungen.push('liqNaeherBand')
        return { aktion, pruefen: { pfad: `${PFAD}/adjustParamsCheck`, body }, senden: { pfad: `${PFAD}/adjustParams`, body }, nachher: { unten: untenGesendet, oben: obenGesendet, anzahl }, warnungen }
    }
    if (aktion === 'investieren') {
        const betrag = zahl(eingabe.betrag)
        if (!istZahl(betrag) || betrag <= 0) return { fehler: 'betrag' }
        if (openPrice == null) return { fehler: 'kurs' }
        const body = { buOrderId: id, type: 'invest_in', extraMargin: false, openPrice, quoteInvestment: betrag }
        warnungen.push('positionGroesser')
        if (istZahl(basis) && betrag > GROSS_FAKTOR * basis) warnungen.push('grosserBetrag')
        return { aktion, pruefen: { pfad: `${PFAD}/adjustParamsCheck`, body }, senden: { pfad: `${PFAD}/adjustParams`, body }, nachher: { einsatz: (basis ?? 0) + betrag }, warnungen }
    }
    if (aktion === 'margeDazu' || aktion === 'margeWeg') {
        const betrag = zahl(eingabe.betrag)
        if (!istZahl(betrag) || betrag <= 0) return { fehler: 'betrag' }
        const dazu = aktion === 'margeDazu'
        const extra = bot.einsatz?.extraMarge
        if (!dazu && istZahl(extra) && betrag > extra) return { fehler: 'zuViel' }
        if (!dazu) warnungen.push('liqNaeher')
        if (dazu && istZahl(basis) && betrag > GROSS_FAKTOR * basis) warnungen.push('grosserBetrag')
        return {
            aktion,
            pruefen: { pfad: `${PFAD}/${dazu ? 'addMarginCheck' : 'reduceMarginCheck'}`, body: { buOrderId: id, amount: betrag } },
            senden: { pfad: `${PFAD}/${dazu ? 'addMargin' : 'reduceMargin'}`, body: { buOrderId: id, coin: bot.marginCoin, amount: betrag } },
            nachher: { extraMarge: (bot.einsatz?.extraMarge || 0) + (dazu ? betrag : -betrag) },
            warnungen,
        }
    }
    if (aktion === 'stops') {
        // Leer = entfernen; nicht angegeben (undefined) = unverändert lassen
        const slAn = eingabe.stopLoss !== undefined, tpAn = eingabe.takeProfit !== undefined
        if (!slAn && !tpAn) return { fehler: 'leer' }
        const sl = slAn ? zahl(eingabe.stopLoss) : null, tp = tpAn ? zahl(eingabe.takeProfit) : null
        const seite = seitenPruefung(bot, sl, tp, kurs)
        if (seite) return { fehler: seite }
        const liste = []
        if (slAn && sl != null && !istZahl(sl)) return { fehler: 'stopLoss' }
        if (tpAn && tp != null && !istZahl(tp)) return { fehler: 'takeProfit' }
        const slText = slAn && sl != null ? ip(sl) : '', tpText = tpAn && tp != null ? ip(tp) : ''
        // Audit BUG-R-104: ein Preis unter der halben letzten Stelle des Kontrakts rundet auf «0»
        // (v. a. ohne Symboltabelle) — das ginge als Stop bei 0 an Pionex. Ablehnen, nie senden.
        if (slAn && sl != null && !(Number(slText) > 0)) return { fehler: 'stopLossNull' }
        if (tpAn && tp != null && !(Number(tpText) > 0)) return { fehler: 'takeProfitNull' }
        // Gegenaudit A2: die Seite muss auch für die gerundeten, also gesendeten Preise stimmen
        const seiteGesendet = seitenPruefung(bot, sl != null ? usdAusInstrument(bot, slText) : null, tp != null ? usdAusInstrument(bot, tpText) : null, kurs)
        if (seiteGesendet) return { fehler: seiteGesendet }
        if (slAn) liste.push({ type: 'stop_loss', stop_type: 'price', value: slText, stop_delay: 0 })
        if (tpAn) liste.push({ type: 'stop_profit', stop_type: 'price', value: tpText, stop_delay: 0 })
        gerundetWarnung([[sl, usdAusInstrument(bot, slText)], [tp, usdAusInstrument(bot, tpText)]], warnungen)
        if (slAn && sl == null && bot.stops?.stopLoss) warnungen.push('stopEntfernt')
        const liq = liqRisiko(bot.richtung, bot.liquidation, kurs)
        if (sl != null && istZahl(liq) && (bot.richtung !== 'SHORT' ? sl <= liq : sl >= liq)) warnungen.push('stopHinterLiq')
        warnungen.push('ohnePruefung')
        return { aktion, pruefen: null, senden: { pfad: `${PFAD}/updateTriggerProfitLoss`, body: { bu_order_id: id, list: liste } }, nachher: { stopLoss: slAn ? (sl == null ? null : usdAusInstrument(bot, slText)) : undefined, takeProfit: tpAn ? (tp == null ? null : usdAusInstrument(bot, tpText)) : undefined }, warnungen }
    }
    if (aktion === 'pausieren') {
        return { aktion, pruefen: { pfad: `${PFAD}/pauseCheck`, body: { buOrderId: id, mode: 'immediate' } }, senden: { pfad: `${PFAD}/pause`, body: { buOrderId: id, mode: 'immediate', stopLossEnabled: true, stopProfitEnabled: true } }, nachher: { status: 'paused' }, warnungen: ['pausiert'] }
    }
    if (aktion === 'fortsetzen') {
        return { aktion, pruefen: { pfad: `${PFAD}/resumeCheck`, body: { buOrderId: id } }, senden: { pfad: `${PFAD}/resume`, body: { buOrderId: id, isResumeImmediate: true } }, nachher: { status: 'running' }, warnungen: [] }
    }
    if (aktion === 'beenden') {
        return { aktion, pruefen: null, senden: { pfad: `${PFAD}/cancel`, body: { buOrderId: id, closeSellModel: 'TO_QUOTE' } }, nachher: { status: 'canceled' }, warnungen: ['beenden', 'marktpreis', 'ohnePruefung'] }
    }
    // starten: neuer Bot mit den Einstellungen dieses Bots und den Änderungen der Eingabe
    const roh = bot.roh || {}
    const unten = zahl(eingabe.unten) ?? bot.grid?.unten, oben = zahl(eingabe.oben) ?? bot.grid?.oben
    const anzahl = zahl(eingabe.anzahl) ?? bot.grid?.anzahl
    const hebel = zahl(eingabe.hebel) ?? bot.hebel
    const einsatz = zahl(eingabe.einsatz) ?? bot.einsatz?.basis ?? bot.einsatz?.aktuell
    const art = eingabe.art === 'geometric' ? 'geometric' : eingabe.art === 'arithmetic' ? 'arithmetic' : (bot.grid?.art || 'arithmetic')
    if (!istZahl(unten) || !istZahl(oben) || unten <= 0 || oben <= unten) return { fehler: 'band' }
    if (!Number.isInteger(anzahl) || anzahl < 2 || anzahl > 500) return { fehler: 'anzahl' }
    if (!istZahl(hebel) || hebel < 1 || hebel > 125 || !Number.isInteger(hebel)) return { fehler: 'hebel' }
    if (!istZahl(einsatz) || einsatz <= 0) return { fehler: 'betrag' }
    // Ohne Kurs keine Plausibilitätsprüfung — dann gar nicht (Audit FUN-07)
    if (!istZahl(kurs) || kurs <= 0) return { fehler: 'kurs' }
    if (oben < kurs / 5 || unten > kurs * 5) return { fehler: 'weitWeg' }
    const top = ip(bot.coinM ? unten : oben), bottom = ip(bot.coinM ? oben : unten)
    // Gegenaudit 04.1: Band und Trigger so prüfen, wie sie gesendet werden
    const untenGesendet = usdAusInstrument(bot, bot.coinM ? top : bottom), obenGesendet = usdAusInstrument(bot, bot.coinM ? bottom : top)
    if (!(untenGesendet > 0 && obenGesendet > untenGesendet)) return { fehler: 'band' }
    const trig = triggerAus(bot, eingabe, kurs, ip, unten, oben)
    if (trig?.fehler) return { fehler: trig.fehler }
    if (trig && !(untenGesendet < trig.usd && trig.usd < obenGesendet)) return { fehler: 'triggerAusserhalb' }
    // Bezugspreis für die Seite der Stops: der Preis, an dem der Bot startet
    const bezug = trig ? trig.usd : kurs
    const trend = String(roh.trend || 'long')
    const { base, quote } = basisQuote(bot)
    const daten = { top, bottom, row: anzahl, grid_type: art, trend, leverage: hebel, quoteInvestment: String(einsatz) }
    // Stop-Loss / Take-Profit gleich beim Erstellen (Pionex-Doku, gelesen 17.11.2026: `lossStopType`/`lossStop`,
    // `profitStopType`/`profitStop` in `create`). Bis dahin setzte die App sie erst nach dem Start in einem
    // zweiten Schritt — der Bot lief dazwischen ohne Stop. `checkParams` kennt diese Felder NICHT: Pionex prüft
    // sie vorab nicht, darum prüft der Code Seite und Rundung selbst, und Soll/Ist nach dem Start zeigt sie.
    const sl = zahl(eingabe.stopLoss), tp = zahl(eingabe.takeProfit)
    if (Number.isNaN(sl)) return { fehler: 'stopLoss' }
    if (Number.isNaN(tp)) return { fehler: 'takeProfit' }
    const stopNachher = {}
    const startWarn = []
    if (sl != null || tp != null) {
        const seite = seitenPruefung(bot, sl, tp, bezug)
        if (seite) return { fehler: seite }
        const slText = sl != null ? ip(sl) : null, tpText = tp != null ? ip(tp) : null
        if (sl != null && !(Number(slText) > 0)) return { fehler: 'stopLossNull' }
        if (tp != null && !(Number(tpText) > 0)) return { fehler: 'takeProfitNull' }
        const seiteGesendet = seitenPruefung(bot, slText ? usdAusInstrument(bot, slText) : null, tpText ? usdAusInstrument(bot, tpText) : null, bezug)
        if (seiteGesendet) return { fehler: seiteGesendet }
        if (slText) { daten.lossStopType = 'price'; daten.lossStop = slText; stopNachher.stopLoss = usdAusInstrument(bot, slText) }
        if (tpText) { daten.profitStopType = 'price'; daten.profitStop = tpText; stopNachher.takeProfit = usdAusInstrument(bot, tpText) }
        gerundetWarnung([[sl, stopNachher.stopLoss], [tp, stopNachher.takeProfit]], startWarn)
        startWarn.push('stopsBeimStart')
    }
    // Art des Bots übernehmen (Coin-M: cateType, Margin-Münze, UI-Kennung), soweit vorhanden
    for (const feld of ['investCoin', 'cateType', 'uiExtraData']) if (roh[feld]) daten[feld] = roh[feld]
    const pruefDaten = { top, bottom, row: anzahl, grid_type: art, trend, leverage: hebel, quote_investment: String(einsatz), extra_margin: false }
    if (trig) {
        daten.condition = trig.text; daten.conditionDirection = trig.richtung
        pruefDaten.condition = trig.text; pruefDaten.condition_direction = trig.richtung
        stopNachher.trigger = trig.usd
        startWarn.push('triggerStart')
    }
    return {
        aktion,
        pruefen: { pfad: `${PFAD}/checkParams`, body: { base, quote, buOrderData: pruefDaten } },
        senden: { pfad: `${PFAD}/create`, body: { base, quote, buOrderData: daten } },
        nachher: { unten: untenGesendet, oben: obenGesendet, anzahl, art, hebel, einsatz, ...stopNachher },
        warnungen: ['neuerBot', 'marktpreis', ...(istZahl(basis) && einsatz > 2 * basis ? ['grosserBetrag'] : []), ...startWarn],
    }
}

/**
 * Spot-Grid: Starten und Beenden (rein). Preise sind USDT je Coin, ohne Umrechnung.
 * checkParams verlangt snake_case, create camelCase (Pionex-Doku, gesehen 14.11.2026).
 * Beenden mit `closeSellModel: NOT_SELL` (Vorgabe von Pionex): die Coins bleiben im
 * Konto, es wird nichts zum Marktpreis verkauft.
 */
function baueSpotAktion(bot, aktion, eingabe, { kurs, stellen }) {
    if (!SPOT_AKTIONEN.includes(aktion)) return { fehler: 'nichtFuerSpot' }
    if (aktion === 'beenden') {
        return { aktion, pruefen: null, senden: { pfad: `${SPOT_PFAD}/cancel`, body: { buOrderId: bot.id, closeSellModel: 'NOT_SELL' } }, nachher: { status: 'canceled' }, warnungen: ['beenden', 'spotBehaelt', 'ohnePruefung'] }
    }
    const unten = zahl(eingabe.unten) ?? bot.grid?.unten, oben = zahl(eingabe.oben) ?? bot.grid?.oben
    const anzahl = zahl(eingabe.anzahl) ?? bot.grid?.anzahl
    const einsatz = zahl(eingabe.einsatz) ?? bot.einsatz?.basis ?? bot.einsatz?.aktuell
    const art = eingabe.art === 'geometric' ? 'geometric' : eingabe.art === 'arithmetic' ? 'arithmetic' : (bot.grid?.art || 'arithmetic')
    if (!istZahl(unten) || !istZahl(oben) || unten <= 0 || oben <= unten) return { fehler: 'band' }
    if (!Number.isInteger(anzahl) || anzahl < 2 || anzahl > SPOT_MAX_GRIDS) return { fehler: 'anzahl' }
    if (!istZahl(einsatz) || einsatz <= 0) return { fehler: 'betrag' }
    if (!istZahl(kurs) || kurs <= 0) return { fehler: 'kurs' }
    if (oben < kurs / 5 || unten > kurs * 5) return { fehler: 'weitWeg' }
    const ip = (usd) => instrumentPreis({ ...bot, coinM: false }, usd, stellen)
    const top = ip(oben), bottom = ip(unten)
    if (!(Number(bottom) > 0 && Number(top) > Number(bottom))) return { fehler: 'band' }
    const trig = triggerAus({ ...bot, coinM: false }, eingabe, kurs, ip, unten, oben)
    if (trig?.fehler) return { fehler: trig.fehler }
    if (trig && !(Number(bottom) < trig.usd && trig.usd < Number(top))) return { fehler: 'triggerAusserhalb' }
    const base = bot.coin, quote = 'USDT'
    const basis = bot.plan ? null : (bot.einsatz?.basis ?? bot.einsatz?.aktuell ?? null)
    const warnungen = ['neuerBot', 'spotKauf', ...(istZahl(basis) && einsatz > 2 * basis ? ['grosserBetrag'] : [])]
    if (!trig && (kurs < unten || kurs > oben)) warnungen.push('kursAusserhalb')
    if (trig) warnungen.push('triggerStart')
    gerundetWarnung([[unten, Number(bottom)], [oben, Number(top)]], warnungen)
    const bedingung = trig ? { condition: trig.text } : {}
    return {
        aktion,
        pruefen: { pfad: `${SPOT_PFAD}/checkParams`, body: { base, quote, buOrderData: { top, bottom, row: anzahl, grid_type: art, quote_total_investment: String(einsatz), ...bedingung, ...(trig ? { condition_direction: trig.richtung } : {}) } } },
        senden: { pfad: `${SPOT_PFAD}/create`, body: { base, quote, buOrderData: { top, bottom, row: anzahl, gridType: art, quoteTotalInvestment: String(einsatz), ...bedingung, ...(trig ? { conditionDirection: trig.richtung } : {}) } } },
        nachher: { unten: Number(bottom), oben: Number(top), anzahl, art, einsatz, ...(trig ? { trigger: trig.usd } : {}) },
        warnungen,
    }
}

/** Schätzungen aus der reduceCheck-Antwort (Pionex nennt sie selbst). */
export function reduzierAusPruefung(data) {
    if (!data || typeof data !== 'object') return null
    const z = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null }
    return {
        max: Number.isInteger(Number(data.maxReduceNum)) ? Number(data.maxReduceNum) : null,
        menge: z(data.reduceAmount), einsatz: z(data.reduceInvestment), gridGewinn: z(data.reduceGridprofit),
        pnl: z(data.reducePnl), gebuehr: z(data.reduceFee), grund: data.reason || null,
    }
}

/** Mindesteinsatz aus einer Spot-Prüfantwort (Pionex nennt ihn dort: `min_investment`). */
export function minAusPruefung(antwort) {
    const n = Number(antwort?.data?.min_investment ?? antwort?.data?.minInvestment)
    return Number.isFinite(n) && n > 0 ? n : null
}

/** Liquidationsschätzungen einer Prüfantwort in USD je Coin (Coin-M: invers, Seiten getauscht). */
export function liqAusPruefung(bot, data) {
    if (!data || typeof data !== 'object') return null
    const z = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null }
    const usd = (v) => (v == null ? null : bot.coinM ? 1 / v : v)
    const paar = (oben, unten) => {
        const a = usd(z(oben)), b = usd(z(unten))
        // Coin-M: „Up" des Instruments ist ein fallender Coin-Kurs
        return bot.coinM ? { unten: a, oben: b } : { unten: b, oben: a }
    }
    const vorher = paar(data.estimateLiquidationPriceUpBefore ?? data.estimateLiquidationPriceUp, data.estimateLiquidationPriceDownBefore ?? data.estimateLiquidationPriceDown)
    const nachher = paar(data.estimateLiquidationPriceUpAfter ?? data.estimate_liquidation_price_up, data.estimateLiquidationPriceDownAfter ?? data.estimate_liquidation_price_down)
    return { vorher, nachher }
}

/** Hat Pionex die Prüfung bestanden? */
export function pruefungBestanden(antwort) {
    // Nur ein ausdrückliches `result: true` zählt: eine leere Antwort (`{}`) hat nichts geprüft (Audit STG-09)
    if (!antwort || antwort.result !== true) return false
    const d = antwort.data
    return !(d && d.checkResult === false)
}

/**
 * Warum hat Pionex eine Prüfung abgelehnt? Ein Code für die Oberfläche, wo der
 * Grund bekannt ist, sonst null (dann zeigt sie den Text von Pionex).
 * Gesehen 12.11.2026: „[BOT_INVALID_ARGUMENT] less than min investment".
 */
export function pruefGrund(antwort) {
    if (!antwort || pruefungBestanden(antwort)) return null
    const text = [antwort.message, antwort.code, antwort.data?.reason, antwort.data?.message].filter(Boolean).join(' ')
    if (/less than min(imum)?[ _]?invest/i.test(text)) return 'einsatzZuKlein'
    // Spot-Grid: Pionex nennt min_investment in der Antwort; der Wortlaut der Absage ist noch nicht gesehen
    if (/invest/i.test(text) && minAusPruefung(antwort)) return 'einsatzZuKlein'
    return null
}

/**
 * Rundet einen Einsatz auf eine handliche Zahl nach OBEN (nie unter das Gemessene).
 *
 * Unter 1 auf zwei gültige Stellen: Coin-M-Einsätze sind Bruchteile einer Coin
 * (0.02 SOL). Das feste Raster 0.1 machte daraus 0.1 — ein bis über 100-fach
 * zu hohes «Minimum» (Audit FUN-R-102). Ab 1 bleibt das Raster wie bisher
 * (0.1 unter 10, 1 unter 100, 5 unter 1000, darüber zwei gültige Stellen).
 */
export function rundeEinsatzAuf(x) {
    if (!(x > 0)) return null
    const exp = Math.floor(Math.log10(x))
    const schritt = x < 1 ? 10 ** (exp - 1) : x < 10 ? 0.1 : x < 100 ? 1 : x < 1000 ? 5 : 10 ** (exp - 1)
    const stellen = x < 1 ? Math.max(2, 1 - exp) : 2
    return Number((Math.ceil(x / schritt - 1e-9) * schritt).toFixed(stellen))
}

/**
 * Mindesteinsatz suchen, den Pionex für einen neuen Bot annimmt. Pionex nennt
 * ihn nicht; also prüfen (checkParams sendet nichts) und eingrenzen: vom Start
 * aus verdoppeln bzw. halbieren, bis ein abgelehnter und ein angenommener
 * Betrag bekannt sind, dann geometrisch halbieren bis auf `genau` (5 %).
 *
 * `pruefe(einsatz)` → 'ok' | 'zuKlein' | 'anders'. „anders" (ein anderer Grund)
 * beendet die Suche, solange noch kein Betrag angenommen wurde — darüber kann
 * die Suche nichts sagen. `lo` = schon bekannt zu klein.
 * Ergebnis: {min, genau, schritte} oder {fehler: 'anders'|'grenze'|'schritte', schritte}.
 */
export async function sucheMindestEinsatz(pruefe, { start, lo = null, hi = null, max = 100_000, genau = 0.05, maxSchritte = 14 } = {}) {
    let n = 0, unsicher = false
    let x = start > 0 ? start : lo > 0 ? lo * 2 : 10
    while (lo == null || hi == null) {
        if (n >= maxSchritte) return { fehler: 'schritte', schritte: n }
        if (x > max) return { fehler: 'grenze', schritte: n }
        const r = await pruefe(x); n++
        if (r === 'ok') hi = x
        else if (r === 'zuKlein' || (r === 'anders' && hi != null)) { lo = x; if (r === 'anders') unsicher = true }
        else return { fehler: 'anders', schritte: n }
        if (hi == null) x = x * 2
        else if (lo == null) {
            if (x / 2 < 0.5) return { min: rundeEinsatzAuf(hi), genau: hi, schritte: n }
            x = x / 2
        }
    }
    while (hi / lo > 1 + genau && n < maxSchritte) {
        // Auf 4 gültige Stellen: toFixed(2) war für Coin-M-Einsätze (0.02 SOL) viel zu grob
        const mitte = Number(Math.sqrt(lo * hi).toPrecision(4))
        if (!(mitte > lo && mitte < hi)) break
        const r = await pruefe(mitte); n++
        if (r === 'ok') hi = mitte; else { lo = mitte; if (r === 'anders') unsicher = true }
    }
    // `unsicher`: eine Antwort war weder «ok» noch «zu klein» (Pionex' Bremse, anderer Fehler) und zählte als
    // «zu klein» — der Wert kann viel zu hoch sein (Audit PLN-13) und wird darum nicht gemerkt.
    return { min: rundeEinsatzAuf(hi), genau: hi, schritte: n, ...(unsicher ? { unsicher: true } : {}) }
}
