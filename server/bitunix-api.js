import crypto from 'crypto'
import { getKnex } from './database.js'
import { encrypt, decrypt, maskKey } from './crypto.js'
import { merkeBoersenStatus, loescheBoersenVermerk, fehlerText, nichtEingerichtet } from './boersen-status.js'
import { setzeBoersenAnker } from './trade-popups.js'
import { istGewinn } from '../shared/gewinn.js'
import { umgebungAn } from './umgebung.js'
import { bitunixUnterkonten, ungueltigeUnterkonten, leseUnterkontoStaende, historieAllerKonten, markiereUnterkonten, leseUnterkontoKonten, setzeUnterkontoKonto, setzeUnterkontoName, bitunixBetraege, staendeNachImport } from './bitunix-konten.js'
import { bisNachLauf, bestaetigtRoute } from './scan-stand.js'

// Rohantworten der Börsen enthalten Positionen, Kontostände, PnL und IDs.
// Standardmässig NICHT ins Log — Logs landen in Container-Ausgaben, Backups und
// Fehlerberichten. Zum Nachstellen: AT_DEBUG_BROKER=1 setzen.
const BROKER_DEBUG = umgebungAn('DEBUG_BROKER')

const BASE_URL = 'https://fapi.bitunix.com'
export const BITUNIX_SPOT_URL = 'https://openapi.bitunix.com'

/**
 * Bitunix API authentication.
 * Sign = SHA256(SHA256(nonce + timestamp + apiKey + queryString + body) + secretKey)
 */
function createSignature(apiKey, secretKey, timestamp, nonce, queryString, body) {
    const digest = crypto.createHash('sha256')
        .update(nonce + timestamp + apiKey + queryString + body)
        .digest('hex')
    const sign = crypto.createHash('sha256')
        .update(digest + secretKey)
        .digest('hex')
    return sign
}

function generateNonce(length = 32) {
    return crypto.randomBytes(length).toString('hex').slice(0, length)
}

/**
 * Make an authenticated request to Bitunix API.
 */
/**
 * `basis`: Spot liegt auf einem eigenen Host (`BITUNIX_SPOT_URL`, gemessen
 * 22.10.2026, in der aktuellen Doku nicht aufgeführt) — gleiche Signatur.
 */
export async function bitunixRequest(method, path, apiKey, secretKey, params = {}, body = '', basis = BASE_URL) {
    const timestamp = String(Date.now())
    const nonce = generateNonce()

    // Sort params by key (ASCII ascending) per Bitunix docs
    const sortedKeys = Object.keys(params).sort()

    // For signature: keys+values concatenated without separators (e.g. "endTime5678limit100")
    const queryParamsForSign = sortedKeys.map(k => `${k}${params[k]}`).join('')

    // For URL: standard query string format (e.g. "endTime=5678&limit=100")
    const queryStringForUrl = sortedKeys.map(k => `${k}=${params[k]}`).join('&')

    const bodyString = body ? JSON.stringify(body) : ''

    const sign = createSignature(apiKey, secretKey, timestamp, nonce, queryParamsForSign, bodyString)

    const url = queryStringForUrl
        ? `${basis}${path}?${queryStringForUrl}`
        : `${basis}${path}`

    const headers = {
        'Content-Type': 'application/json',
        'api-key': apiKey,
        'timestamp': timestamp,
        'nonce': nonce,
        'sign': sign,
        'language': 'en-US'
    }

    // Ohne harten Timeout kann ein hängender Aufruf Takt, Polling und sogar
    // den Not-Aus blockieren — 15 s sind für eine REST-Antwort mehr als genug.
    const response = await fetch(url, {
        method,
        headers,
        body: method !== 'GET' ? bodyString : undefined,
        signal: AbortSignal.timeout(15000),
    })

    if (!response.ok) {
        throw new Error(`Bitunix API error: ${response.status} ${response.statusText}`)
    }

    return response.json()
}

/**
 * Get historical positions from Bitunix.
 * Returns: symbol, entryPrice, closePrice, maxQty, side (BUY/SELL, gemessen 19.12.2026), fee, funding, realizedPNL, leverage, ctime, mtime
 */
export async function getHistoryPositions(apiKey, secretKey, options = {}) {
    const params = {}
    if (options.positionId) params.positionId = options.positionId
    if (options.symbol) params.symbol = options.symbol
    if (options.startTime) params.startTime = options.startTime
    if (options.endTime) params.endTime = options.endTime
    // Ohne `subAccountId` liefert Bitunix nur das Hauptkonto (bitunix-konten.js)
    if (options.subAccountId) params.subAccountId = options.subAccountId
    params.skip = options.skip || 0
    params.limit = options.limit || 100

    return bitunixRequest('GET', '/api/v1/futures/position/get_history_positions', apiKey, secretKey, params)
}

/**
 * Get currently open (pending) positions from Bitunix.
 * Returns: positionId, symbol, entryPrice, unrealizedPNL, maxQty, side, leverage, markPrice, etc.
 */
export async function getPendingPositions(apiKey, secretKey, options = {}) {
    const { symbol, positionId, includeSubAccounts } = options
    // Leere Filter weglassen. Ohne `includeSubAccounts` liefert Bitunix nur das
    // Hauptkonto (bitunix-konten.js).
    const params = Object.fromEntries(
        Object.entries({ symbol, positionId, includeSubAccounts: includeSubAccounts ? true : undefined })
            .filter(([, wert]) => wert)
    )

    return bitunixRequest('GET', '/api/v1/futures/position/get_pending_positions', apiKey, secretKey, params)
}

/**
 * Test API connection by fetching first page of positions.
 */
export async function testConnection(apiKey, secretKey) {
    const result = await getHistoryPositions(apiKey, secretKey, { limit: 1 })
    return result
}

/**
 * Get trade/fill history for a specific position from Bitunix.
 * Returns individual executions: tradeId, orderId, qty, price, fee, side, ctime, roleType
 */
