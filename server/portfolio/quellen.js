/**
 * Spot-Portfolio: Abruf je Quelle (Netz). Jede Funktion liefert dieselbe Form:
 *
 *   { bestand: [{ ort, asset, menge, kontrakt?, name? }],
 *     bewegungen: [Bewegung],            // normal.js
 *     vollstaendig: boolean,             // deckt die Historie den Bestand?
 *     hinweis?: string }
 *
 * `vollstaendig` steuert den Abgleich: Bitget liefert ab Kontoeröffnung,
 * dort ist jede Abweichung ein Befund. Bitunix und Pionex finden Historie nur
 * je Handelspaar und kennen keine Ein-/Auszahlungen — dort ist eine
 * Abweichung erwartet und wird als „unvollständig" erklärt statt als Fehler.
 *
 * Gemessen gegen die echten Schlüssel am 22.10.2026 (siehe
 * docs/PLAN-SPOT-PORTFOLIO.md, Abschnitt 2.5). Bitpanda ist NICHT gemessen.
 */

import { getKnex } from '../database.js'
import { decrypt } from '../crypto.js'
import { getDecryptedBitgetConfig, bitgetRequest } from '../bitget-api.js'
import { getDecryptedConfig as bitunixConfig, bitunixRequest, BITUNIX_SPOT_URL } from '../bitunix-api.js'
import { getDecryptedPionexConfig, getBotOrders } from '../pionex-api.js'
import { pionexRequest } from '../pionex-transport.js'
import { ausBitgetSteuer, ausBitunixOrders, ausPionexFills, ausBitpandaOperationen, ausBitpandaPortfolio, ausEvm, ausBtc, saldiere } from './normal.js'
import { ladeBitpandaStamm, kennungenAusListe, gemerkteKlassen, trageKlassenNach, bestimmeKlasse, namenAusListe } from './aktien-art.js'
import { bitpandaListeGemerkt } from '../aktien/bitpanda-liste.js'
import { leseXpub, leseAdresse, erkenneAbleitung } from './btc.js'

import { EVM_NETZE } from '../../shared/portfolio-adresse.js'
import { fxHeute } from './kurse.js'

const warte = (ms) => new Promise((r) => setTimeout(r, ms))
const TAG = 86400e3

/** Häufige Paare, die zusätzlich gefragt werden — eine leere Antwort kostet nichts. */
const STANDARD_COINS = ['BTC', 'ETH', 'SOL', 'XRP', 'BNB', 'DOGE', 'ADA', 'SUI', 'LINK', 'AVAX']

export class NichtEingerichtet extends Error {}

async function schluessel(name) {
    const z = await getKnex()('portfolio_schluessel').where('name', name).first().catch(() => null)
    return z?.wert ? decrypt(z.wert) : ''
}

/** Zusätzliche Coins aus den Einstellungen („SOL, GRASS"). */
async function eigenePaare() {
    const s = await getKnex()('settings').select('portfolioPaare').where('id', 1).first().catch(() => null)
    return String(s?.portfolioPaare || '').split(/[\s,;]+/).map((x) => x.trim().toUpperCase().replace(/[-_/]?USDT$/, '')).filter(Boolean)
}

/** Coins, die im Journal dieser Börse gehandelt wurden (Futures-Symbole → Basis). */
async function journalCoins(broker) {
    const k = getKnex()
    const aus = new Set()
    try {
        const zeilen = await k('trades').where('broker', broker).select('trades')
        for (const z of zeilen) {
            let t = z.trades
            if (typeof t === 'string') { try { t = JSON.parse(t) } catch { t = [] } }
            for (const x of Array.isArray(t) ? t : []) {
                const s = String(x.symbol || '').toUpperCase().replace(/_PERP$/, '').replace(/[-_]?USDT$/, '').replace(/^1000/, '')
                if (s && /^[A-Z0-9]{2,12}$/.test(s)) aus.add(s)
            }
        }
    } catch { /* Journal leer */ }
    return aus
}

// ── Bitget ───────────────────────────────────────────────────────────────

