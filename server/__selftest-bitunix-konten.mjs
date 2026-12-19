/**
 * Selbsttest Bitunix-Unterkonten — ohne Netz, ohne Datenbank.
 *
 *   node server/__selftest-bitunix-konten.mjs
 *
 * Bis v4.4.7 fragte AutarkTrade `get_history_positions` nie mit
 * `subAccountId` ab. Bitunix liefert dann nur das Hauptkonto (Doku
 * futures/position/get_history_positions), und Trades von Unterkonten kamen
 * nie ins Journal. Geprüft wird: UIDs aus dem Einstellungsfeld, je Konto ein
 * eigener Abruf mit eigenem Fenster, Kennung am Trade, ein gescheitertes
 * Unterkonto bremst die anderen nicht, und `subAccountId` landet wirklich in
 * URL und Signatur.
 */

process.env.AT_SECRET ||= 'selbsttest-bitunix-konten-0123456789abcdef'

import crypto from 'node:crypto'
import { bitunixUnterkonten, ungueltigeUnterkonten, leseUnterkontoStaende, historieAllerKonten, alleSeiten } from './bitunix-konten.js'
import { getHistoryPositions, mindestStart } from './bitunix-api.js'
import { alleHistoryPositions } from './livetrading-api.js'

let bestanden = 0
let fehlgeschlagen = 0
function check(name, ok, detail) {
    if (ok) { bestanden++; console.log(`  \x1b[32m✓\x1b[0m ${name}`) }
    else { fehlgeschlagen++; console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${detail}` : ''}`) }
}

console.log('\nEinstellungsfeld\n')
check('Komma, Leerzeichen, Zeilenumbruch trennen; Doppelte fallen weg',
    JSON.stringify(bitunixUnterkonten(' 111, 222\n333 111;444 ')) === '["111","222","333","444"]')
check('leer = keine Unterkonten', bitunixUnterkonten('').length === 0 && bitunixUnterkonten(null).length === 0)
check('Nicht-Ziffern zählen nicht als UID', JSON.stringify(bitunixUnterkonten('abc, 12x, 555')) === '["555"]')
check('ungültige Einträge werden benannt', JSON.stringify(ungueltigeUnterkonten('abc, 555, 12x')) === '["abc","12x"]')
check('Importstände: kaputtes JSON = leer', JSON.stringify(leseUnterkontoStaende('{kaputt')) === '{}')
check('Importstände: Zahl als Text (PostgreSQL) wird Zahl',
    leseUnterkontoStaende('{"111":"1700000000000","222":0}')['111'] === 1700000000000
    && !('222' in leseUnterkontoStaende('{"111":"1700000000000","222":0}')))
check('mindestStart: «Import ab» hebt den Start an, leer lässt ihn',
    mindestStart(1000, '') === 1000 && mindestStart(0, '2026-01-01') === Date.parse('2026-01-01'))

/** Bestand je Konto (`undefined` = Hauptkonto), im Antwortformat von Bitunix. */
function quelle(bestand, { kaputt = [] } = {}) {
    const aufrufe = []
    const holeSeite = async (skip, limit, sub, fenster = {}) => {
        aufrufe.push({ skip, limit, sub, ...fenster })
        if (kaputt.includes(sub)) return { code: 10003, msg: 'sub account not found' }
        const liste = bestand[sub ?? 'haupt'] || []
        return { code: 0, data: { positionList: liste.slice(skip, skip + limit) } }
    }
    return { holeSeite, aufrufe }
}
const pos = (id, extra = {}) => ({ positionId: String(id), symbol: 'BTCUSDT', realizedPNL: '1', ctime: 1, mtime: 2, ...extra })