export async function getHistoryTrades(apiKey, secretKey, options = {}) {
    const params = {}
    if (options.positionId) params.positionId = options.positionId
    if (options.symbol) params.symbol = options.symbol
    if (options.orderId) params.orderId = options.orderId
    if (options.startTime) params.startTime = options.startTime
    if (options.endTime) params.endTime = options.endTime
    params.skip = options.skip || 0
    params.limit = options.limit || 100

    return bitunixRequest('GET', '/api/v1/futures/trade/get_history_trades', apiKey, secretKey, params)
}

/**
 * Get pending TP/SL orders for a specific position from Bitunix.
 * Returns: id, positionId, symbol, tpPrice, slPrice, tpQty, slQty, tpStopType, slStopType, etc.
 */
export async function getTpSlOrders(apiKey, secretKey, options = {}) {
    const params = {}
    if (options.positionId) params.positionId = options.positionId
    if (options.symbol) params.symbol = options.symbol
    params.skip = options.skip || 0
    params.limit = options.limit || 100

    return bitunixRequest('GET', '/api/v1/futures/tpsl/get_pending_orders', apiKey, secretKey, params)
}

/**
 * Normalize a single open/pending position from Bitunix API.
 * API may return camelCase or snake_case; we always return camelCase with positionId as string.
 */
export function normalizeOpenPosition(p) {
    if (!p) return null
    const positionId = String(p.positionId ?? p.position_id ?? p.id ?? '')
    if (!positionId) return null
    return {
        positionId,
        symbol: p.symbol ?? p.symbolName ?? '',
        side: p.side ?? p.positionSide ?? '',
        entryPrice: p.entryPrice ?? p.avgOpenPrice ?? p.avg_open_price ?? 0,
        avgOpenPrice: p.avgOpenPrice ?? p.avg_open_price ?? p.entryPrice ?? 0,
        leverage: p.leverage ?? 0,
        qty: p.qty ?? p.quantity ?? p.maxQty ?? p.max_qty ?? 0,
        maxQty: p.maxQty ?? p.max_qty ?? p.qty ?? p.quantity ?? 0,
        unrealizedPNL: p.unrealizedPNL ?? p.unrealized_pnl ?? p.unrealizedPnl ?? 0,
        // Keine Querrückfälle (Gegenaudit 02.1): fehlt einer der Preise, bleibt er 0 = unbekannt
        liqPrice: p.liqPrice ?? p.liq_price ?? 0,
        markPrice: p.markPrice ?? p.mark_price ?? 0,
        ...p
    }
}

/**
 * Alle handelbaren Futures-Paare — der einzige ÖFFENTLICHE Abruf hier.
 *
 * Alles andere in dieser Datei ist beglaubigt und braucht `bitunixRequest`;
 * diese Liste liefert Bitunix ohne Schlüssel. Deshalb ein schlichtes `fetch`
 * mit Zeitgrenze statt der Signatur-Maschinerie.
 *
 * Gefiltert wird auf das, was für einen Handel über die API wirklich in Frage
 * kommt (Stand 16.08.2026: 713 Paare → 614):
 *   - `symbolStatus !== 'OPEN'`   → ein Paar in der Vorschau ist noch nichts
 *   - `isApiSupported === false`  → 58 Paare sind NUR in der Oberfläche
 *                                   handelbar; ein Journal, das über die API
 *                                   handelt, kann mit ihnen nichts anfangen
 *   - `quote !== 'USDT'`          → 25 USDC- und 15 USD-Paare; alles andere im
 *                                   Projekt rechnet in USDT
 *
 * `maxLeverage` und `minTradeVolume` kommen mit — ein Coin, den Bitunix nur mit
 * 5× führt, ist eine andere Sache als einer mit 200×, und das gehört später in
 * die Ergebniszeile der Rangliste.
 *
 * `auchOhneApi`: für den Titel-Stamm der Aktien («wo ist der Titel handelbar»)
 * zählen auch die Paare, die Bitunix nur in der Oberfläche führt — von Hand
 * handelbar sind sie. Sie tragen dann `nurOberflaeche: true`. Bis 16.11.2026
 * fehlten sie dort (CBRSUSDT stand bei Bitunix, die Titel-Seite nannte nur
 * Binance und Bitget).
 */
export const bitunixPaarZulaessig = (p, { auchOhneApi = false } = {}) => p?.symbolStatus === 'OPEN'
    && (auchOhneApi || p.isApiSupported !== false)
    && p.quote === 'USDT'

export async function holeBitunixPaare({ auchOhneApi = false } = {}) {
    const steuerung = new AbortController()
    const wecker = setTimeout(() => steuerung.abort(), 15000)
    try {
        const antwort = await fetch(`${BASE_URL}/api/v1/futures/market/trading_pairs`,
            { signal: steuerung.signal })
        if (!antwort.ok) throw new Error(`HTTP ${antwort.status}`)
        const roh = await antwort.json()
        if (Number(roh?.code) !== 0 || !Array.isArray(roh?.data)) {
            throw new Error(roh?.msg || 'Unerwartete Antwort')
        }
        const paare = roh.data
            .filter((p) => bitunixPaarZulaessig(p, { auchOhneApi }))
            .map((p) => ({
                symbol: String(p.symbol).toUpperCase(),
                basis: p.base,
                maxLeverage: Number(p.maxLeverage) || 0,
                minMenge: Number(p.minTradeVolume) || 0,
                // Handelsstart laut Börse (ms) — für den Instrument-Stamm der Aktien.
                launchTime: Number(p.launchTime) || null,
                ...(p.isApiSupported === false ? { nurOberflaeche: true } : {}),
            }))
        // Eine leere Liste ist immer ein Fehler, nie ein Ergebnis: sie würde
        // sonst als „nichts handelbar" durchgereicht und jede Rangliste leeren.
        if (!paare.length) throw new Error('Keine handelbaren Paare in der Antwort')
        return paare
    } finally {
        clearTimeout(wecker)
    }
}