async function bitgetHole(cfg, pfad, params = {}) {
    for (let v = 0; v < 4; v++) {
        try {
            return await bitgetRequest('GET', pfad, cfg.apiKey, cfg.secretKey, cfg.passphrase, params)
        } catch (e) {
            if (/429|Too Many/i.test(e.message)) { await warte(1500 * (v + 1)); continue }
            throw e
        }
    }
    throw new Error('Bitget: zu viele Anfragen')
}

/**
 * Bestand aus `spot/account/assets`, Historie aus `tax/spot-record` — dem
 * einzigen Spot-Weg, der weiter als 90 Tage zurückreicht (30-Tage-Fenster,
 * blättern mit `idLessThan`, ~1,5 Anfragen/s lösen 429 aus).
 * @param {number|null} seit  Zeit der jüngsten gespeicherten Bewegung
 */
export async function holeBitget(seit) {
    const cfg = await getDecryptedBitgetConfig()
    if (!cfg?.apiKey || !cfg?.secretKey) throw new NichtEingerichtet('Bitget-Schlüssel fehlt')
    const assets = await bitgetHole(cfg, '/api/v2/spot/account/assets')
    const bestand = (assets.data || [])
        .map((a) => ({ ort: 'spot', asset: a.coin, menge: Number(a.available || 0) + Number(a.frozen || 0) + Number(a.locked || 0) }))
        .filter((a) => a.menge > 0)

    let start
    if (seit) start = seit - 2 * TAG
    else {
        const info = await bitgetHole(cfg, '/api/v2/spot/account/info').catch(() => null)
        start = Number(info?.data?.regisTime) || Date.now() - 3 * 365 * TAG
    }
    const zeilen = []
    const jetzt = Date.now()
    for (let a = start; a < jetzt; a += 30 * TAG) {
        const e = Math.min(a + 30 * TAG - 1, jetzt)
        let idLess = null
        for (let seite = 0; seite < 50; seite++) {
            const p = { startTime: a, endTime: e, limit: 500 }
            if (idLess) p.idLessThan = idLess
            const r = await bitgetHole(cfg, '/api/v2/tax/spot-record', p)
            await warte(700)
            const d = r.data || []
            zeilen.push(...d)
            if (d.length < 500) break
            idLess = d.map((x) => x.id).sort((x, y) => (BigInt(x) < BigInt(y) ? -1 : 1))[0]
        }
    }
    return { bestand, bewegungen: ausBitgetSteuer(zeilen), vollstaendig: true }
}

// ── Bitunix ──────────────────────────────────────────────────────────────

async function bitunixSpot(cfg, method, pfad, body) {
    for (let v = 0; v < 3; v++) {
        try {
            const r = await bitunixRequest(method, pfad, cfg.apiKey, cfg.secretKey, {}, body || '', BITUNIX_SPOT_URL)
            if (String(r?.code) !== '0') throw new Error(`Bitunix Spot: [${r?.code}] ${r?.msg || ''}`)
            return r.data
        } catch (e) {
            // Gemessen: der Spot-Host bricht gelegentlich ohne Antwort ab.
            if (v < 2 && /fetch failed|ECONNRESET|timeout|aborted/i.test(e.message)) { await warte(1500); continue }
            throw e
        }
    }
}

