/**
 * Chart-Arbeitsplatz — Server-Seite.
 *
 * Der Chart ersetzt die frühere Übersicht. Er ist kein Nachbau von
 * TradingView-Code (der ist proprietär), sondern dieselben Funktionen auf der
 * freien Bibliothek Lightweight Charts — plus das, was TradingView nicht hat:
 * Journal, Strategie-Schicht und eigene Marktdaten im selben Bild.
 *
 * Diese Datei liefert nur Daten und speichert Arbeitsstände; gezeichnet wird
 * im Browser (`src/views/Chart.vue`, `src/components/chart/`).
 *
 *   GET  /api/chart/kerzen       Kerzen in EINER Normalform, egal welche Quelle
 *   GET  /api/chart/handelbar    welche Basiswährungen Bitunix/Bitget/Pionex führen
 *   CRUD /api/chart/layouts      Raster, Panels, Indikatoren, Overlay-Schalter
 *   CRUD /api/chart/watchlists   Symbol-Listen
 *   GET  /api/chart/ticker       Startkurse der Watchlist (bis der Stream tickt)
 *   CRUD /api/chart/vorlagen     Indikator-Vorlagen (benannte Indikatorlisten)
 *   CRUD /api/chart/zeichnungen  Linien, Zonen, Fibonacci … je Symbol
 *   GET  /api/chart/journal      eigene Trades eines Symbols im sichtbaren Zeitraum
 *   GET  /api/chart/hebelzonen   modellierte Liquidationszonen (Hebelkarte, verdichtet)
 *   GET  /api/chart/funding      Funding-Verlauf eines Perpetuals
 *   GET  /api/chart/signale      Signalverlauf der Indikatoren „LSOB" (alt) und „GUSS"
 */

import axios from 'axios'
import { getKnex } from './database.js'
import { pausiertBis, warteAufGewicht } from './binance-takt.js'
import * as marktdaten from './marktdaten/index.js'
import { ladeListungen } from './hype-radar/listungen.js'
import { logWarn } from './logger.js'
import { tradesAusZeilen, mitNotizen } from './chart-journal.js'
import { holeHebelzonen, CHART_SPANNE_PCT, CHART_STUNDEN } from './hebelzonen.js'
import { getFundingHistory, getClosedCandles, timeframeMs } from './market-data.js'
import { ausCache } from './marktradar-api.js'
import { saubereVorlage } from './chart-vorlagen.js'
import { ordnePunkte } from './chart-alarm-regeln.js'
import { getStrategy, validateParams } from './strategies/index.js'
import { signalVerlauf, fensterFuer } from './chart-signale.js'
import { normMarkt } from './migrationen/aktien.js'
import { aktienKontext } from './aktien/kontext.js'
import { bereinigeSeite } from './aktien/splits.js'

const SYMBOL_RE = /^[A-Z0-9]{2,20}$/
const HTTP_TIMEOUT = 10000

// ── Signalverlauf für die Chart-Indikatoren ─────────────────────────────
// Lag bis 31.10.2026 in `chart-strategie.js` und ging mit der Strategie-Schicht
// verloren, obwohl der Indikator GUSS und die Trade-Bilder ihn weiter abrufen.
// Je Strategie+Symbol+Zeiteinheit+Markt+Parameter 60 s, gleichzeitige Abrufe
// geteilt — mehrere Panels und der 60-s-Takt fragen sonst jeder ~1000 Kerzen.
const SIGNALE_TTL_MS = 60_000
const SIGNAL_STRATEGIEN = ['lsob', 'ema_touch']
const SIGNALE_MAX_KERZEN = 1500
const signalCache = new Map()   // schluessel → { t, daten } | { laeuft }

async function holeSignale(strategyId, symbol, timeframe, market, rohParams = {}) {
    // Parameter aus dem Indikator-Dialog, geprüft wie bei Instanzen; der Schlüssel enthält die GEPRÜFTEN Werte
    const params = validateParams(strategyId, rohParams || {}).values
    const schluessel = `${strategyId}|${symbol}|${timeframe}|${market}|${JSON.stringify(params)}`
    const c = signalCache.get(schluessel)
    if (c?.daten && Date.now() - c.t < SIGNALE_TTL_MS) return c.daten
    if (c?.laeuft) return c.laeuft
    const laeuft = (async () => {
        const strategie = getStrategy(strategyId)
        const anzeigen = 500
        const candles = await getClosedCandles(symbol, timeframe,
            Math.min(SIGNALE_MAX_KERZEN, fensterFuer(strategie, params) + anzeigen), { market })
        let htfCandles = null
        if (params.htfTrendFilter && params.htfTimeframe && params.htfTimeframe !== timeframe) {
            try { htfCandles = await getClosedCandles(symbol, params.htfTimeframe, 500, { market }) } catch { htfCandles = null }
        }
        const r = signalVerlauf({
            strategie, candles, params, htfCandles, anzeigen,
            ltfMs: timeframeMs(timeframe), htfMs: htfCandles ? timeframeMs(params.htfTimeframe) : 0,
        })
        return { strategyId, strategieName: strategie.name || strategyId, symbol, timeframe, ...r }
    })()
    signalCache.set(schluessel, { laeuft })
    try {
        const daten = await laeuft
        signalCache.set(schluessel, { t: Date.now(), daten })
        if (signalCache.size > 60) signalCache.delete(signalCache.keys().next().value)
        return daten
    } catch (e) { signalCache.delete(schluessel); throw e }
}

/** Binance-Zeiteinheiten; dieselbe Liste kennt das Frontend (`kerzenQuelle.js`). */
export const INTERVALLE = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h', '1d', '3d', '1w', '1M']

/*
 * Quellen. Binance war die Datenbasis (User-Entscheid 18.10.2026): tiefe
 * Historie, Websocket für die laufende Kerze. Seit S12 (Verkaufs-Prüfung,
 * Massnahme 1) gibt es `binance-futures`/`binance-spot` nur noch, wenn der
 * Kunde Binance als Marktdatenquelle gewählt hat (`server/marktdaten/`);
 * sonst antwortet die Route mit `{ aus: true, … }`. Bitunix und Bitget folgen
 * als wählbare REST-Quellen — sie haben öffentlich weniger Tiefe und keinen
 * angebundenen Websocket, und das wird im Kopf des Charts auch so gesagt.
 * Bitunix ist die Ausführungsbörse des Kunden und bleibt immer wählbar.
 *
 * Gemessen 18.10.2026 gegen die Live-APIs:
 *   Bitunix  /api/v1/futures/market/kline — neueste ZUERST, höchstens 200,
 *            `endTime` blättert zurück, alle 15 Zeiteinheiten UTC-geschnitten,
 *            die LAUFENDE Kerze fehlt immer (auch mit endTime in der Zukunft:
 *            dann kommt gar nichts). Den laufenden Kurs liefert der Ticker.
 *   Bitget   /api/v2/mix/market/candles — aufsteigend, bis 1000, MIT laufender
 *            Kerze. Kein 8h. Ab 6h nur über die `…utc`-Varianten UTC-geschnitten
 *            (`1D` schneidet um 16:00 UTC, also UTC+8). Ältere Kerzen unter
 *            `history-candles` (höchstens 200).
 */