/** `startTime` nicht vor dem Datum «Import ab» (leer = keine Grenze). */
export function mindestStart(startTime, apiImportStartDate) {
    if (!apiImportStartDate) return startTime
    const min = new Date(apiImportStartDate).getTime()
    return Number.isFinite(min) && min > startTime ? min : startTime
}

/**
 * Load and decrypt Bitunix config from DB.
 */
export async function getDecryptedConfig() {
    const knex = getKnex()
    const config = await knex('bitunix_config').where('id', 1).first()
    if (!config) return null
    return {
        ...config,
        apiKey: config.apiKey ? decrypt(config.apiKey) : '',
        secretKey: config.secretKey ? decrypt(config.secretKey) : ''
    }
}

/**
 * UID des Kontos, dem der Schlüssel gehört: Bitunix trägt sie als
 * `subAccountId` an jeder Position des Hauptkontos. Je Schlüssel einmal
 * gefragt und gemerkt; '' = unbekannt (kein Zugang, noch keine Position).
 */
const eigeneUidMerker = new Map()
export async function eigeneKontoUid(config) {
    if (!config?.apiKey || !config?.secretKey) return ''
    if (eigeneUidMerker.has(config.apiKey)) return eigeneUidMerker.get(config.apiKey)
    try {
        const r = await getHistoryPositions(config.apiKey, config.secretKey, { skip: 0, limit: 1 })
        const sub = r?.data?.positionList?.[0]?.subAccountId
        const uid = sub != null && sub !== '' ? String(sub) : ''
        if (uid) eigeneUidMerker.set(config.apiKey, uid)
        return uid
    } catch {
        return ''
    }
}

/**
 * Seitenquelle für `historieAllerKonten`: ein Konto, ein Fenster, eine Seite.
 */
export function bitunixSeitenquelle(config) {
    return (skip, limit, subAccountId, { startTime, endTime } = {}) => getHistoryPositions(
        config.apiKey, config.secretKey, { startTime, endTime, skip, limit, subAccountId },
    )
}

/** Die in den Einstellungen eingetragenen Unterkonto-UIDs. */
export function unterkontenAus(config) {
    return bitunixUnterkonten(config?.subAccountIds)
}

/**
 * Setup Bitunix API routes on Express app.
 */