export async function holeBitunix() {
    const cfg = await bitunixConfig()
    if (!cfg?.apiKey || !cfg?.secretKey) throw new NichtEingerichtet('Bitunix-Schlüssel fehlt')
    const konten = await bitunixSpot(cfg, 'GET', '/api/spot/v1/user/account')
    const bestand = []
    const coins = new Set(STANDARD_COINS)
    for (const a of konten || []) {
        const menge = Number(a.balance || 0) + Number(a.balanceLocked || 0)
        if (a.coin) coins.add(String(a.coin).toUpperCase())   // auch Bestand 0: dort wurde gehandelt
        if (menge > 0) bestand.push({ ort: 'spot', asset: a.coin, menge })
    }
    for (const c of await journalCoins('bitunix')) coins.add(c)
    for (const c of await eigenePaare()) coins.add(c)
    coins.delete('USDT')

    const orders = []
    let gefragt = 0
    for (const c of coins) {
        if (gefragt++ > 80) break
        for (let seite = 1; seite <= 20; seite++) {
            let d
            try {
                d = await bitunixSpot(cfg, 'POST', '/api/spot/v1/order/history/page', { symbol: `${c}USDT`, page: seite, pageSize: 100 })
            } catch (e) {
                if (/symbol|not exist|invalid/i.test(e.message)) break   // Paar gibt es nicht
                throw e
            }
            await warte(250)
            const liste = d?.data || []
            orders.push(...liste)
            if (liste.length < 100) break
        }
    }
    return {
        bestand, bewegungen: ausBitunixOrders(orders), vollstaendig: false,
        hinweis: `Bitunix liefert Spot-Historie nur je Handelspaar (${gefragt} gefragt) und keine Ein-/Auszahlungen.`,
    }
}

// ── Pionex ───────────────────────────────────────────────────────────────

export async function holePionex() {
    const cfg = await getDecryptedPionexConfig()
    if (!cfg?.apiKey || !cfg?.secretKey) throw new NichtEingerichtet('Pionex-Schlüssel fehlt')
    const bal = await pionexRequest('GET', '/api/v1/account/balances', cfg.apiKey, cfg.secretKey)
    const bestand = []
    const coins = new Set(STANDARD_COINS)
    for (const b of bal.data?.balances || []) {
        const menge = Number(b.free || 0) + Number(b.frozen || 0)
        const c = String(b.coin || '').toUpperCase()
        if (c) coins.add(c)
        if (menge > 0) bestand.push({ ort: 'spot', asset: c, menge })
    }
    // Laufende Spot-Bots: ihr Guthaben liegt nicht im Spot-Konto. Als ein
    // Posten in USDT-Gegenwert (der Bot hält eine Mischung, Pionex meldet
    // nur den Gesamtwert).
    try {
        const r = await getBotOrders(cfg.apiKey, cfg.secretKey, { status: 'running' })
        for (const o of r.data?.results || []) {
            const d = o.buOrderData || {}
            const spot = /spot/i.test(o.buOrderType || '') || /spot|token_grid/i.test(d.cateType || '')
            if (!spot) continue
            const wert = Number(d.marginBalance) > 0 ? Number(d.marginBalance) : Number(d.initQuoteInvestment || 0) + Number(d.gridProfit || 0)
            if (wert > 0) bestand.push({ ort: 'bots', asset: 'USDT', menge: wert, name: `Bot ${d.base || ''}/${d.quote || ''}`.trim() })
            if (d.base) coins.add(String(d.base).toUpperCase())
        }
    } catch { /* Bots optional */ }
    for (const c of await journalCoins('pionex')) coins.add(c)
    for (const c of await eigenePaare()) coins.add(c)
    coins.delete('USDT')

    const fills = []
    let gefragt = 0
    for (const c of coins) {
        if (gefragt++ > 80) break
        let ende = Date.now()
        for (let seite = 0; seite < 30; seite++) {
            let r
            try {
                r = await pionexRequest('GET', '/api/v1/trade/fills', cfg.apiKey, cfg.secretKey, { symbol: `${c}_USDT`, endTime: ende })
            } catch (e) {
                if (/SYMBOL|symbol|PARAMETER/i.test(e.message)) break
                throw e
            }
            await warte(200)
            const liste = r.data?.fills || []
            fills.push(...liste)
            if (liste.length < 100) break
            ende = Math.min(...liste.map((f) => Number(f.timestamp))) - 1
        }
    }
    const eindeutig = [...new Map(fills.map((f) => [f.id, f])).values()]
    return {
        bestand, bewegungen: ausPionexFills(eindeutig), vollstaendig: false,
        hinweis: `Pionex liefert Spot-Historie nur je Handelspaar (${gefragt} gefragt) und keine Ein-/Auszahlungen; Bot-Guthaben als Gesamtwert.`,
    }
}