const QUELLEN = {
    'binance-futures': { markt: 'futures', pfad: '/fapi/v1/klines', max: 1500 },
    'binance-spot': { markt: 'spot', pfad: '/api/v3/klines', max: 1000 },
    'bitunix': { max: 200 },
    'bitget': { max: 1000 },
}

const BITGET_GRANULARITAET = {
    '1m': '1m', '3m': '3m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1H', '2h': '2H', '4h': '4H',
    '6h': '6Hutc', '12h': '12Hutc', '1d': '1Dutc', '3d': '3Dutc', '1w': '1Wutc', '1M': '1Mutc',
}

/** Bitunix-Antwort ({time, open, …} neueste zuerst) → [[t,o,h,l,c,v]] aufsteigend. */
export function kerzenAusBitunix(roh) {
    const aus = []
    for (const k of Array.isArray(roh) ? roh : []) {
        const z = [Number(k.time), Number(k.open), Number(k.high), Number(k.low), Number(k.close), Number(k.baseVol)]
        if (z.every(Number.isFinite)) aus.push(z)
    }
    return aus.sort((a, b) => a[0] - b[0])
}

/** Bitget-Antwort ([ts, o, h, l, c, baseVol, quoteVol]) → [[t,o,h,l,c,v]] aufsteigend. */
export function kerzenAusBitget(roh) {
    const aus = []
    for (const k of Array.isArray(roh) ? roh : []) {
        if (!Array.isArray(k)) continue
        const z = [Number(k[0]), Number(k[1]), Number(k[2]), Number(k[3]), Number(k[4]), Number(k[5])]
        if (z.every(Number.isFinite)) aus.push(z)
    }
    return aus.sort((a, b) => a[0] - b[0])
}

const IV_MS = {
    '1m': 6e4, '3m': 18e4, '5m': 3e5, '15m': 9e5, '30m': 18e5, '1h': 36e5, '2h': 72e5, '4h': 144e5,
    '6h': 216e5, '8h': 288e5, '12h': 432e5, '1d': 864e5, '3d': 2592e5, '1w': 6048e5,
}

async function holeBitunix(symbol, interval, limit, endTime) {
    const params = { symbol, interval, limit }
    if (endTime) params.endTime = endTime
    const { data } = await axios.get('https://fapi.bitunix.com/api/v1/futures/market/kline', { params, timeout: HTTP_TIMEOUT })
    if (data?.code !== 0) throw Object.assign(new Error(data?.msg || 'Bitunix-Fehler'), { status: 400 })
    const kerzen = kerzenAusBitunix(data.data)
    if (endTime) return { kerzen }
    // Laufende Kerze: Bitunix liefert sie nicht. Mitgegeben wird der
    // Tickerpreis und die Eröffnungszeit der laufenden Kerze — der Browser
    // baut daraus die Kerze und führt Hoch/Tief über seine Abfragen nach.
    // Dass sie damit erst ab dem Öffnen der Seite stimmt, sagt der Kopf.
    let lauf = null
    try {
        const t = await axios.get('https://fapi.bitunix.com/api/v1/futures/market/tickers', { params: { symbols: symbol }, timeout: HTTP_TIMEOUT })
        const preis = Number(t.data?.data?.[0]?.lastPrice)
        const iv = IV_MS[interval]
        const letzte = kerzen[kerzen.length - 1]
        // Monatskerzen haben keine feste Länge — dort keine gebaute Kerze,
        // lieber keine als eine mit falscher Eröffnungszeit.
        if (preis > 0 && letzte && iv) {
            // Die laufende Kerze schliesst an die letzte geschlossene an. Früher
            // floor(jetzt/iv)·iv: die Epoche (1.1.1970) war ein Donnerstag, Bitunix
            // öffnet Wochenkerzen aber am Montag — die laufende 1w-Kerze stand drei
            // Tage zu spät, mit einer Lücke davor. Liegt die letzte geschlossene
            // Kerze mehr als eine Länge zurück (Lücke), lieber keine gebaute Kerze.
            const t = letzte[0] + iv
            if (t <= Date.now() && Date.now() < t + iv) lauf = { t, preis }
        }
    } catch { /* ohne Ticker eben ohne laufende Kerze */ }
    return { kerzen, lauf }
}

async function holeBitget(symbol, interval, limit, endTime) {
    const granularity = BITGET_GRANULARITAET[interval]
    if (!granularity) throw Object.assign(new Error(`Bitget kennt keine Zeiteinheit ${interval}`), { status: 400 })
    const params = { symbol, productType: 'USDT-FUTURES', granularity, limit }
    if (endTime) params.endTime = endTime
    let { data } = await axios.get('https://api.bitget.com/api/v2/mix/market/candles', { params, timeout: HTTP_TIMEOUT })
    if (data?.code !== '00000') throw Object.assign(new Error(data?.msg || 'Bitget-Fehler'), { status: 400 })
    let kerzen = kerzenAusBitget(data.data)
    if (!kerzen.length && endTime) {
        // Jenseits der Reichweite von `candles` hilft `history-candles` weiter.
        ;({ data } = await axios.get('https://api.bitget.com/api/v2/mix/market/history-candles',
            { params: { ...params, limit: Math.min(limit, 200) }, timeout: HTTP_TIMEOUT }))
        // Fehler sagen statt „keine älteren Kerzen" — sonst hielt der Chart ein Bitget-Problem für das Ende der Historie.
        if (data?.code !== '00000') throw Object.assign(new Error(data?.msg || 'Bitget-Fehler'), { status: 400 })
        kerzen = kerzenAusBitget(data?.data)
    }
    return { kerzen }
}

/**
 * Binance-Antwort → [[t, o, h, l, c, v], …], aufsteigend nach Zeit.
 * Zahlen statt Strings: der Browser rechnet Indikatoren darauf, und ein
 * `'64000.1' + 1` wäre eine Zeichenkette.
 */
export function kerzenAusBinance(roh) {
    if (!Array.isArray(roh)) return []
    const aus = []
    for (const k of roh) {
        if (!Array.isArray(k) || k.length < 6) continue
        const zeile = [Number(k[0]), Number(k[1]), Number(k[2]), Number(k[3]), Number(k[4]), Number(k[5])]
        if (!zeile.every(Number.isFinite)) continue
        // Feld 9 = Kaufvolumen der Aggressoren (taker buy base) — Grundlage von CVD und Delta-Volumen
        const kauf = Number(k[9])
        if (k.length > 9 && Number.isFinite(kauf)) zeile.push(kauf)
        aus.push(zeile)
    }
    aus.sort((a, b) => a[0] - b[0])
    return aus
}

/** Antwort auf JSON-Spalten, die als Text liegen. */
function parse(text, ersatz) {
    if (text == null || text === '') return ersatz
    if (typeof text === 'object') return text
    try { return JSON.parse(text) } catch { return ersatz }
}

/*
 * Grössendeckel für gespeicherte Arbeitsstände. Ein Layout ist Konfiguration
 * (Panels, Indikatoren mit Parametern) — ein paar Kilobyte. Ein Deckel schützt
 * die gemeinsame Datenbank vor einem Fehler im Browser, der Kerzen oder ganze
 * Serien ins Layout schreibt.
 */
