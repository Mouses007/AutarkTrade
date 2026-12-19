/**
 * Lücken in der Trade-Aufzeichnung erkennen und aus Binance nachladen.
 *
 * Der Footprint kommt nur aus der eigenen Aufzeichnung (`live_recordings`,
 * Art `trades`). Hängt der Seitenkanal des Recorders oder läuft ein Deploy,
 * fehlen dort Minuten — bisher sah man das nur am Stundenrand, eine Lücke
 * MITTEN in der Stunde blieb eine leere Kerze ohne Hinweis.
 *
 * Erkannt wird jetzt jede Pause ohne einen einzigen Trade von mehr als
 * `LUECKE_MS`. Für die aufgezeichneten Symbole (liquide Perps) ist das nie
 * echte Ruhe; wo doch, findet das Nachladen eben nichts, und die Stunde
 * gilt danach als geprüft.
 *
 * Nachgeladen wird über `GET /fapi/v1/aggTrades` bzw. `/api/v3/aggTrades` —
 * dieselben aggTrades wie im Stream (gleiche Aggregat-IDs, gleiche Seite).
 * Nur für ABGESCHLOSSENE Stunden (`REIFE_MS` nach Stundenende): die laufende
 * schreibt der Recorder alle 30 s komplett neu und würde Nachgeladenes
 * wieder löschen. Nur der Prozess mit der Recorder-Führung schreibt.
 *
 * Eine fertig nachgeladene Stunde trägt `rows = 1` (der Recorder schreibt bei
 * Trades immer 0) — sie gilt als lückenlos geprüft und wird nicht wieder
 * abgefragt. Schreibt der Recorder die Stunde später doch neu (Fehlerpfad),
 * fällt die Marke weg, und sie wird einmal mehr geprüft — mehr nicht.
 */
import zlib from 'zlib'
import { promisify } from 'util'
import { getKnex } from './database.js'
import { logWarn } from './logger.js'
import * as marktdaten from './marktdaten/index.js'
import { warteAufGewicht } from './binance-takt.js'

const gzip = promisify(zlib.gzip)
const gunzip = promisify(zlib.gunzip)
export const STUNDE = 3_600_000
/** Längste Pause ohne Trade, die noch keine Lücke ist. */
export const LUECKE_MS = 60_000
/** So lange nach Stundenende, bis eine Stunde nachgeladen werden darf. */
export const REIFE_MS = 5 * 60_000
/** `rows`-Marke einer nachgeladenen, lückenlos geprüften Stunde. */
export const GEPRUEFT = 1
const SEITE_MAX = 1000
const SEITEN_JE_AUFTRAG = 400
const WARTESCHLANGE_MAX = 200
const PFAD = { futures: '/fapi/v1/aggTrades', spot: '/api/v3/aggTrades' }
// Binance-Gewicht je Abruf: USDⓈ-M 20, Spot 4
const GEWICHT = { futures: 20, spot: 4 }

// ── Rein ────────────────────────────────────────────────────────────────

/**
 * Lückenlos aufgezeichnete Abschnitte einer Stunde aus ihren Trades
 * (`[t, preis, menge, seite]`, aufsteigend). Liegt der erste/letzte Trade
 * höchstens `LUECKE_MS` vom Stundenrand, reicht der Abschnitt bis an den
 * Rand — so schliessen Nachbarstunden lückenlos aneinander.
 */
export function abschnitteDerStunde(h, events, { geprueft = false } = {}) {
    if (geprueft) return [[h, h + STUNDE]]
    if (!events?.length) return []
    const aus = []
    let a = events[0][0] - h <= LUECKE_MS ? h : events[0][0]
    let vorher = events[0][0]
    for (let i = 1; i < events.length; i++) {
        const t = events[i][0]
        if (t - vorher > LUECKE_MS) { aus.push([a, vorher]); a = t }
        vorher = t
    }
    aus.push([a, h + STUNDE - vorher <= LUECKE_MS ? h + STUNDE : vorher])
    return aus
}

/** Lücken einer Stunde: was in [h, h+1h) von keinem Abschnitt gedeckt ist (länger als `LUECKE_MS`). */
export function lueckenDerStunde(h, abschnitte) {
    const aus = []
    let ab = h
    for (const [a, b] of abschnitte) {
        if (a - ab > LUECKE_MS) aus.push([ab, a])
        ab = Math.max(ab, b)
    }
    if (h + STUNDE - ab > LUECKE_MS) aus.push([ab, h + STUNDE])
    return aus
}

/** Abschnitte mehrerer Stunden zusammenlegen, wo höchstens `LUECKE_MS` dazwischen liegt. */
export function verbindeAbschnitte(liste) {
    const aus = []
    for (const [a, b] of [...liste].sort((x, y) => x[0] - y[0])) {
        const letzt = aus[aus.length - 1]
        if (letzt && a - letzt[1] <= LUECKE_MS) letzt[1] = Math.max(letzt[1], b)
        else aus.push([a, b])
    }
    return aus
}

/** Binance-aggTrades (REST) → Aufzeichnungsform; Seite 1 = Käufer aggressiv (m=false), wie im Stream. */
export function alsEvents(zeilen) {
    const aus = []
    for (const z of zeilen || []) {
        const t = Number(z.T), p = +z.p, q = +z.q
        if (!Number.isFinite(t) || !Number.isFinite(p) || !Number.isFinite(q) || q <= 0) continue
        aus.push([t, p, q, z.m ? 0 : 1])
    }
    return aus
}