// ── Bitpanda (nicht gegen echte Daten geprüft) ───────────────────────────

const BITPANDA = 'https://api.public.bitpanda.com/v1'

async function bitpandaHole(key, pfad, params = {}) {
    const q = new URLSearchParams(params).toString()
    const r = await fetch(`${BITPANDA}${pfad}${q ? '?' + q : ''}`, { headers: { 'X-Api-Key': key, accept: 'application/json' }, signal: AbortSignal.timeout(20000) })
    const d = await r.json().catch(() => null)
    if (!r.ok) throw new Error(`Bitpanda ${r.status}${d?.error?.code ? ' ' + d.error.code : ''}`)
    return d
}

/** Cursor-Blättern mit Schutz gegen die bekannte Schleife (gleicher Cursor zurück). */
async function bitpandaAlle(key, pfad, params) {
    const aus = []
    let cursor = null
    const gesehen = new Set()
    for (let i = 0; i < 200; i++) {
        const d = await bitpandaHole(key, pfad, { ...params, page_size: 100, ...(cursor ? { cursor } : {}) })
        aus.push(...(d.data || []))
        if (!d.has_next_page || !d.next_cursor || gesehen.has(d.next_cursor)) break
        gesehen.add(d.next_cursor)
        cursor = d.next_cursor
        await warte(200)
    }
    return aus
}

export async function testeBitpanda(key) {
    await bitpandaHole(key, '/portfolio')
    return true
}

export async function holeBitpanda(seit, alterStand = {}) {
    const key = await schluessel('bitpanda')
    if (!key) throw new NichtEingerichtet('Bitpanda-Schlüssel fehlt')
    const portfolio = (await bitpandaHole(key, '/portfolio')).data || []
    const params = seit ? { from: new Date(seit - 2 * TAG).toISOString() } : {}
    const ops = await bitpandaAlle(key, '/operations', params)

    // Symbole zu den IDs: Krypto/Aktien über /assets, Fiat über /currencies.
    // Symbole: Fiat über /currencies (ein Abruf), Krypto/Aktien/Metalle über
    // /assets je ID. Die IDs sind stabil — gemerkt in `stand.symbole`, damit
    // ein Folgelauf nur neue nachfragt.
    const symbole = new Map(Object.entries(alterStand.symbole || {}))
    try {
        for (const c of (await bitpandaHole(key, '/currencies')).data || []) symbole.set(c.id, c.symbol || c.code)
    } catch { /* Fiat ohne Namen → bleibt sichtbar als unbekannt */ }
    // Aktien und ETFs als eigene Art (`aktien-art.js`): Bitpandas Gruppe am
    // Asset, die Kennung im Titel-Stamm oder — unabhängig vom Aktien-Modus —
    // in Bitpandas öffentlicher Asset-Liste. Gemerkt in `stand.klassen`
    // ('' = gefragt, keine Aktie), aber nur, wenn das belegt ist; fehlt der
    // Eintrag, wird die ID neu gefragt.
    const klassen = gemerkteKlassen(alterStand)
    const stamm = await ladeBitpandaStamm(getKnex())
    const roheListe = await bitpandaListeGemerkt()
    const liste = kennungenAusListe(roheListe)
    const ids = new Set(portfolio.map((p) => p.asset_id).filter(Boolean))
    for (const o of ops) for (const t of o.transactions || []) if (t.asset_id) ids.add(t.asset_id)
    await trageKlassenNach(ids, {
        symbole, klassen, stamm, liste,
        holeAsset: (id) => bitpandaHole(key, '/assets', { id }),
        pause: () => warte(120),
    })
    // Stamm und Liste können seit dem Merken dazugelernt haben.
    const klasseVon = (id) => klassen.get(id) || bestimmeKlasse({ id, kuerzel: symbole.get(id), stamm, liste }).klasse || null

    let usdJeEur = null
    try { const fx = await fxHeute(); if (!fx.eurAusChf) usdJeEur = 1 / fx.eur } catch { /* ohne Ersatzkurs */ }   // kein EUR-Kurs ≠ Parität (Gegenaudit 15.1)
    const bestand = ausBitpandaPortfolio(portfolio, symbole, { usdJeEur, klasseVon })
    // Kürzel → Art für alles, was je bewegt oder gehalten wurde: die Bewertung
    // der Bewegungen darf eine Aktie nicht über ein gleichnamiges Coin-Paar rechnen.
    // Aus ALLEN gemerkten IDs, nicht nur denen dieses Laufs: ein Folgelauf liest
    // nur neue Operationen, die Aktie von früher bleibt trotzdem eine Aktie.
    const aktien = {}
    for (const id of new Set([...klassen.keys(), ...ids])) {
        const k = klasseVon(id)
        if (k && symbole.get(id)) aktien[String(symbole.get(id)).toUpperCase()] = k
    }
    // Bitpandas Name je Aktien-Kürzel: nur damit darf die Übersicht einen Aktien-Future
    // als Ersatzkurs nehmen (FACH-P-006). Fällt die Liste aus, bleiben die alten Namen.
    const listenNamen = namenAusListe(roheListe)
    const aktienNamen = {}
    for (const s of Object.keys(aktien)) {
        const n = roheListe ? listenNamen.get(s) : alterStand.aktienNamen?.[s]
        if (n) aktienNamen[s] = n
    }
    // Art je Bewegung festhalten (BUG-P-005): '' nur, wenn «keine Aktie» belegt ist.
    const artVon = (id) => klasseVon(id) || (klassen.has(id) ? '' : undefined)
    return {
        // Die Historie reicht ab Kontoeröffnung (gemessen: 2019); Folgeläufe
        // holen ab der jüngsten Bewegung nach — der Bestand bleibt nachrechenbar.
        bestand, bewegungen: ausBitpandaOperationen(ops, symbole, artVon), vollstaendig: true,
        stand: { symbole: Object.fromEntries(symbole), klassen: Object.fromEntries(klassen), klassenBelegt: true, aktien, aktienNamen },
        hinweis: seit ? null : `Bitpanda: ${ops.length} Operationen gelesen.`,
    }
}