const MAX_LAYOUT_BYTES = 200 * 1024
const MAX_WATCHLIST_SYMBOLE = 400

function layoutZeile(r) {
    return { id: r.id, name: r.name, aktiv: Number(r.aktiv) === 1, daten: parse(r.daten, {}), geaendertAm: Number(r.geaendertAm) || 0 }
}

function vorlageZeile(r) {
    return { id: r.id, name: r.name, indikatoren: parse(r.indikatoren, []), geaendertAm: Number(r.geaendertAm) || 0 }
}

function watchlistZeile(r) {
    return { id: r.id, name: r.name, symbole: parse(r.symbole, []), reihenfolge: Number(r.reihenfolge) || 0, geaendertAm: Number(r.geaendertAm) || 0 }
}

/** Ganzzahlige, positive ID aus dem Pfad — sonst null (→ 400 statt eines 500 aus der Datenbank). */
function idAus(req) {
    const id = Number(req.params.id)
    return Number.isSafeInteger(id) && id > 0 ? id : null
}

/*
 * Versionsprüfung für Layout und Watchlist. `geaendertAm` ist der Stand: der
 * Browser schickt mit, welchen er zuletzt gesehen hat, und das Update greift
 * nur, wenn die Zeile noch so ist. Vorher gewann still der letzte Schreiber —
 * zwei offene Fenster (oder NAS und Testcontainer) überschrieben sich
 * gegenseitig das ganze Layout, und der Abbau der Seite speicherte den alten
 * Stand eines Hintergrund-Tabs über den neuen.
 * Streng steigend, damit zwei Speicherungen in derselben Millisekunde nicht
 * denselben Stand tragen.
 */
function naechsterStand(alt) {
    return Math.max(Date.now(), (Number(alt?.geaendertAm) || 0) + 1)
}
async function aktualisiereMitStand(knex, tabelle, alt, patch, stand) {
    let q = knex(tabelle).where('id', alt.id)
    if (stand !== undefined && stand !== null) {
        const s = Number(stand)
        if (!Number.isFinite(s)) return { fehler: 400 }
        q = q.andWhere('geaendertAm', s)
    }
    const n = await q.update(patch)
    return { getroffen: n === 1 }
}

/** Watchlist-Einträge säubern: {symbol, markt}, ohne Doppelte, nur gültige Symbole. */
export function saubereSymbole(eingabe) {
    if (!Array.isArray(eingabe)) return []
    const gesehen = new Set()
    const aus = []
    for (const e of eingabe) {
        const symbol = String(e?.symbol || '').toUpperCase()
        const markt = e?.markt === 'spot' ? 'spot' : 'futures'
        if (!SYMBOL_RE.test(symbol)) continue
        const schluessel = `${markt}|${symbol}`
        if (gesehen.has(schluessel)) continue
        gesehen.add(schluessel)
        aus.push({ symbol, markt })
        if (aus.length >= MAX_WATCHLIST_SYMBOLE) break
    }
    return aus
}

/** Werkzeuge, die gespeichert werden dürfen (`messen` ist flüchtig). */
export const ZEICHEN_TYPEN = ['horizontale', 'strahlH', 'vertikale', 'trendlinie', 'strahl', 'kanal', 'rechteck', 'fib', 'position', 'text', 'volprofil', 'avwap',
    'fibExt', 'pfeil', 'ellipse', 'pinsel', 'pfad', 'emoji']
const MAX_PUNKTE = 4
/**
 * Mindestpunkte je Typ — wie `mindestPunkte()` in src/utils/chart/zeichnungen/werkzeuge.js
 * (Klicks; Position 3, Pinsel 2; der Selbsttest vergleicht beide). Eine Ellipse oder ein
 * Pfeil mit einem Punkt legte vorher das Zeichnen und den Treffertest der ganzen Ebene lahm.
 */
export const MIN_PUNKTE = {
    horizontale: 1, strahlH: 1, vertikale: 1, avwap: 1, text: 1, emoji: 1,
    trendlinie: 2, strahl: 2, rechteck: 2, fib: 2, volprofil: 2, pfeil: 2, ellipse: 2, pinsel: 2, pfad: 2,
    kanal: 3, fibExt: 3, position: 3,
}
/** Pinselstrich: der Browser dünnt auf höchstens 200 Punkte aus (`duenneStrich`), hier mit Luft. */
export const MAX_PINSEL_PUNKTE = 250
// Pfad: so viele Klicks wie PFAD_MAX in werkzeuge.js
export const MAX_PFAD_PUNKTE = 30
const MAX_STIL_BYTES = 4096

/**
 * Eine Zeichnung aus dem Browser prüfen. Punkte stehen in Zeit (ms) + Preis;
 * alles andere wäre beim Wechsel der Zeiteinheit falsch. Gibt `{fehler}` oder
 * die gesäuberten Felder zurück.
 */
export function pruefeZeichnung(roh, { teilweise = false, typ: altTyp = null } = {}) {
    const aus = {}
    if (!teilweise || roh.symbol !== undefined) {
        const symbol = String(roh.symbol || '').toUpperCase()
        if (!SYMBOL_RE.test(symbol)) return { fehler: 'symbol ungültig' }
        aus.symbol = symbol
    }
    if (!teilweise || roh.typ !== undefined) {
        if (!ZEICHEN_TYPEN.includes(roh.typ)) return { fehler: `typ unbekannt: ${roh.typ}` }
        aus.typ = roh.typ
    }
    if (!teilweise || roh.punkte !== undefined) {
        const typ = aus.typ || roh.typ || altTyp
        const max = typ === 'pinsel' ? MAX_PINSEL_PUNKTE : typ === 'pfad' ? MAX_PFAD_PUNKTE : MAX_PUNKTE
        if (!Array.isArray(roh.punkte) || !roh.punkte.length || roh.punkte.length > max) return { fehler: 'punkte ungültig' }
        if (roh.punkte.length < (MIN_PUNKTE[typ] || 1)) return { fehler: `${typ} braucht mindestens ${MIN_PUNKTE[typ]} Punkte` }
        const punkte = []
        for (const x of roh.punkte) {
            const t = Number(x?.t)
            const p = Number(x?.p)
            if (!Number.isFinite(t) || !Number.isFinite(p)) return { fehler: 'punkt ohne Zeit oder Preis' }
            punkte.push({ t: Math.round(t), p })
        }
        // Nach der Zeit ordnen (ausser Strahl/Fibonacci/Position): „rechts" heisst dann
        // in Bild, Treffertest und Alarm dasselbe — über den SPÄTEREN Punkt hinaus.
        aus.punkte = JSON.stringify(ordnePunkte(aus.typ || roh.typ || altTyp, punkte))
    }
    if (roh.stil !== undefined) {
        const text = JSON.stringify(roh.stil && typeof roh.stil === 'object' ? roh.stil : {})
        if (text.length > MAX_STIL_BYTES) return { fehler: 'stil zu gross' }
        aus.stil = text
    }
    if (roh.sichtbarAuf !== undefined) {
        aus.sichtbarAuf = Array.isArray(roh.sichtbarAuf)
            ? JSON.stringify(roh.sichtbarAuf.filter((i) => INTERVALLE.includes(i)))
            : null
    }
    if (roh.gesperrt !== undefined) aus.gesperrt = roh.gesperrt ? 1 : 0
    if (roh.versteckt !== undefined) aus.versteckt = roh.versteckt ? 1 : 0
    // Eigene Gruppe (Objekte-Reiter); leer = keine
    if (roh.gruppe !== undefined) aus.gruppe = String(roh.gruppe ?? '').replace(/\s+/g, ' ').trim().slice(0, 80) || null
    return { daten: aus }
}