console.log('\nHaupt- und Unterkonten\n')
{
    const q = quelle({ haupt: [pos(1), pos(2)], 111: [pos(10)], 222: Array.from({ length: 150 }, (_, i) => pos(100 + i)) })
    const r = await historieAllerKonten({
        unterkonten: ['111', '222'], holeSeite: q.holeSeite, endTime: 9999,
        startJeKonto: (uid) => uid === '111' ? 500 : uid === '222' ? 700 : 900,
    })
    check('alle Konten kommen an (2 + 1 + 150)', r.positionen.length === 153, String(r.positionen.length))
    check('Hauptkonto ohne subAccountId abgefragt', q.aufrufe.some(a => a.sub === undefined))
    check('Unterkonto 222 paginiert (skip 0 und 100)',
        q.aufrufe.filter(a => a.sub === '222').map(a => a.skip).join() === '0,100')
    check('jedes Konto mit eigenem Fenster',
        q.aufrufe.find(a => a.sub === undefined).startTime === 900
        && q.aufrufe.find(a => a.sub === '111').startTime === 500
        && q.aufrufe.find(a => a.sub === '222').startTime === 700)
    check('Unterkonto-Positionen tragen ihre UID, Hauptkonto keine',
        r.positionen.find(p => p.positionId === '10').unterkonto === '111'
        && r.positionen.find(p => p.positionId === '1').unterkonto === undefined)
    check('ok nennt alle Konten', JSON.stringify(r.ok) === '[null,"111","222"]' && r.fehler.length === 0)
}
{
    const q = quelle({ haupt: [pos(1)], 222: [pos(20)] }, { kaputt: ['111'] })
    const r = await historieAllerKonten({ unterkonten: ['111', '222'], holeSeite: q.holeSeite, endTime: 9 })
    check('gescheitertes Unterkonto bremst die anderen nicht', r.positionen.length === 2)
    check('…und steht mit Börsenwortlaut in fehler, nicht in ok',
        r.fehler.length === 1 && r.fehler[0].uid === '111' && /sub account/.test(r.fehler[0].meldung) && !r.ok.includes('111'))
}
{
    let geworfen = false
    try { await historieAllerKonten({ unterkonten: [], holeSeite: quelle({}, { kaputt: [undefined] }).holeSeite }) } catch { geworfen = true }
    check('Fehler des Hauptkontos wirft wie bisher', geworfen)
}
{
    const q = quelle({ haupt: [pos(5)], 111: [pos(5, { subAccountId: 111 })] })
    const r = await historieAllerKonten({ unterkonten: ['111'], holeSeite: q.holeSeite })
    check('dieselbe Position doppelt: einmal, mit Unterkonto-Kennung',
        r.positionen.length === 1 && r.positionen[0].unterkonto === '111')
}
{
    const q = quelle({ haupt: [pos(1)] })
    const r = await historieAllerKonten({ unterkonten: [], holeSeite: q.holeSeite })
    check('ohne Unterkonten: genau ein Abruf wie vor dem Fix', r.positionen.length === 1 && q.aufrufe.length === 1)
}
{
    const immerVoll = async (skip, limit) => ({ code: 0, data: { positionList: Array.from({ length: limit }, (_, i) => pos(skip + i)) } })
    const r = await alleSeiten(immerVoll, { maxSkip: 300 })
    check('Kappe greift bei einer nie endenden Seitenfolge', r.length === 300, String(r.length))
}
{
    // Live-Sitzung: Unterkonten aus der Konfiguration
    const q = quelle({ haupt: [pos(1)], 333: [pos(30)] })
    const r = await alleHistoryPositions({ subAccountIds: '333' }, { startTime: 1, endTime: 2 }, q.holeSeite)
    check('Live-Sitzung sieht auch das Unterkonto', r.length === 2 && r.some(p => p.unterkonto === '333'))
}

console.log('\nAnfrage an Bitunix (fetch abgefangen)\n')
{
    const echt = globalThis.fetch
    let gesehen = null
    globalThis.fetch = async (url, opt) => { gesehen = { url, opt }; return { ok: true, json: async () => ({ code: 0, data: { positionList: [] } }) } }
    try {
        await getHistoryPositions('KEY', 'SECRET', { startTime: 10, endTime: 20, subAccountId: '4711', skip: 0, limit: 100 })
        const url = new URL(gesehen.url)
        check('subAccountId steht in der URL', url.searchParams.get('subAccountId') === '4711')
        // Signatur nach Bitunix-Doku nachrechnen: Schlüssel sortiert, key+value ohne Trenner
        const h = gesehen.opt.headers
        const qs = 'endTime20limit100skip0startTime10subAccountId4711'
        const d = crypto.createHash('sha256').update(h.nonce + h.timestamp + 'KEY' + qs).digest('hex')
        const sign = crypto.createHash('sha256').update(d + 'SECRET').digest('hex')
        check('subAccountId ist mitsigniert (sortiert)', h.sign === sign)

        await getHistoryPositions('KEY', 'SECRET', { skip: 0, limit: 100 })
        check('ohne Unterkonto kein subAccountId-Parameter', !new URL(gesehen.url).searchParams.has('subAccountId'))
    } finally {
        globalThis.fetch = echt
    }
}

console.log(`\n${bestanden} bestanden, ${fehlgeschlagen} fehlgeschlagen\n`)
process.exit(fehlgeschlagen ? 1 : 0)