// ── EVM (MetaMask, SafePal, Ledger) ──────────────────────────────────────

const RPC = {
    1: 'https://ethereum-rpc.publicnode.com', 42161: 'https://arbitrum-one-rpc.publicnode.com',
    8453: 'https://base-rpc.publicnode.com', 10: 'https://optimism-rpc.publicnode.com',
    56: 'https://bsc-rpc.publicnode.com', 137: 'https://polygon-bor-rpc.publicnode.com',
    43114: 'https://avalanche-c-chain-rpc.publicnode.com',
}

async function etherscan(key, chainId, params) {
    const q = new URLSearchParams({ chainid: String(chainId), ...params, apikey: key }).toString()
    for (let v = 0; v < 3; v++) {
        const r = await fetch(`https://api.etherscan.io/v2/api?${q}`, { signal: AbortSignal.timeout(20000) })
        const d = await r.json().catch(() => null)
        await warte(260)   // Gratis-Tarif: 5/s für ALLE Ketten zusammen
        if (d?.status === '1') return d.result
        const txt = String(d?.result || d?.message || r.status)
        if (/No transactions found|No records found/i.test(txt) || (d?.message === 'No transactions found')) return []
        if (/rate limit/i.test(txt)) { await warte(1200); continue }
        throw new Error(txt)
    }
    throw new Error('Etherscan: Ratenlimit')
}

/*
 * Blättern statt abschneiden (Audit FUN-PRT-002, 26.10.2026). Bis dahin fragte
 * jeder Abruf `startblock 0 … endblock 99999999`, `page 1`, `offset 10000`:
 * Arbitrum ist seit 2023 über Block 100 Mio., Optimism beginnt nach Bedrock bei
 * 105 Mio. — dort fehlte alles Neuere, und spamreiche Wallets verloren nach
 * 10 000 Zeilen den Rest. `vollstaendig` blieb trotzdem true.
 *
 * Jetzt ohne feste Obergrenze (`endblock` sehr hoch) und seitenweise nach Block:
 * ist eine Seite voll, beginnt die nächste beim LETZTEN Block der Seite (nicht
 * +1 — eine Seite kann mitten in einem Block enden, dessen Rest sonst fehlte);
 * die Zeilen dieses Blocks fallen aus der vollen Seite weg und kommen mit der
 * nächsten vollständig. Doppelte an der Grenze werden zusätzlich entfernt.
 * Nach `ETHERSCAN_MAX_SEITEN` Seiten ist Schluss: `abgeschnitten: true`.
 */