function zeichnungZeile(r) {
    return {
        id: r.id, symbol: r.symbol, typ: r.typ,
        // ältere Zeichnungen (vor der Ordnung beim Speichern) beim Lesen ordnen
        punkte: ordnePunkte(r.typ, parse(r.punkte, [])), stil: parse(r.stil, {}),
        sichtbarAuf: parse(r.sichtbarAuf, null),
        gesperrt: Number(r.gesperrt) === 1, versteckt: Number(r.versteckt) === 1, gruppe: r.gruppe || null,
        erstelltAm: Number(r.erstelltAm) || 0, geaendertAm: Number(r.geaendertAm) || 0,
    }
}

function name(eingabe, ersatz) {
    const n = String(eingabe ?? '').trim().slice(0, 80)
    return n || ersatz
}

/*
 * Binance-Gewicht. Der Takt in `binance-takt.js` zählt das FUTURES-Budget der
 * IP (Engine, Ranglisten, Radar teilen es); Spot hat ein eigenes, viel
 * grösseres. Deshalb meldet nur ein Futures-Abruf sein Gewicht und seine
 * Strafe dorthin — ein Spot-429 sperrte vorher 30 s alle Futures-Abrufe, und
 * die Spot-Header überschrieben die Futures-Zählung.
 * Kosten der Futures-Klines: < 100 → 1, < 500 → 2, ≤ 1000 → 5, darüber 10.
 */
export function klinesGewicht(limit) {
    return limit < 100 ? 1 : limit < 500 ? 2 : limit <= 1000 ? 5 : 10
}
const GEWICHT_WARTEN_MS = 15_000
/** Auf Kopfraum warten, aber eine Browser-Anfrage nicht minutenlang hängen lassen. */
async function futuresGewicht(kosten) {
    if (pausiertBis()) return false
    let uhr
    const frist = new Promise((r) => { uhr = setTimeout(() => r(false), GEWICHT_WARTEN_MS) })
    try {
        return await Promise.race([warteAufGewicht(kosten).then(() => true), frist])
    } catch { return false } finally { clearTimeout(uhr) }
}
function sendeGedrosselt(res) {
    const bis = pausiertBis()
    if (bis) res.setHeader('Retry-After', String(Math.max(1, Math.ceil((bis - Date.now()) / 1000))))
    return res.status(429).json({ error: 'Binance-Rate-Limit erreicht. Bitte kurz warten.', gedrosselt: true })
}

// Orderbuch fürs Chart (Wände): kurz zwischengespeichert, gleichzeitige Abrufe geteilt —
// jedes offene Panel fragte alle 5 s selbst (Futures limit 500 = Gewicht 10, Spot 25).
// Bewusst NICHT in /api/binance/depth: der Bookmap-Abgleich braucht einen frischen Snapshot,
// ein älterer liesse die Update-Ids nicht anschliessen.
// Über die gewählte Marktdatenquelle; Bitget gibt höchstens 100 Stufen je Seite
// (Binance 500) — die Wände reichen dort weniger weit, der Hinweis im Chart sagt wie weit.
const TIEFE_TTL_MS = 4000
const tiefeCache = new Map()     // quelle|markt|symbol → { t, daten, laeuft }

/*
 * Aktien-Futures: die Börsen liefern unbereinigte Kerzen — nach einem Split
 * steht ein Sprung im Chart, und jeder Indikator rechnet über ihn hinweg
 * (`server/aktien/splits.js`). Die Kerzen vor dem Split werden deshalb
 * umgerechnet, bevor sie den Browser erreichen. Der Chart lädt seitenweise;
 * wo der Sprung liegt, wird je Quelle, Symbol und Zeiteinheit gemerkt.
 */
const splitWissen = new Map()   // quelle|symbol|interval → Map(Split-Zeit → erste Kerze danach)

async function mitSplits(quelle, symbol, interval, kerzen) {
    if (!Array.isArray(kerzen) || !kerzen.length || quelle === 'binance-spot') return { kerzen, splits: 0 }
    let aktie = null
    // Die Börse des Panels, nicht die Marktdatenquelle: nur ihre Listung sagt, ob DIESE Kerzen eine Aktie sind (BUG-K-001).
    try { aktie = await aktienKontext(symbol, { boerse: quelle === 'binance-futures' ? 'binance' : quelle }) } catch { aktie = null }
    if (!aktie?.splits?.length) return { kerzen, splits: 0 }
    const schluessel = `${quelle}|${symbol}|${interval}`
    if (!splitWissen.has(schluessel)) splitWissen.set(schluessel, new Map())
    const alsObjekte = kerzen.map(([t, o, h, l, c, v, vb]) => ({ t, o, h, l, c, v, ...(vb !== undefined ? { vb } : {}) }))
    const erg = bereinigeSeite(alsObjekte, aktie.splits, splitWissen.get(schluessel))
    if (!erg.angewendet) return { kerzen, splits: 0 }
    return {
        kerzen: erg.kerzen.map((k) => (k.vb !== undefined ? [k.t, k.o, k.h, k.l, k.c, k.v, k.vb] : [k.t, k.o, k.h, k.l, k.c, k.v])),
        splits: erg.angewendet,
    }
}