/** Bestand und Nachgeladenes vereinen — gleicher Schlüssel wie der Recorder beim Übernehmen, aufsteigend. */
export function mischeTrades(alt, neu) {
    const schon = new Set((alt || []).map((e) => `${e[0]}|${e[1]}|${e[2]}|${e[3]}`))
    const dazu = (neu || []).filter((e) => !schon.has(`${e[0]}|${e[1]}|${e[2]}|${e[3]}`))
    return { alle: (alt || []).concat(dazu).sort((a, b) => a[0] - b[0]), neu: dazu.length }
}

/** Darf diese Stunde schon nachgeladen werden? */
export const istReif = (h, jetzt = Date.now()) => h + STUNDE + REIFE_MS <= jetzt

// ── Nachladen ───────────────────────────────────────────────────────────

const warteschlange = new Map()   // `symbol|markt|h` → { symbol, markt, h, luecken }
const gesperrtBis = new Map()     // `symbol|markt|h` → Zeit des nächsten Versuchs
let laeuft = false
let nachErledigt = () => {}

/** Rückruf nach jeder geschriebenen Stunde (Footprint leert dort seinen Zwischenspeicher). */
export function beiErledigt(fn) { nachErledigt = fn }

/**
 * Lücken einer Stunde zum Nachladen vormerken. Nur reife Stunden; doppelte
 * und frisch gescheiterte werden still übergangen. Gibt zurück, ob vorgemerkt.
 */
export function vormerken(symbol, markt, h, luecken, jetzt = Date.now()) {
    if (!luecken?.length || !istReif(h, jetzt) || !PFAD[markt]) return false
    const k = `${symbol}|${markt}|${h}`
    if (warteschlange.has(k) || (gesperrtBis.get(k) || 0) > jetzt) return false
    if (warteschlange.size >= WARTESCHLANGE_MAX) return false
    warteschlange.set(k, { symbol, markt, h, luecken })
    if (!laeuft) arbeite().catch(() => {})
    return true
}

/** Für den Selbsttest. */
export const warteschlangeStand = () => ({ anzahl: warteschlange.size, laeuft })
export function leereWarteschlange() { warteschlange.clear(); gesperrtBis.clear() }

async function darfSchreiben() {
    try {
        const { recorderFuehrt } = await import('./live-recorder.js')
        return recorderFuehrt()
    } catch { return false }
}

/** Alle aggTrades in [von, bis) — erste Seite über die Zeit, danach über die Aggregat-ID. */
async function holeLuecke(symbol, markt, von, bis) {
    const aus = []
    let params = { symbol, startTime: von, endTime: Math.min(bis, von + STUNDE) - 1, limit: SEITE_MAX }
    for (let seite = 0; seite < SEITEN_JE_AUFTRAG; seite++) {
        await warteAufGewicht(GEWICHT[markt])
        const zeilen = await marktdaten.binanceHole('streams', markt, PFAD[markt], params)
        if (!Array.isArray(zeilen) || !zeilen.length) return aus
        let ende = false
        for (const z of zeilen) {
            if (Number(z.T) >= bis) { ende = true; break }
            aus.push(z)
        }
        if (ende || zeilen.length < SEITE_MAX) return aus
        params = { symbol, fromId: Number(zeilen[zeilen.length - 1].a) + 1, limit: SEITE_MAX }
    }
    throw new Error(`mehr als ${SEITEN_JE_AUFTRAG} Seiten`)
}

async function erledige({ symbol, markt, h, luecken }) {
    const roh = []
    for (const [a, b] of luecken) roh.push(...await holeLuecke(symbol, markt, a, b))
    const knex = getKnex()
    const wo = { symbol, market: markt, kind: 'trades', hourStart: h }
    const zeile = await knex('live_recordings').where(wo).first('payload')
    const alt = zeile?.payload ? JSON.parse((await gunzip(zeile.payload)).toString('utf8')) : []
    const { alle, neu } = mischeTrades(alt, alsEvents(roh))
    const payload = await gzip(Buffer.from(JSON.stringify(alle), 'utf8'))
    await knex('live_recordings')
        .insert({
            ...wo, frameMs: 0, rows: GEPRUEFT, cols: alle.length, bucketSize: 0, quantRef: 0,
            bytes: payload.length, payload, createdAt: Date.now(),
        })
        .onConflict(['symbol', 'market', 'kind', 'hourStart'])
        .merge()
    const dauer = luecken.reduce((s, [a, b]) => s + (b - a), 0)
    console.log(` -> [footprint] ${symbol} ${markt} ${new Date(h).toISOString().slice(0, 13)}h: `
        + `${luecken.length} Lücke(n), ${Math.round(dauer / 1000)} s, ${neu} Trades nachgeladen`)
    nachErledigt(symbol, markt, h)
}

async function arbeite() {
    laeuft = true
    try {
        while (warteschlange.size) {
            const [k, auftrag] = warteschlange.entries().next().value
            if (!(await darfSchreiben())) { warteschlange.clear(); return }
            try {
                await erledige(auftrag)
            } catch (e) {
                if (e instanceof marktdaten.MarktdatenAus) { warteschlange.clear(); return }
                const status = e?.response?.status
                // 400 = Symbol dort unbekannt: lange Ruhe; sonst in 30 min wieder
                gesperrtBis.set(k, Date.now() + (status === 400 ? 6 * STUNDE : 30 * 60_000))
                logWarn('footprint-luecken', `${auftrag.symbol} ${auftrag.markt} ${new Date(auftrag.h).toISOString()}: ${e.message}`)
            } finally {
                warteschlange.delete(k)
            }
        }
    } finally {
        laeuft = false
    }
}