export const ETHERSCAN_SEITE = 10000
export const ETHERSCAN_MAX_SEITEN = 10
const ENDBLOCK = 9999999999

/** Eindeutiger Schlüssel einer Etherscan-Zeile (eine Transaktion trägt mehrere Token-/interne Zeilen). */
const zeilenSchluessel = (z) => [z.hash, z.logIndex ?? '', z.traceId ?? '', z.contractAddress ?? '', z.from, z.to, z.value].join('|')

/**
 * Alle Zeilen einer Etherscan-Liste (txlist/tokentx/txlistinternal), aufsteigend.
 * @returns {Promise<{ zeilen: Array, abgeschnitten: boolean, seiten: number }>}
 */
export async function etherscanAlle(key, chainId, params, { seite = ETHERSCAN_SEITE, maxSeiten = ETHERSCAN_MAX_SEITEN } = {}) {
    const zeilen = []
    const gesehen = new Set()
    let start = 0
    for (let n = 1; n <= maxSeiten; n++) {
        const teil = await etherscan(key, chainId, { ...params, startblock: start, endblock: ENDBLOCK, sort: 'asc', page: 1, offset: seite })
        const liste = Array.isArray(teil) ? teil : []
        const voll = liste.length >= seite
        let nimm = liste
        let letzter = null
        if (voll) {
            letzter = Number(liste[liste.length - 1].blockNumber)
            nimm = liste.filter((z) => Number(z.blockNumber) < letzter)
            // Eine ganze Seite in EINEM Block: weiterblättern geht nicht.
            if (!nimm.length) return { zeilen: [...zeilen, ...liste.filter((z) => !gesehen.has(zeilenSchluessel(z)))], abgeschnitten: true, seiten: n }
        }
        for (const z of nimm) {
            const s = zeilenSchluessel(z)
            if (gesehen.has(s)) continue
            gesehen.add(s)
            zeilen.push(z)
        }
        if (!voll) return { zeilen, abgeschnitten: false, seiten: n }
        start = letzter
    }
    return { zeilen, abgeschnitten: true, seiten: maxSeiten }
}

async function rpcSaldo(chainId, adresse) {
    const r = await fetch(RPC[chainId], {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getBalance', params: [adresse, 'latest'] }),
        signal: AbortSignal.timeout(15000),
    })
    const d = await r.json()
    if (!d?.result) throw new Error(d?.error?.message || 'RPC ohne Antwort')
    return Number(BigInt(d.result)) / 1e18
}

/**
 * Eine EVM-Adresse auf mehreren Netzen. Mit Etherscan-Schlüssel: Bestand
 * (nativ + Token aus der Historie) und Bewegungen; ohne Schlüssel oder für
 * ein Netz, das der Gratis-Tarif nicht abdeckt: nur der native Bestand über
 * einen öffentlichen Knoten.
 */