export function setupChartRoutes(app) {

    /**
     * GET /api/chart/signale?strategie=lsob|ema_touch&symbol=&interval=&markt=&params=
     * Signalverlauf für die Indikatoren „LSOB" (alt) und „GUSS" und die Trade-Bilder.
     */
    app.get('/api/chart/signale', async (req, res) => {
        try {
            const strategyId = String(req.query.strategie || '')
            if (!SIGNAL_STRATEGIEN.includes(strategyId)) return res.status(400).json({ error: 'strategie unbekannt' })
            const symbol = String(req.query.symbol || '').toUpperCase()
            if (!SYMBOL_RE.test(symbol)) return res.status(400).json({ error: 'symbol ungültig' })
            const timeframe = String(req.query.interval || '')
            const strategie = getStrategy(strategyId)
            if (!strategie.supportedTimeframes.includes(timeframe)) {
                return res.status(400).json({ error: `${strategie.name || strategyId} läuft nur auf ${strategie.supportedTimeframes.join(', ')}` })
            }
            let roh = {}
            try { roh = req.query.params ? JSON.parse(String(req.query.params)) : {} } catch { return res.status(400).json({ error: 'params kein JSON' }) }
            if (!roh || typeof roh !== 'object' || Array.isArray(roh)) roh = {}
            res.json(await holeSignale(strategyId, symbol, timeframe, req.query.markt === 'spot' ? 'spot' : 'futures', roh))
        } catch (e) {
            if (marktdaten.sendeWennAus(res, e)) return
            const st = e.response?.status || e.status
            if (st === 400 || /invalid symbol|-1121/i.test(String(e.response?.data?.msg || e.message))) {
                return res.status(400).json({ error: `${req.query.symbol || 'Symbol'} gibt es bei der Marktdatenquelle nicht` })
            }
            res.status(500).json({ error: e.message })
        }
    })

    /**
     * GET /api/chart/tiefe?symbol=BTCUSDT&markt=futures
     * Binance-Orderbuch (500 Stufen) für die Wände im Chart; 4 s Cache.
     */
    app.get('/api/chart/tiefe', async (req, res) => {
        const symbol = String(req.query.symbol || '').toUpperCase()
        if (!SYMBOL_RE.test(symbol)) return res.status(400).json({ error: 'symbol fehlt oder ist ungültig' })
        const markt = req.query.markt === 'spot' ? 'spot' : 'futures'
        let anbieter
        try { anbieter = await marktdaten.fordere('orderbuch', { markt }) } catch (e) {
            if (marktdaten.sendeWennAus(res, e)) return
            return res.status(502).json({ error: e.message })
        }
        const binance = anbieter.id === 'binance'
        const k = `${anbieter.id}|${markt}|${symbol}`
        const c = tiefeCache.get(k)
        if (c?.daten && Date.now() - c.t < TIEFE_TTL_MS) return res.json(c.daten)
        if (c?.laeuft) {
            try { return res.json(await c.laeuft) } catch (e) { return res.status(e.status || 502).json({ error: e.message }) }
        }
        const laeuft = (async () => {
            if (binance && markt === 'futures' && !(await futuresGewicht(10))) {
                const e = new Error('Binance-Rate-Limit erreicht. Bitte kurz warten.'); e.status = 429; throw e
            }
            try {
                // Gewicht und 429/418 meldet der Binance-Anbieter selbst an die Bremse (nur Futures).
                const b = await anbieter.orderbuch(symbol, { markt, tiefe: 500 })
                // Form wie die frühere Binance-Antwort: `bids`/`asks` als [[preis, menge]].
                return { lastUpdateId: b.lastUpdateId, T: b.ts, bids: b.bids, asks: b.asks, quelle: anbieter.id }
            } catch (e) {
                const st = e.response?.status
                const f = new Error(e.response?.data?.msg || e.message); f.status = st >= 400 && st < 500 ? st : 502; throw f
            }
        })()
        tiefeCache.set(k, { ...(c || {}), laeuft })
        try {
            const daten = await laeuft
            tiefeCache.set(k, { t: Date.now(), daten })
            if (tiefeCache.size > 200) tiefeCache.delete(tiefeCache.keys().next().value)
            res.json(daten)
        } catch (e) {
            tiefeCache.delete(k)
            res.status(e.status || 502).json({ error: e.message })
        }
    })

    /**
     * GET /api/chart/kerzen?quelle=binance-futures&symbol=BTCUSDT&interval=1h&endTime=&limit=
     *
     * Ohne `endTime` die jüngsten Kerzen einschliesslich der laufenden; mit
     * `endTime` die Kerzen BIS dahin — so lädt der Chart beim Zurückscrollen
     * nach. Binance akzeptiert `endTime` allein (anders als der ältere Proxy
     * `/api/binance/klines`, der beide Grenzen verlangt).
     *
     * Antwort: { quelle, symbol, interval, kerzen: [[t(ms), o, h, l, c, v], …] }
     */
    app.get('/api/chart/kerzen', async (req, res) => {
        const quelle = String(req.query.quelle || 'binance-futures')
        const q = QUELLEN[quelle]
        if (!q) return res.status(400).json({ error: `Unbekannte Quelle: ${quelle}` })
        const symbol = String(req.query.symbol || '').toUpperCase()
        if (!SYMBOL_RE.test(symbol)) return res.status(400).json({ error: 'symbol fehlt oder ist ungültig' })
        const interval = String(req.query.interval || '1h')
        if (!INTERVALLE.includes(interval)) return res.status(400).json({ error: `Unbekannte Zeiteinheit: ${interval}` })
        const limit = Math.min(Math.max(1, parseInt(req.query.limit, 10) || 1000), q.max)
        const params = { symbol, interval, limit }
        if (req.query.endTime !== undefined && req.query.endTime !== '') {
            const end = Number(req.query.endTime)
            if (!Number.isFinite(end) || end <= 0) return res.status(400).json({ error: 'endTime muss Unix-Millisekunden sein' })
            params.endTime = Math.floor(end)
        }
        if (quelle === 'bitunix' || quelle === 'bitget') {
            try {
                const erg = quelle === 'bitunix'
                    ? await holeBitunix(symbol, interval, limit, params.endTime)
                    : await holeBitget(symbol, interval, limit, params.endTime)
                res.setHeader('Cache-Control', 'no-store')
                const b = await mitSplits(quelle, symbol, interval, erg.kerzen)
                return res.json({ quelle, symbol, interval, ...erg, kerzen: b.kerzen, ...(b.splits ? { splitBereinigt: b.splits } : {}) })
            } catch (e) {
                const status = e.status || e.response?.status || 502
                if (status >= 500 || !e.response) logWarn('chart', `Kerzen ${quelle} ${symbol} ${interval}: ${e.message}`)
                return res.status(status >= 400 && status < 500 ? status : 502).json({ error: e.response?.data?.msg || e.message })
            }
        }
        // Binance nur mit gewählter Marktdatenquelle Binance (S12).
        try { await marktdaten.binanceRest('kerzen', q.markt) } catch (e) {
            if (marktdaten.sendeWennAus(res, e)) return
            return res.status(502).json({ error: e.message })
        }
        const futures = quelle === 'binance-futures'
        if (futures && !(await futuresGewicht(klinesGewicht(limit)))) return sendeGedrosselt(res)
        try {
            // Gewicht und Strafe meldet `binanceHole` (nur Futures) an die Bremse.
            const roh = await marktdaten.binanceHole('kerzen', q.markt, q.pfad, params)
            res.setHeader('Cache-Control', 'no-store')
            const b = await mitSplits(quelle, symbol, interval, kerzenAusBinance(roh))
            res.json({ quelle, symbol, interval, kerzen: b.kerzen, ...(b.splits ? { splitBereinigt: b.splits } : {}) })
        } catch (e) {
            if (marktdaten.sendeWennAus(res, e)) return
            const status = e.response?.status || 502
            if (status === 429 || status === 418) {
                return res.status(429).json({ error: 'Binance-Rate-Limit erreicht. Bitte kurz warten.' })
            }
            // Binance antwortet auf ein unbekanntes Symbol mit 400 / Code -1121.
            const msg = e.response?.data?.msg || e.message
            if (status >= 500 || !e.response) logWarn('chart', `Kerzen ${quelle} ${symbol} ${interval}: ${msg}`)
            res.status(status >= 400 && status < 500 ? status : 502).json({ error: msg })
        }
    })

    /**
     * GET /api/chart/handelbar
     * Basiswährungen je Börse (Futures), damit die Symbolsuche zeigen kann, wo
     * ein Coin wirklich handelbar ist. `null` je Börse heisst UNBEKANNT (Liste
     * nicht abrufbar) — nicht „führt nichts".
     */
    app.get('/api/chart/handelbar', async (_req, res) => {
        try {
            const listen = await ladeListungen()
            const alsListe = (m) => (m?.futures ? [...m.futures] : null)
            res.json({
                bitunix: alsListe(listen.bitunix),
                bitget: alsListe(listen.bitget),
                pionex: alsListe(listen.pionex),
            })
        } catch (e) {
            res.status(502).json({ error: e.message })
        }
    })

    // ── Layouts ──────────────────────────────────────────────────────────
    // Layouts und Watchlists gehören zu einem Markt (`?markt=aktien`, sonst Krypto):
    // ein Aktien-Layout mit NVDA-Panels soll im Krypto-Markt nicht auftauchen und umgekehrt.
    app.get('/api/chart/layouts', async (req, res) => {
        try {
            const zeilen = await getKnex()('chart_layouts').where('anlageklasse', normMarkt(req.query.markt)).orderBy('id')
            res.json(zeilen.map(layoutZeile))
        } catch (e) { res.status(500).json({ error: e.message }) }
    })

    app.post('/api/chart/layouts', async (req, res) => {
        try {
            const daten = req.body?.daten && typeof req.body.daten === 'object' ? req.body.daten : {}
            const text = JSON.stringify(daten)
            if (text.length > MAX_LAYOUT_BYTES) return res.status(413).json({ error: 'Layout zu gross' })
            const knex = getKnex()
            const [zeile] = await knex('chart_layouts')
                .insert({ name: name(req.body?.name, 'Layout'), aktiv: 0, daten: text, geaendertAm: Date.now(), anlageklasse: normMarkt(req.body?.markt) })
                .returning('id')
            const id = typeof zeile === 'object' ? zeile.id : zeile
            if (req.body?.aktiv) {
                // «aktiv» gilt je Markt: das Aktien-Layout löst das aktive Krypto-Layout nicht ab.
                await knex('chart_layouts').where('anlageklasse', normMarkt(req.body?.markt)).update({ aktiv: 0 })
                await knex('chart_layouts').where('id', id).update({ aktiv: 1 })
            }
            res.json(layoutZeile(await knex('chart_layouts').where('id', id).first()))
        } catch (e) { res.status(500).json({ error: e.message }) }
    })

    app.put('/api/chart/layouts/:id', async (req, res) => {
        try {
            const id = idAus(req)
            if (!id) return res.status(400).json({ error: 'ungültige id' })
            const knex = getKnex()
            const alt = await knex('chart_layouts').where('id', id).first()
            if (!alt) return res.status(404).json({ error: 'Layout nicht gefunden' })
            // Nur Inhalt und Name ändern den Stand — „aktiv" setzen ist kein Bearbeiten, sonst
            // liefe nach jedem Layoutwechsel die nächste Speicherung des eigenen Fensters auf 409.
            const patch = {}
            if (req.body?.name !== undefined) patch.name = name(req.body.name, alt.name)
            if (req.body?.daten !== undefined) {
                if (!req.body.daten || typeof req.body.daten !== 'object') return res.status(400).json({ error: 'daten muss ein Objekt sein' })
                const text = JSON.stringify(req.body.daten)
                if (text.length > MAX_LAYOUT_BYTES) return res.status(413).json({ error: 'Layout zu gross' })
                patch.daten = text
            }
            // Geprüft wird nur der Inhalt — ein Umbenennen überschreibt nichts.
            const stand = patch.daten !== undefined ? req.body?.stand : undefined
            let fehler, getroffen = true
            if (Object.keys(patch).length) {
                patch.geaendertAm = naechsterStand(alt);
                ({ fehler, getroffen } = await aktualisiereMitStand(knex, 'chart_layouts', alt, patch, stand))
            }
            if (fehler) return res.status(400).json({ error: 'stand muss eine Zahl sein' })
            if (!getroffen) {
                return res.status(409).json({ error: 'Layout wurde inzwischen anderswo geändert', aktuell: layoutZeile(await knex('chart_layouts').where('id', id).first()) })
            }
            if (req.body?.aktiv) {
                await knex('chart_layouts').whereNot('id', id).where('anlageklasse', normMarkt(alt.anlageklasse)).update({ aktiv: 0 })
                await knex('chart_layouts').where('id', id).update({ aktiv: 1 })
            }
            res.json(layoutZeile(await knex('chart_layouts').where('id', id).first()))
        } catch (e) { res.status(500).json({ error: e.message }) }
    })

    app.delete('/api/chart/layouts/:id', async (req, res) => {
        try {
            const id = idAus(req)
            if (!id) return res.status(400).json({ error: 'ungültige id' })
            await getKnex()('chart_layouts').where('id', id).del()
            res.json({ ok: true })
        } catch (e) { res.status(500).json({ error: e.message }) }
    })

    // ── Watchlists ───────────────────────────────────────────────────────
    app.get('/api/chart/watchlists', async (req, res) => {
        try {
            const zeilen = await getKnex()('chart_watchlists').where('anlageklasse', normMarkt(req.query.markt)).orderBy([{ column: 'reihenfolge' }, { column: 'id' }])
            res.json(zeilen.map(watchlistZeile))
        } catch (e) { res.status(500).json({ error: e.message }) }
    })

    app.post('/api/chart/watchlists', async (req, res) => {
        try {
            const knex = getKnex()
            const [zeile] = await knex('chart_watchlists').insert({
                name: name(req.body?.name, 'Watchlist'),
                symbole: JSON.stringify(saubereSymbole(req.body?.symbole)),
                reihenfolge: Number(req.body?.reihenfolge) || 0,
                geaendertAm: Date.now(),
                anlageklasse: normMarkt(req.body?.markt),
            }).returning('id')
            const id = typeof zeile === 'object' ? zeile.id : zeile
            res.json(watchlistZeile(await knex('chart_watchlists').where('id', id).first()))
        } catch (e) { res.status(500).json({ error: e.message }) }
    })

    app.put('/api/chart/watchlists/:id', async (req, res) => {
        try {
            const id = idAus(req)
            if (!id) return res.status(400).json({ error: 'ungültige id' })
            const knex = getKnex()
            const alt = await knex('chart_watchlists').where('id', id).first()
            if (!alt) return res.status(404).json({ error: 'Watchlist nicht gefunden' })
            const patch = { geaendertAm: naechsterStand(alt) }
            if (req.body?.name !== undefined) patch.name = name(req.body.name, alt.name)
            if (req.body?.symbole !== undefined) patch.symbole = JSON.stringify(saubereSymbole(req.body.symbole))
            if (req.body?.reihenfolge !== undefined) patch.reihenfolge = Number(req.body.reihenfolge) || 0
            const stand = patch.symbole !== undefined ? req.body?.stand : undefined
            const { fehler, getroffen } = await aktualisiereMitStand(knex, 'chart_watchlists', alt, patch, stand)
            if (fehler) return res.status(400).json({ error: 'stand muss eine Zahl sein' })
            if (!getroffen) {
                return res.status(409).json({ error: 'Watchlist wurde inzwischen anderswo geändert', aktuell: watchlistZeile(await knex('chart_watchlists').where('id', id).first()) })
            }
            res.json(watchlistZeile(await knex('chart_watchlists').where('id', id).first()))
        } catch (e) { res.status(500).json({ error: e.message }) }
    })

    app.delete('/api/chart/watchlists/:id', async (req, res) => {
        try {
            const id = idAus(req)
            if (!id) return res.status(400).json({ error: 'ungültige id' })
            await getKnex()('chart_watchlists').where('id', id).del()
            res.json({ ok: true })
        } catch (e) { res.status(500).json({ error: e.message }) }
    })

    // ── Startkurse der Watchlist ─────────────────────────────────────────
    /*
     * GET /api/chart/ticker?markt=futures&symbole=BTCUSDT,ETHUSDT
     *
     * Die Watchlist bekommt ihre Kurse per miniTicker-Stream — bis zum ersten
     * Tick (und nach jeder Neuverbindung) stand dort „—". Je Symbol ein
     * 24h-Ticker (Gewicht 1; der Sammelabruf aller Symbole kostet 40), 10 s im
     * Speicher, damit mehrere offene Fenster nicht mehrfach fragen.
     */
    const tickerCache = new Map()     // markt|symbol → { zeit, wert }
    app.get('/api/chart/ticker', async (req, res) => {
        try {
            const markt = req.query.markt === 'spot' ? 'spot' : 'futures'
            const symbole = String(req.query.symbole || '').toUpperCase().split(',').filter((x) => SYMBOL_RE.test(x)).slice(0, 40)
            // Über die gewählte Marktdatenquelle (S12); ohne Ticker-Fähigkeit `{ aus: true }`.
            const anbieter = await marktdaten.fordere('ticker', { markt })
            const binance = anbieter.id === 'binance'
            const aus = {}
            await Promise.all(symbole.map(async (sym) => {
                const k = `${anbieter.id}|${markt}|${sym}`
                const c = tickerCache.get(k)
                if (c && Date.now() - c.zeit < (c.fehlt ? 5 * 60_000 : 10_000)) { if (c.wert) aus[sym] = c.wert; return }
                // Während einer Binance-Strafe gar nicht erst fragen — jeder weitere Abruf verlängert sie.
                if (binance && markt === 'futures' && pausiertBis()) { if (c?.wert) aus[sym] = c.wert; return }
                try {
                    // NUR 429/418 sind eine Drosselung — der Binance-Anbieter meldet sie selbst
                    // (nur Futures). Früher setzte melde429 für jeden Status eine 30-s-Sperre
                    // aller Binance-Historienabrufe — ein delistetes Symbol in der Watchlist (400)
                    // legte so Coin-Radar und Ergebnis-Tracking still.
                    const z = await anbieter.ticker24hEinzeln(sym, { markt })
                    // q = 24h-Umsatz in USDT — der Chart misst daran, ob eine Orderbuch-Wand gross ist
                    const wert = { c: z.preis, o: z.eroeffnung, q: z.umsatzQuote }
                    if (Number.isFinite(wert.c)) { tickerCache.set(k, { zeit: Date.now(), wert }); aus[sym] = wert }
                } catch (e) {
                    const st = e.response?.status
                    // Unbekanntes Symbol: 5 Minuten nicht wieder fragen (der Stream liefert es auch nicht).
                    if (st === 400) tickerCache.set(k, { zeit: Date.now(), wert: null, fehlt: true })
                }
            }))
            res.json({ markt, quelle: anbieter.id, kurse: aus })
        } catch (e) {
            if (marktdaten.sendeWennAus(res, e)) return
            res.status(500).json({ error: e.message })
        }
    })

    // ── Indikator-Vorlagen ───────────────────────────────────────────────
    app.get('/api/chart/vorlagen', async (_req, res) => {
        try {
            const zeilen = await getKnex()('chart_vorlagen').orderBy([{ column: 'name' }, { column: 'id' }])
            res.json(zeilen.map(vorlageZeile))
        } catch (e) { res.status(500).json({ error: e.message }) }
    })

    app.post('/api/chart/vorlagen', async (req, res) => {
        try {
            const v = saubereVorlage(req.body?.indikatoren)
            if (!v.ok) return res.status(400).json({ error: v.fehler })
            const knex = getKnex()
            const [zeile] = await knex('chart_vorlagen').insert({
                name: name(req.body?.name, 'Vorlage'),
                indikatoren: JSON.stringify(v.indikatoren),
                geaendertAm: Date.now(),
            }).returning('id')
            const id = typeof zeile === 'object' ? zeile.id : zeile
            res.json(vorlageZeile(await knex('chart_vorlagen').where('id', id).first()))
        } catch (e) { res.status(500).json({ error: e.message }) }
    })

    app.put('/api/chart/vorlagen/:id', async (req, res) => {
        try {
            const id = idAus(req)
            if (!id) return res.status(400).json({ error: 'ungültige id' })
            const knex = getKnex()
            const alt = await knex('chart_vorlagen').where('id', id).first()
            if (!alt) return res.status(404).json({ error: 'Vorlage nicht gefunden' })
            const patch = { geaendertAm: Date.now() }
            if (req.body?.name !== undefined) patch.name = name(req.body.name, alt.name)
            if (req.body?.indikatoren !== undefined) {
                const v = saubereVorlage(req.body.indikatoren)
                if (!v.ok) return res.status(400).json({ error: v.fehler })
                patch.indikatoren = JSON.stringify(v.indikatoren)
            }
            await knex('chart_vorlagen').where('id', id).update(patch)
            res.json(vorlageZeile(await knex('chart_vorlagen').where('id', id).first()))
        } catch (e) { res.status(500).json({ error: e.message }) }
    })

    app.delete('/api/chart/vorlagen/:id', async (req, res) => {
        try {
            const id = idAus(req)
            if (!id) return res.status(400).json({ error: 'ungültige id' })
            await getKnex()('chart_vorlagen').where('id', id).del()
            res.json({ ok: true })
        } catch (e) { res.status(500).json({ error: e.message }) }
    })

    /**
     * GET /api/chart/journal?symbol=BTCUSDT&von=<ms>&bis=<ms>
     *
     * Eigene Trades des Symbols, deren Laufzeit den Zeitraum berührt, mit
     * Anfangs-Stop, R, Teil-Fills, SL/TP-Verlauf, Notizen und Tags. Die
     * Tageszeilen werden mit einer Woche Vorlauf gelesen: eine Zeile steht
     * unter dem Tag des Schliessens, ein Swing-Trade kann Tage davor begonnen
     * haben.
     */
    app.get('/api/chart/journal', async (req, res) => {
        try {
            const symbol = String(req.query.symbol || '').toUpperCase()
            if (!SYMBOL_RE.test(symbol)) return res.status(400).json({ error: 'symbol ungültig' })
            const bis = Number(req.query.bis) || Date.now()
            const von = Number(req.query.von) || bis - 90 * 86_400_000
            if (!(von < bis)) return res.status(400).json({ error: 'von muss vor bis liegen' })
            const knex = getKnex()
            const zeilen = await knex('trades')
                .select('dateUnix', 'broker', 'trades')
                .where('dateUnix', '>=', Math.floor(von / 1000) - 7 * 86400)
                .where('dateUnix', '<=', Math.ceil(bis / 1000) + 86400)
            const trades = tradesAusZeilen(zeilen, symbol, von, bis)
            // Grosse Zeiträume (Wochenchart über Jahre) sollen den Browser nicht
            // mit Tausenden Markern fluten — die jüngsten zählen.
            const begrenzt = trades.slice(-500)
            const ids = begrenzt.map((t) => t.id)
            const notizen = []
            const tags = []
            for (let i = 0; i < ids.length; i += 400) {
                const stueck = ids.slice(i, i + 400)
                notizen.push(...await knex('notes')
                    .select('tradeId', 'note', 'entryNote', 'closingNote', 'playbook', 'timeframe', 'tradeType', 'strategyFollowed',
                        'screenshotId', 'trendScreenshotId', 'closingScreenshotId', 'tradingMetadata')
                    .whereIn('tradeId', stueck))
                tags.push(...await knex('tags').select('tradeId', 'tags', 'closingTags').whereIn('tradeId', stueck))
            }
            res.json({ symbol, von, bis, gekappt: trades.length > begrenzt.length, trades: mitNotizen(begrenzt, notizen, tags) })
        } catch (e) { res.status(500).json({ error: e.message }) }
    })

    /**
     * GET /api/chart/hebelzonen?symbol=
     * Dieselbe Verdichtung wie in der Handelslage — ein MODELL aus OI-Verlauf
     * und Kerzen, keine Messung (siehe `shared/leverageMap.js`) —, aber über
     * 4 Tage und ±20 % (`CHART_STUNDEN`/`CHART_SPANNE_PCT`). Zwischen-
     * gespeichert 2 min; die Rohpunkte teilen sich ohnehin den Cache der
     * Liquidationskarte.
     */
    app.get('/api/chart/hebelzonen', async (req, res) => {
        const symbol = String(req.query.symbol || '').toUpperCase()
        if (!SYMBOL_RE.test(symbol)) return res.status(400).json({ error: 'symbol ungültig' })
        try {
            // OI-Historie gibt es nur bei Binance — vor dem Cache prüfen, sonst
            // lieferte ein warmer Eintrag nach dem Abwählen weiter Zonen.
            await marktdaten.binanceRest('oiHistorie', 'futures')
            // `ausCache` verteilt die Antwort per Spread — deshalb verpackt,
            // sonst würde aus `null` ein leeres Objekt mit Zeitstempel.
            // Fenster und Band der Liquidationskarte (4 Tage, ±20 %), nicht die engen Werte der Handelslage
            const { zonen, veraltet } = await ausCache(`chart_hebelzonen3|${symbol}`, 2 * 60 * 1000,
                async () => ({ zonen: await holeHebelzonen(symbol, { sollIst: true, spannePct: CHART_SPANNE_PCT, stunden: CHART_STUNDEN }) }))
            res.json({ symbol, zonen: zonen || null, veraltet: !!veraltet })
        } catch (e) {
            if (marktdaten.sendeWennAus(res, e)) return
            res.status(502).json({ error: e.message })
        }
    })

    /**
     * GET /api/chart/funding?symbol=
     * Die letzten 180 Tage, 10 min zwischengespeichert. Der Satz bleibt
     * Rohwert je Zahlung; die Umrechnung auf 8 h macht der Browser mit dem
     * gemessenen Abstand der Zahlungen (31 von 50 Top-Perps zahlen 4-stündlich).
     */
    app.get('/api/chart/funding', async (req, res) => {
        const symbol = String(req.query.symbol || '').toUpperCase()
        if (!SYMBOL_RE.test(symbol)) return res.status(400).json({ error: 'symbol ungültig' })
        try {
            // Quelle im Schlüssel: Bitget und Binance zahlen nicht dieselben Sätze.
            const anbieter = await marktdaten.fordere('funding')
            const { punkte } = await ausCache(`chart_funding|${anbieter.id}|${symbol}`, 10 * 60 * 1000,
                async () => ({ punkte: await getFundingHistory(symbol, Date.now() - 180 * 86_400_000, Date.now()) }))
            res.json({ symbol, quelle: anbieter.id, punkte: punkte || [] })
        } catch (e) {
            if (marktdaten.sendeWennAus(res, e)) return
            res.status(502).json({ error: e.message })
        }
    })

    // ── Zeichnungen ──────────────────────────────────────────────────────
    app.get('/api/chart/zeichnungen', async (req, res) => {
        try {
            const symbol = String(req.query.symbol || '').toUpperCase()
            let q = getKnex()('chart_zeichnungen').orderBy('id')
            if (symbol) {
                if (!SYMBOL_RE.test(symbol)) return res.status(400).json({ error: 'symbol ungültig' })
                q = q.where('symbol', symbol)
            }
            res.json((await q).map(zeichnungZeile))
        } catch (e) { res.status(500).json({ error: e.message }) }
    })

    app.post('/api/chart/zeichnungen', async (req, res) => {
        try {
            const { fehler, daten } = pruefeZeichnung(req.body || {})
            if (fehler) return res.status(400).json({ error: fehler })
            const jetzt = Date.now()
            const knex = getKnex()
            const [zeile] = await knex('chart_zeichnungen')
                .insert({ stil: '{}', ...daten, erstelltAm: jetzt, geaendertAm: jetzt })
                .returning('id')
            const id = typeof zeile === 'object' ? zeile.id : zeile
            res.json(zeichnungZeile(await knex('chart_zeichnungen').where('id', id).first()))
        } catch (e) { res.status(500).json({ error: e.message }) }
    })

    app.put('/api/chart/zeichnungen/:id', async (req, res) => {
        try {
            const id = idAus(req)
            if (!id) return res.status(400).json({ error: 'ungültige id' })
            const knex = getKnex()
            const alt = await knex('chart_zeichnungen').where('id', id).first()
            if (!alt) return res.status(404).json({ error: 'Zeichnung nicht gefunden' })
            // Typ und Symbol sind fest: ein Alarm auf dieser Linie prüft die Passung nur beim
            // Anlegen und rechnete danach mit einer Geometrie, die nicht mehr passt.
            const koerper = { ...(req.body || {}) }
            if (koerper.typ !== undefined && koerper.typ !== alt.typ) return res.status(400).json({ error: 'typ einer Zeichnung ist nicht änderbar' })
            if (koerper.symbol !== undefined && String(koerper.symbol).toUpperCase() !== alt.symbol) return res.status(400).json({ error: 'symbol einer Zeichnung ist nicht änderbar' })
            delete koerper.typ
            delete koerper.symbol
            const { fehler, daten } = pruefeZeichnung(koerper, { teilweise: true, typ: alt.typ })
            if (fehler) return res.status(400).json({ error: fehler })
            await knex('chart_zeichnungen').where('id', id).update({ ...daten, geaendertAm: Date.now() })
            res.json(zeichnungZeile(await knex('chart_zeichnungen').where('id', id).first()))
        } catch (e) { res.status(500).json({ error: e.message }) }
    })

    app.delete('/api/chart/zeichnungen/:id', async (req, res) => {
        try {
            const id = idAus(req)
            if (!id) return res.status(400).json({ error: 'ungültige id' })
            const knex = getKnex()
            // Ein Alarm auf dieser Linie hätte danach keine Geometrie mehr —
            // er geht mit, statt still nie wieder auszulösen.
            await knex('chart_alarme').where('zeichnungId', id).del()
            await knex('chart_zeichnungen').where('id', id).del()
            res.json({ ok: true })
        } catch (e) { res.status(500).json({ error: e.message }) }
    })
}