export function setupBitunixRoutes(app) {

    // Get Bitunix API config
    app.get('/api/bitunix/config', async (req, res) => {
        try {
            const knex = getKnex()
            const config = await knex('bitunix_config').where('id', 1).first()
            if (config) {
                // Nur maskiert ausliefern — niemals Klartext-apiKey/secretKey
                res.json({ apiKey: maskKey(config.apiKey), hasSecret: !!config.secretKey, apiImportStartDate: config.apiImportStartDate || '', subAccountIds: config.subAccountIds || '' })
            } else {
                res.json({ apiKey: '', hasSecret: false, apiImportStartDate: '', subAccountIds: '' })
            }
        } catch (error) {
            res.status(500).json({ error: 'Interner Serverfehler' })
        }
    })

    // Save Bitunix API config
    app.post('/api/bitunix/config', async (req, res) => {
        try {
            const knex = getKnex()
            const { apiKey, secretKey, apiImportStartDate } = req.body
            let { subAccountIds } = req.body
            if (subAccountIds !== undefined) {
                const falsch = ungueltigeUnterkonten(subAccountIds)
                if (falsch.length) {
                    return res.status(400).json({ error: `Unterkonto-UID ungültig: ${falsch.join(', ')} (nur Ziffern)` })
                }
                // Die UID des Kontos, dem der Schlüssel gehört, ist kein Unterkonto:
                // seine offenen Positionen trügen sonst die Unterkonto-Kennung und
                // fehlten im Stand des Hauptkontos (Audit 19.12.2026, M1).
                const liste = bitunixUnterkonten(subAccountIds)
                if (liste.length) {
                    const alt = await getDecryptedConfig()
                    const eigene = await eigeneKontoUid({
                        apiKey: apiKey && !apiKey.includes('•') ? apiKey : alt?.apiKey,
                        secretKey: secretKey && !secretKey.includes('•') ? secretKey : alt?.secretKey,
                    })
                    if (eigene && liste.includes(eigene)) {
                        return res.status(400).json({ error: `${eigene} ist die UID dieses Kontos selbst, kein Unterkonto. Bitte aus dem Feld entfernen.` })
                    }
                }
                subAccountIds = liste.join(',')
            }

            const existing = await knex('bitunix_config').where('id', 1).first()
            if (existing) {
                const updates = {}
                // Maskierte Werte (•) NICHT speichern — sonst wird die Maske als Key verschlüsselt
                if (apiKey !== undefined && !apiKey.includes('•')) updates.apiKey = encrypt(apiKey)
                if (secretKey !== undefined && !secretKey.includes('•')) updates.secretKey = encrypt(secretKey)
                if (apiImportStartDate !== undefined) updates.apiImportStartDate = apiImportStartDate
                if (subAccountIds !== undefined) updates.subAccountIds = subAccountIds
                if (Object.keys(updates).length > 0) {
                    await knex('bitunix_config').where('id', 1).update(updates)
                }
            } else {
                await knex('bitunix_config').insert({
                    id: 1,
                    apiKey: apiKey ? encrypt(apiKey) : '',
                    secretKey: secretKey ? encrypt(secretKey) : '',
                    apiImportStartDate: apiImportStartDate || '',
                    subAccountIds: subAccountIds || ''
                })
            }

            // Neue Zugangsdaten → alter Zugangs-Vermerk ist hinfällig. Ob die
            // neuen taugen, weiss erst der nächste Abruf.
            loescheBoersenVermerk('bitunix').catch(() => { })
            // Neuer Schlüssel: was dieses Konto schon hat, meldet das Bewertungs-Popup nicht.
            if (apiKey && !apiKey.includes('•')) await setzeBoersenAnker('bitunix')
            res.json({ ok: true })
        } catch (error) {
            res.status(500).json({ error: 'Interner Serverfehler' })
        }
    })

    // ============================================================
    // Backfill: Fix double-counted trading fees on existing Bitunix trades
    //
    // Hintergrund: Vor v2.9.7 hat createTradeFromClosedPosition (Live-Scan)
    // realizedPNL faelschlich als gross interpretiert und tradingFee nochmal
    // abgezogen. Dieser Endpoint laedt die echte Bitunix-History und korrigiert
    // jeden DB-Trade per positionId, sodass:
    //   net        = realizedPNL                     (Wallet-Delta, Funding schon drin)
    //   gross      = realizedPNL + |fee| − funding
    //   commission = |fee|                           (Funding separat in fundingFee)
    // Dieselbe Regel wie im Import (`bitunixBetraege`). Bis 4.4.8 stand hier
    // net = realizedPNL − funding: ein Lauf hätte jeden Trade mit Funding
    // verfälscht (Audit 19.12.2026, H3, an 12 Positionen gegen die Fills belegt).
    // Tagesaggregate (pAndL) werden aus den korrigierten Einzeltrades neu berechnet.
    // `?trocken=1` rechnet nur und schreibt nichts.
    // ============================================================
    app.post('/api/bitunix/fix-double-fees', async (req, res) => {
        try {
            const config = await getDecryptedConfig()
            if (!config?.apiKey || !config?.secretKey) {
                return res.status(400).json({ error: 'API-Schluessel nicht konfiguriert.' })
            }
            const knex = getKnex()
            const trocken = req.query.trocken === '1' || req.body?.trocken === true

            // 1) Komplette Bitunix-History laden (paginiert)
            const bitMap = new Map()
            let historie
            try {
                // Haupt- und Unterkonten; Kappe 6000 Positionen je Konto
                historie = await historieAllerKonten({
                    unterkonten: unterkontenAus(config), holeSeite: bitunixSeitenquelle(config), maxSkip: 6000,
                })
            } catch (e) {
                return res.status(502).json({ error: 'Bitunix API: ' + (e.message || 'unknown') })
            }
            for (const p of historie.positionen) bitMap.set(String(p.positionId), p)
            console.log(` -> Fee-Fix v2.9.7: ${bitMap.size} Bitunix history positions geladen`)

            // 2) DB-Trades durchgehen, matchen, korrigieren
            const dayRows = await knex('trades').where('broker', 'bitunix')
            let daysFixed = 0
            let tradesFixed = 0
            let totalNetDelta = 0
            let unmatched = 0

            for (const row of dayRows) {
                let tradesArr = []
                let pAndLObj = {}
                try { tradesArr = typeof row.trades === 'string' ? JSON.parse(row.trades || '[]') : (row.trades || []) } catch (e) { continue }
                try { pAndLObj = typeof row.pAndL === 'string' ? JSON.parse(row.pAndL || '{}') : (row.pAndL || {}) } catch (e) { pAndLObj = {} }

                let dayChanged = false
                for (const t of tradesArr) {
                    const idStr = String(t.id || '')
                    const parts = idStr.split('_')
                    const posId = parts[parts.length - 1]
                    const b = bitMap.get(posId)
                    if (!b) { unmatched++; continue }

                    const { netto: newNet, brutto: newGross, tradingFee, fundingFee } = bitunixBetraege(b)
                    const fee = tradingFee
                    const oldNet = parseFloat(t.netProceeds || 0)
                    const delta = newNet - oldNet
                    // Auch ein richtiges Netto mit falscher Aufteilung zählt
                    // (Funding in der Gebühr, fehlendes Funding-Feld).
                    const gleich = (x, y) => Math.abs((parseFloat(x) || 0) - y) < 0.0001
                    if (gleich(t.netProceeds, newNet) && gleich(t.grossProceeds, newGross)
                        && gleich(t.commission, fee) && gleich(t.fundingFee, fundingFee)) continue

                    const isGrossWin = istGewinn(newGross)
                    const isNetWin = istGewinn(newNet)
                    t.grossProceeds = newGross
                    t.netProceeds = newNet
                    t.commission = fee
                    t.tradingFee = tradingFee
                    t.fundingFee = fundingFee
                    t.grossSharePL = newGross
                    t.netSharePL = newNet
                    t.grossWins = isGrossWin ? newGross : 0
                    t.grossLoss = isGrossWin ? 0 : newGross
                    t.netWins = isNetWin ? newNet : 0
                    t.netLoss = isNetWin ? 0 : newNet
                    t.grossWinsCount = isGrossWin ? 1 : 0
                    t.grossLossCount = isGrossWin ? 0 : 1
                    t.netWinsCount = isNetWin ? 1 : 0
                    t.netLossCount = isNetWin ? 0 : 1
                    t.grossSharePLWins = isGrossWin ? newGross : 0
                    t.grossSharePLLoss = isGrossWin ? 0 : newGross
                    t.netSharePLWins = isNetWin ? newNet : 0
                    t.netSharePLLoss = isNetWin ? 0 : newNet
                    t.highGrossSharePLWin = isGrossWin ? newGross : 0
                    t.highGrossSharePLLoss = isGrossWin ? 0 : newGross
                    t.highNetSharePLWin = isNetWin ? newNet : 0
                    t.highNetSharePLLoss = isNetWin ? 0 : newNet

                    totalNetDelta += delta
                    tradesFixed++
                    dayChanged = true
                }

                if (dayChanged && trocken) daysFixed++
                if (dayChanged && !trocken) {
                    // pAndL Tagesaggregate aus korrigierten Trades neu berechnen
                    let gp = 0, np = 0, gw = 0, gl = 0, nw = 0, nl = 0
                    let gwc = 0, glc = 0, nwc = 0, nlc = 0, fees = 0, tFee = 0, fFee = 0
                    for (const t of tradesArr) {
                        gp += t.grossProceeds || 0
                        np += t.netProceeds || 0
                        fees += t.commission || 0
                        tFee += t.tradingFee || 0
                        fFee += t.fundingFee || 0
                        if ((t.grossProceeds || 0) > 0) { gw += t.grossProceeds; gwc++ }
                        else if ((t.grossProceeds || 0) < 0) { gl += t.grossProceeds; glc++ }
                        if ((t.netProceeds || 0) > 0) { nw += t.netProceeds; nwc++ }
                        else if ((t.netProceeds || 0) < 0) { nl += t.netProceeds; nlc++ }
                    }
                    pAndLObj.grossProceeds = gp
                    pAndLObj.netProceeds = np
                    pAndLObj.fees = fees
                    pAndLObj.commission = fees
                    pAndLObj.tradingFees = tFee
                    pAndLObj.fundingFees = fFee
                    pAndLObj.grossWins = gw
                    pAndLObj.grossLoss = gl
                    pAndLObj.netWins = nw
                    pAndLObj.netLoss = nl
                    pAndLObj.grossWinsCount = gwc
                    pAndLObj.grossLossCount = glc
                    pAndLObj.netWinsCount = nwc
                    pAndLObj.netLossCount = nlc
                    if (pAndLObj.grossSharePL !== undefined) pAndLObj.grossSharePL = gp
                    if (pAndLObj.netSharePL !== undefined) pAndLObj.netSharePL = np

                    await knex('trades').where('id', row.id).update({
                        trades: JSON.stringify(tradesArr),
                        pAndL: JSON.stringify(pAndLObj)
                    })
                    daysFixed++
                }
            }

            // 3) Settings-Flag setzen
            if (!trocken) await knex('settings').where('id', 1).update({ feeFixV297Migrated: 1 }).catch(() => {})

            res.json({
                ok: true,
                trocken,
                bitunixHistoryCount: bitMap.size,
                daysFixed,
                tradesFixed,
                totalNetDelta: Math.round(totalNetDelta * 10000) / 10000,
                unmatched
            })
        } catch (error) {
            console.error(' -> Fee-Fix v2.9.7 error:', error)
            res.status(500).json({ error: 'Interner Serverfehler' })
        }
    })

    // Test Bitunix API connection
    app.post('/api/bitunix/test', async (req, res) => {
        try {
            const config = await getDecryptedConfig()

            if (!config || !config.apiKey || !config.secretKey) {
                return res.status(400).json({ error: 'API key and secret not configured' })
            }

            const result = await testConnection(config.apiKey, config.secretKey)
            res.json({ ok: true, result })
        } catch (error) {
            res.status(500).json({ error: 'Interner Serverfehler' })
        }
    })

    // Fetch history positions (proxy)
    app.get('/api/bitunix/positions', async (req, res) => {
        try {
            const config = await getDecryptedConfig()

            if (!config || !config.apiKey || !config.secretKey) {
                return res.status(400).json({ error: 'API key and secret not configured' })
            }

            const options = {}
            if (req.query.startTime) options.startTime = req.query.startTime
            if (req.query.endTime) options.endTime = req.query.endTime
            if (req.query.symbol) options.symbol = req.query.symbol
            if (req.query.skip) options.skip = parseInt(req.query.skip)
            if (req.query.limit) options.limit = parseInt(req.query.limit)

            const result = await getHistoryPositions(config.apiKey, config.secretKey, options)
            res.json(result)
        } catch (error) {
            res.status(500).json({ error: 'Interner Serverfehler' })
        }
    })

    // Import mit Datumsbereich: Haupt- UND Unterkonten, alle Seiten. Bis 4.4.8
    // ging dieser Weg nur über den Proxy oben, also ohne Unterkonten: deren
    // Trades älter als 30 Tage kamen über keinen Weg ins Journal (Audit Z3).
    // Antwort in der Form der Börse, damit der Aufrufer sie gleich liest.
    app.get('/api/bitunix/positions-alle', async (req, res) => {
        try {
            const config = await getDecryptedConfig()
            if (!config || !config.apiKey || !config.secretKey) {
                return res.status(400).json({ error: 'API key and secret not configured' })
            }
            const startTime = Number(req.query.startTime)
            const endTime = Number(req.query.endTime)
            if (!Number.isSafeInteger(startTime) || !Number.isSafeInteger(endTime) || startTime <= 0 || endTime < startTime) {
                return res.status(400).json({ error: 'Zeitraum ungültig' })
            }
            const historie = await historieAllerKonten({
                unterkonten: unterkontenAus(config), holeSeite: bitunixSeitenquelle(config),
                startJeKonto: () => startTime, endTime, maxSkip: 6000,
            })
            for (const f of historie.fehler) console.warn(` -> Import Unterkonto ${f.uid}: ${f.meldung}`)
            res.json({
                code: 0, data: { positionList: historie.positionen },
                ...(historie.fehler.length ? { unterkontoFehler: historie.fehler } : {}),
            })
        } catch (error) {
            res.status(502).json({ error: 'Bitunix API: ' + (error.message || 'unbekannt') })
        }
    })

    // Get last API import timestamp
    app.get('/api/bitunix/last-import', async (req, res) => {
        try {
            const knex = getKnex()
            const config = await knex('bitunix_config').select('lastApiImport').where('id', 1).first()
            res.json({ lastApiImport: config?.lastApiImport || 0 })
        } catch (error) {
            res.status(500).json({ error: 'Interner Serverfehler' })
        }
    })

    // Set last API import timestamp
    app.post('/api/bitunix/last-import', async (req, res) => {
        try {
            const knex = getKnex()
            const { timestamp } = req.body
            await knex('bitunix_config').where('id', 1).update({ lastApiImport: timestamp })
            res.json({ ok: true })
        } catch (error) {
            res.status(500).json({ error: 'Interner Serverfehler' })
        }
    })

    // Fetch recently closed positions (for Pendente Trades history scan)
    app.get('/api/bitunix/recent-closed', async (req, res) => {
        try {
            const knex = getKnex()
            const config = await getDecryptedConfig()

            if (!config || !config.apiKey || !config.secretKey) {
                return res.json({ ok: true, positions: [], count: 0 })
            }

            // Read lastHistoryScan timestamp (PostgreSQL returns bigint as string)
            const row = await knex('bitunix_config').select('lastHistoryScan').where('id', 1).first()
            let startTime = parseInt(row?.lastHistoryScan) || 0

            // Default: look back 24 hours on first run
            if (!startTime || startTime < 1000000000000) {
                startTime = Date.now() - (24 * 60 * 60 * 1000)
            }
            const endTime = Date.now()

            console.log(` -> History-Scan: startTime=${startTime} (${new Date(startTime).toISOString()}), endTime=${endTime}`)

            // Alle Seiten von Haupt- und Unterkonten
            const historie = await historieAllerKonten({
                unterkonten: unterkontenAus(config), holeSeite: bitunixSeitenquelle(config),
                startJeKonto: () => startTime, endTime,
            })
            for (const f of historie.fehler) console.warn(` -> History-Scan Unterkonto ${f.uid}: ${f.meldung}`)
            const allPositions = historie.positionen

            // Der Stand wird NICHT hier fortgeschrieben, sondern erst, wenn der
            // Browser gespeichert hat (`…/bestaetigt`, siehe scan-stand.js).
            // Scheiterte ein Unterkonto, bleibt er stehen.
            const bis = bisNachLauf({ startTime, endTime, vollstaendig: historie.fehler.length === 0 })

            console.log(` -> History-Scan: ${allPositions.length} geschlossene Positionen seit ${new Date(startTime).toISOString()}`)
            res.json({ ok: true, positions: allPositions, count: allPositions.length, bis })
        } catch (error) {
            console.error(' -> Recent closed positions error:', error.message)
            res.json({ ok: false, error: 'Interner Serverfehler', positions: [], count: 0 })
        }
    })

    bestaetigtRoute(app, '/api/bitunix/recent-closed/bestaetigt', { getKnex, tabelle: 'bitunix_config', spalte: 'lastHistoryScan' })

    // Schnell-Import gespeichert: Importstand des Hauptkontos und der
    // Unterkonten fortschreiben. Ein gescheitertes Unterkonto behält seinen
    // Stand, damit der nächste Import es wieder versucht; ausgetragene fallen weg.
    bestaetigtRoute(app, '/api/bitunix/quick-import/bestaetigt', {
        getKnex, tabelle: 'bitunix_config', spalte: 'lastApiImport',
        danach: async (knex, bis, body) => {
            const config = await knex('bitunix_config').select('subAccountIds', 'subAccountImports').where('id', 1).first()
            const neu = staendeNachImport(unterkontenAus(config), leseUnterkontoStaende(config?.subAccountImports), body.unterkontoFehler, bis)
            await knex('bitunix_config').where('id', 1).update({ subAccountImports: JSON.stringify(neu) })
        },
    })

    // Quick API import: fetch, process, and save trades in one call
    app.post('/api/bitunix/quick-import', async (req, res) => {
        try {
            const knex = getKnex()
            const config = await getDecryptedConfig()

            if (!config || !config.apiKey || !config.secretKey) {
                return res.status(400).json({ error: 'API-Schlüssel nicht konfiguriert. Bitte zuerst in den Einstellungen hinterlegen.' })
            }

            // Determine start time
            let startTime = config.lastApiImport || 0
            if (!startTime) {
                // Default: 30 days ago
                startTime = Date.now() - (30 * 24 * 60 * 60 * 1000)
            }

            // Enforce minimum start date if configured
            startTime = mindestStart(startTime, config.apiImportStartDate)
            const endTime = Date.now()

            // Unterkonten haben eigene Importstände: ein neu eingetragenes
            // Unterkonto beginnt beim Standardfenster (30 Tage bzw.
            // «Import ab»), nicht beim letzten Import des Hauptkontos.
            const unterkonten = unterkontenAus(config)
            const staende = leseUnterkontoStaende(config.subAccountImports)
            const standardStart = mindestStart(Date.now() - (30 * 24 * 60 * 60 * 1000), config.apiImportStartDate)
            const startJeKonto = (uid) => uid
                ? mindestStart(staende[uid] || standardStart, config.apiImportStartDate)
                : startTime

            const historie = await historieAllerKonten({
                unterkonten, holeSeite: bitunixSeitenquelle(config), startJeKonto, endTime,
            })
            const allPositions = historie.positionen

            // Die Importstände schreibt `…/quick-import/bestaetigt` fort, wenn
            // der Browser gespeichert hat (scan-stand.js).
            for (const f of historie.fehler) console.warn(` -> Quick-Import Unterkonto ${f.uid}: ${f.meldung}`)

            res.json({
                ok: true,
                positions: allPositions,
                startTime,
                endTime,
                count: allPositions.length,
                ...(historie.fehler.length ? { unterkontoFehler: historie.fehler } : {}),
            })
        } catch (error) {
            res.status(500).json({ error: 'Interner Serverfehler' })
        }
    })

    // Fetch open/pending positions (proxy)
    app.get('/api/bitunix/open-positions', async (req, res) => {
        try {
            const config = await getDecryptedConfig()

            if (!config || !config.apiKey || !config.secretKey) {
                return res.json(nichtEingerichtet('bitunix'))
            }

            // Die eigene Konto-UID im Feld ist kein Unterkonto: sonst trügen die
            // Positionen des Hauptkontos die Kennung und fehlten in seinem Stand.
            const eigene = await eigeneKontoUid(config)
            const unterkonten = unterkontenAus(config).filter(uid => uid !== eigene)
            const result = await getPendingPositions(config.apiKey, config.secretKey, { includeSubAccounts: unterkonten.length > 0 })

            // Rohantwort nur auf Wunsch: das Live-Trading-Fenster fragt die
            // Positionen im Sekundentakt ab, und diese Zeile ersäufte damit
            // jedes andere Protokoll. Mit AT_DEBUG_BITUNIX=1 kommt sie zurück.
            if (umgebungAn('DEBUG_BITUNIX')) {
                if (BROKER_DEBUG) console.log(' -> Bitunix pending positions raw response:', JSON.stringify(result).substring(0, 500))
            }

            if (result.code !== 0) {
                throw new Error(result.msg || 'Bitunix API Fehler')
            }

            // Pending positions API: data is directly an array (unlike history where it's data.positionList)
            const raw = Array.isArray(result.data) ? result.data : (result.data?.positionList || [])
            const positions = markiereUnterkonten(raw, unterkonten).map(normalizeOpenPosition).filter(Boolean)

            console.log(` -> Bitunix open positions fetched: ${positions.length}`)
            // Gelungener Abruf löscht einen etwaigen Zugangs-Vermerk (schreibt
            // nur, wenn einer stand — siehe boersen-status.js).
            merkeBoersenStatus('bitunix').catch(() => { })
            res.json({ ok: true, positions })
        } catch (error) {
            console.error(' -> Bitunix open positions error:', error.message)
            merkeBoersenStatus('bitunix', error.message).catch(() => { })
            // Wortlaut der Börse statt „Interner Serverfehler": Nur daran ist zu
            // erkennen, ob ein neuer Schlüssel fällig ist oder die Börse hustet.
            res.status(502).json({ error: fehlerText(error) })
        }
    })

    // Get specific historical position by positionId (for close detection)
    app.get('/api/bitunix/position-history/:positionId', async (req, res) => {
        try {
            const config = await getDecryptedConfig()

            if (!config || !config.apiKey || !config.secretKey) {
                return res.status(400).json({ error: 'API-Schlüssel nicht konfiguriert.' })
            }

            const result = await getHistoryPositions(config.apiKey, config.secretKey, {
                positionId: req.params.positionId, limit: 1
            })

            if (result.code !== 0) {
                throw new Error(result.msg || 'Bitunix API Fehler')
            }

            let pos = (result.data?.positionList || [])[0] || null
            // Nicht im Hauptkonto: die Position kann einem Unterkonto gehören
            // (`get_pending_positions` liefert deren offene Positionen mit).
            if (!pos) {
                for (const uid of unterkontenAus(config)) {
                    const r = await getHistoryPositions(config.apiKey, config.secretKey, {
                        positionId: req.params.positionId, limit: 1, subAccountId: uid,
                    })
                    if (r.code !== 0) { console.warn(` -> Position-History Unterkonto ${uid}: ${r.msg}`); continue }
                    const p = (r.data?.positionList || [])[0]
                    if (p) { pos = { ...p, unterkonto: uid }; break }
                }
            }
            if (pos) {
                console.log(` -> History position ${pos.symbol}: side=${pos.side}, entryPrice=${pos.entryPrice}, closePrice=${pos.closePrice}, realizedPNL=${pos.realizedPNL}`)
            }
            res.json({ ok: true, position: pos })
        } catch (error) {
            res.status(500).json({ error: 'Interner Serverfehler' })
        }
    })

    // Get individual trade fills for a position (for compound tracking)
    app.get('/api/bitunix/position-trades/:positionId', async (req, res) => {
        try {
            const config = await getDecryptedConfig()

            if (!config || !config.apiKey || !config.secretKey) {
                return res.status(400).json({ error: 'API-Schlüssel nicht konfiguriert.' })
            }

            const result = await getHistoryTrades(config.apiKey, config.secretKey, {
                positionId: req.params.positionId, limit: 100
            })

            if (result.code !== 0) {
                throw new Error(result.msg || 'Bitunix API Fehler')
            }

            const trades = result.data?.tradeList || []
            console.log(` -> Position trades for ${req.params.positionId}: ${trades.length} fills`)
            res.json({ ok: true, trades })
        } catch (error) {
            res.status(500).json({ error: 'Interner Serverfehler' })
        }
    })

    // Fetch TP/SL orders for a specific position
    app.get('/api/bitunix/position-tpsl/:positionId', async (req, res) => {
        try {
            const config = await getDecryptedConfig()

            if (!config || !config.apiKey || !config.secretKey) {
                return res.status(400).json({ error: 'API-Schlüssel nicht konfiguriert.' })
            }

            const result = await getTpSlOrders(config.apiKey, config.secretKey, {
                positionId: req.params.positionId, limit: 100
            })

            if (result.code !== 0) {
                throw new Error(result.msg || 'Bitunix API Fehler')
            }

            // Response structure may vary — try common patterns
            const allOrders = result.data?.orderList || result.data || []
            const ordersArr = Array.isArray(allOrders) ? allOrders : []
            // Bitunix API may return ALL pending orders — filter by positionId
            const posId = String(req.params.positionId)
            const orders = ordersArr.filter(o =>
                String(o.positionId || o.position_id || '') === posId
            )
            console.log(` -> TP/SL orders for ${posId}: ${orders.length} matched (${ordersArr.length} total)`)
            res.json({ ok: true, orders })
        } catch (error) {
            console.error(' -> TP/SL orders error:', error.message)
            res.status(500).json({ error: 'Interner Serverfehler' })
        }
    })

    // Unterkonten mit Name und Ausgangsstand für den errechneten Kontostand.
    // Die UID des Kontos, dem der Schlüssel gehört, ist kein Unterkonto: sie
    // fällt hier heraus, auch wenn sie im Feld steht.
    const zeileVon = (uid, konten) => ({ uid, name: konten[uid]?.name || '', betrag: konten[uid]?.betrag ?? null, seit: konten[uid]?.seit ?? null })
    app.get('/api/bitunix/unterkonten', async (req, res) => {
        try {
            const config = await getDecryptedConfig()
            const konten = leseUnterkontoKonten(config?.subAccountKonten)
            const eigene = await eigeneKontoUid(config)
            res.json({ ok: true, unterkonten: unterkontenAus(config).filter(uid => uid !== eigene).map(uid => zeileVon(uid, konten)) })
        } catch (error) {
            res.status(500).json({ error: fehlerText(error) })
        }
    })

    // `betrag`: Ausgangsstand setzen (gilt ab jetzt, ältere Ergebnisse zählen
    // nicht mehr mit; null entfernt ihn). `name`: Anzeigename.
    app.put('/api/bitunix/unterkonten/:uid', async (req, res) => {
        try {
            const knex = getKnex()
            const config = await knex('bitunix_config').where('id', 1).first()
            const uid = String(req.params.uid)
            if (!unterkontenAus(config).includes(uid)) return res.status(404).json({ error: 'Unterkonto nicht eingetragen' })
            let konten = leseUnterkontoKonten(config.subAccountKonten)
            if (req.body && 'name' in req.body) konten = setzeUnterkontoName(konten, uid, req.body.name)
            if (req.body && 'betrag' in req.body) {
                const r = setzeUnterkontoKonto(konten, uid, req.body.betrag, Date.now() / 1000)
                if (r.fehler) return res.status(400).json({ error: 'Betrag ungültig' })
                konten = r.konten
            }
            await knex('bitunix_config').where('id', 1).update({ subAccountKonten: JSON.stringify(konten) })
            res.json({ ok: true, ...zeileVon(uid, konten) })
        } catch (error) {
            res.status(500).json({ error: fehlerText(error) })
        }
    })

    // Get account balance from Bitunix API
    app.get('/api/bitunix/balance', async (req, res) => {
        try {
            const config = await getDecryptedConfig()
            if (!config || !config.apiKey || !config.secretKey) {
                return res.json(nichtEingerichtet('bitunix'))
            }

            const result = await bitunixRequest('GET', '/api/v1/futures/account', config.apiKey, config.secretKey, { marginCoin: 'USDT' })
            if (BROKER_DEBUG) console.log(' -> Bitunix account raw:', JSON.stringify(result).substring(0, 500))

            if (result.code !== 0) {
                return res.status(400).json({ error: result.msg || 'Bitunix API Fehler' })
            }

            const accountData = result.data
            if (!accountData) {
                return res.json({ ok: true, balance: 0 })
            }
            // Handle both array and single object response
            const account = Array.isArray(accountData) ? accountData[0] : accountData
            if (!account) {
                return res.json({ ok: true, balance: 0 })
            }

            const available = parseFloat(account.available || 0)
            const margin = parseFloat(account.margin || 0)
            const crossUnrealizedPNL = parseFloat(account.crossUnrealizedPNL || 0)
            const isolationUnrealizedPNL = parseFloat(account.isolationUnrealizedPNL || 0)
            // Bitunix vergibt Futures-Boni (Promo/Referral), die in `available`
            // mitgezaehlt werden, aber KEINE Trading-PnL sind. Wuerde der Bonus
            // mit in die Start-Einzahlungs-Kalibrierung wandern, waere das
            // Dashboard um den Bonusbetrag dauerhaft zu niedrig vs. Wallet.
            // → Bonus separat ausweisen, balance-Feld zaehlt nur echtes Equity.
            const bonus = parseFloat(account.bonus || 0)
            // `frozen` ist die Margin offener ORDERS: sie liegt weiter im Wallet.
            // Ohne sie zeigte das Journal bei einer wartenden Order zu wenig
            // (gemessen 19.12.2026: 477.38 statt 487.70 bei 10 USDT in Orders).
            const frozen = parseFloat(account.frozen || 0)
            const balance = available + margin + frozen + crossUnrealizedPNL + isolationUnrealizedPNL - bonus

            res.json({ ok: true, balance, available, margin, frozen, crossUnrealizedPNL, isolationUnrealizedPNL, bonus })
        } catch (error) {
            console.error(' -> Bitunix balance error:', error.message)
            res.status(500).json({ error: 'Interner Serverfehler' })
        }
    })

    // Aggregierte Kontoübersicht für die Konten-Seite. Bitunix bietet nur die
    // Futures-API (fapi) — kein Spot, keine Ein-/Auszahlungs-History.
    app.get('/api/bitunix/account-overview', async (req, res) => {
        try {
            const config = await getDecryptedConfig()
            if (!config || !config.apiKey || !config.secretKey) {
                return res.json(nichtEingerichtet('bitunix'))
            }
            const wallets = []
            try {
                const result = await bitunixRequest('GET', '/api/v1/futures/account', config.apiKey, config.secretKey, { marginCoin: 'USDT' })
                const account = Array.isArray(result.data) ? result.data[0] : result.data
                if (account) {
                    const available = parseFloat(account.available || 0)
                    const margin = parseFloat(account.margin || 0)
                    const unrealizedPL = parseFloat(account.crossUnrealizedPNL || 0) + parseFloat(account.isolationUnrealizedPNL || 0)
                    const bonus = parseFloat(account.bonus || 0)
                    const frozen = parseFloat(account.frozen || 0)
                    const usd = available + margin + frozen + unrealizedPL - bonus
                    wallets.push({ key: 'futures', label: 'Futures (USDT-M)', usd, fields: { available, margin, frozen, unrealizedPL, bonus } })
                }
            } catch (e) { console.warn(' -> Bitunix overview futures:', e.message) }

            const totalUsd = wallets.reduce((s, w) => s + (w.usd || 0), 0)
            res.json({
                ok: true, broker: 'bitunix', currency: 'USDT', totalUsd, wallets,
                moneyFlow: { supported: false, reason: 'Bitunix Futures-API liefert keine Spot-/Ein-/Auszahlungsdaten.', deposits: [], withdrawals: [] }
            })
        } catch (error) {
            console.error(' -> Bitunix account-overview error:', error.message)
            res.status(500).json({ error: 'Interner Serverfehler' })
        }
    })

    console.log(' -> Bitunix API routes initialized')
}