export async function holeEvm(adresse, netze) {
    const key = await schluessel('etherscan')
    const bestand = [], bewegungen = [], hinweise = [], nurNativ = [], abgeschnitten = []
    // Netze, die dieser Abruf wirklich gelesen hat. Ein Netzfehler wird geschluckt und das
    // Netz fehlt dann im Bestand — die Kontoüberwachung darf das nicht für „leer“ halten.
    const gelesen = []
    let vollstaendig = true
    for (const id of netze) {
        const netz = EVM_NETZE.find((n) => n.id === Number(id))
        if (!netz) continue
        const ort = `evm:${netz.id}`
        if (netz.nurBestand) {
            try { bestand.push(...(await holeVechain(adresse))); gelesen.push(ort) } catch (e) { hinweise.push(`${netz.name}: ${e.message}`) }
            vollstaendig = false
            continue
        }
        if (key) {
            try {
                const saldo = Number(await etherscan(key, netz.id, { module: 'account', action: 'balance', address: adresse, tag: 'latest' })) / 1e18
                const gemeinsam = { module: 'account', address: adresse }
                const listen = {}
                let zuViel = false
                for (const action of ['txlist', 'tokentx', 'txlistinternal']) {
                    const r = await etherscanAlle(key, netz.id, { ...gemeinsam, action })
                    listen[action] = r.zeilen
                    zuViel ||= r.abgeschnitten
                }
                if (zuViel) {
                    // Historie unvollständig: Bestand aus ihr ist nicht belegt — sagen, nicht still rechnen.
                    vollstaendig = false
                    abgeschnitten.push(netz.name)
                    hinweise.push(`${netz.name}: mehr als ${ETHERSCAN_MAX_SEITEN * ETHERSCAN_SEITE} Zeilen — Historie abgeschnitten, Token-Bestand unvollständig`)
                }
                const b = ausEvm({ adresse, chainId: netz.id, nativ: netz.nativ, txlist: listen.txlist, tokentx: listen.tokentx, intern: listen.txlistinternal })
                bewegungen.push(...b)
                if (saldo > 0) bestand.push({ ort, asset: netz.nativ, menge: saldo })
                // Token-Bestand aus der Historie (der Gratis-Tarif hat keinen Token-Saldo-Abruf).
                for (const [k, menge] of saldiere(b)) {
                    if (!k.includes('|') || menge <= 1e-12) continue
                    const [asset, kontrakt] = k.split('|')
                    bestand.push({ ort, asset, kontrakt, menge })
                }
                gelesen.push(ort)
                continue
            } catch (e) {
                // Gemessen 23.10.2026: der Gratis-Tarif von Etherscan deckt BNB Chain nicht ab.
                hinweise.push(/Free API access is not supported|upgrade your api plan/i.test(e.message)
                    ? `${netz.name}: nicht im Gratis-Tarif von Etherscan — nur ${netz.nativ}-Bestand, Token aus dem Import`
                    : `${netz.name}: ${e.message}`)
            }
        }
        try {
            const saldo = await rpcSaldo(netz.id, adresse)
            if (saldo > 0) bestand.push({ ort, asset: netz.nativ, menge: saldo })
            gelesen.push(ort)
            vollstaendig = false
            if (!key) nurNativ.push(netz.name)
        } catch (e) {
            hinweise.push(`${netz.name}: ${e.message}`)
            vollstaendig = false
        }
    }
    if (nurNativ.length) hinweise.unshift(`Ohne Etherscan-Schlüssel nur die Hauptwährung (${nurNativ.join(', ')}) — keine Token, keine Historie.`)
    return { bestand, bewegungen, vollstaendig, gelesen, hinweis: hinweise.join(' · ') || null, stand: abgeschnitten.length ? { abgeschnitten } : undefined }
}

// ── VeChain (nur Bestand) ────────────────────────────────────────────────

/** VET und VTHO (Energie, entsteht passiv aus gehaltenem VET) — gemessen 23.10.2026. */
async function holeVechain(adresse) {
    const r = await fetch(`https://mainnet.vechain.org/accounts/${adresse}`, { signal: AbortSignal.timeout(15000) })
    if (!r.ok) throw new Error(`VeChain ${r.status}`)
    const d = await r.json()
    const aus = []
    const vet = Number(BigInt(d.balance || '0x0')) / 1e18
    const vtho = Number(BigInt(d.energy || '0x0')) / 1e18
    if (vet > 0) aus.push({ ort: 'evm:100009', asset: 'VET', menge: vet })
    if (vtho > 0) aus.push({ ort: 'evm:100009', asset: 'VTHO', menge: vtho })
    return aus
}

// ── XRP (nur Bestand) ────────────────────────────────────────────────────

export async function holeXrp(adresse) {
    const r = await fetch('https://xrplcluster.com', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ method: 'account_info', params: [{ account: adresse, ledger_index: 'validated' }] }),
        signal: AbortSignal.timeout(15000),
    })
    const d = await r.json()
    if (d.result?.error === 'actNotFound') return { bestand: [], bewegungen: [], vollstaendig: false, hinweis: 'Konto noch nicht aktiviert.' }
    if (!d.result?.account_data) throw new Error(d.result?.error_message || d.result?.error || 'XRPL ohne Antwort')
    const xrp = Number(d.result.account_data.Balance) / 1e6
    return {
        bestand: xrp > 0 ? [{ ort: 'xrp', asset: 'XRP', menge: xrp }] : [],
        bewegungen: [], vollstaendig: false,
        hinweis: 'XRP: nur der Bestand (inkl. Reserve), keine Historie.',
    }
}

// ── Bitcoin ──────────────────────────────────────────────────────────────

const ART_TEXT = { p2wpkh: 'Native SegWit', 'p2sh-p2wpkh': 'Nested SegWit', p2pkh: 'Legacy' }

export async function holeBtc(wert, art, stand = {}) {
    const vorher = stand.zaehler || {}
    if (art === 'adresse') {
        const d = await leseAdresse(wert, vorher)
        return { bestand: d.sats > 0 ? [{ ort: 'btc', asset: 'BTC', menge: d.sats / 1e8 }] : [], bewegungen: ausBtc(d.bewegungen), vollstaendig: true, stand: { zaehler: d.zaehler }, hinweis: null }
    }
    // Adressart einmal erkennen und merken (Ledger: generischer xpub auch für bc1q-Konten).
    const ableitung = stand.ableitung || (await erkenneAbleitung(wert))
    if (!ableitung) {
        return { bestand: [], bewegungen: [], vollstaendig: true, stand: {}, hinweis: 'Auf keiner Adressart (bc1q, 3…, 1…) eine Transaktion gefunden — richtiger Kontoschlüssel?' }
    }
    const d = await leseXpub(wert, vorher, ableitung)
    return {
        bestand: d.sats > 0 ? [{ ort: 'btc', asset: 'BTC', menge: d.sats / 1e8 }] : [],
        bewegungen: ausBtc(d.bewegungen),
        vollstaendig: true,
        stand: { zaehler: d.zaehler, ableitung },
        hinweis: `${ART_TEXT[ableitung]}, ${d.adressen} benutzte Adressen`,
    }
}

// ── Solana (nur Bestand) ─────────────────────────────────────────────────

const SOLANA_RPC = 'https://api.mainnet-beta.solana.com'
const TOKEN_PROGRAMME = ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb']

async function solRpc(method, params) {
    for (let v = 0; v < 3; v++) {
        const r = await fetch(SOLANA_RPC, {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
            signal: AbortSignal.timeout(20000),
        })
        if (r.status === 429) { await warte(2000 * (v + 1)); continue }
        const d = await r.json()
        if (d.error) throw new Error(d.error.message)
        return d.result
    }
    throw new Error('Solana-RPC: zu viele Anfragen')
}

export async function holeSol(adresse) {
    const bestand = []
    const lamports = (await solRpc('getBalance', [adresse]))?.value || 0
    if (lamports > 0) bestand.push({ ort: 'sol', asset: 'SOL', menge: lamports / 1e9 })
    for (const programmId of TOKEN_PROGRAMME) {
        const r = await solRpc('getTokenAccountsByOwner', [adresse, { programId: programmId }, { encoding: 'jsonParsed' }])
        for (const k of r?.value || []) {
            const info = k.account?.data?.parsed?.info
            const menge = Number(info?.tokenAmount?.uiAmount || 0)
            if (info?.mint && menge > 0) bestand.push({ ort: 'sol', asset: info.mint.slice(0, 6), kontrakt: info.mint, menge, ohneSymbol: true })
        }
    }
    return { bestand, bewegungen: [], vollstaendig: false, hinweis: 'Solana: nur der Bestand, noch keine Historie.' }
}
