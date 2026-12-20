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
import { bitunixUnterkonten, ungueltigeUnterkonten, leseUnterkontoStaende, historieAllerKonten, alleSeiten, markiereUnterkonten, leseUnterkontoKonten, setzeUnterkontoKonto, setzeUnterkontoName, bitunixBetraege, staendeNachImport } from './bitunix-konten.js'
import { kontostand, unterkontoStand } from '../shared/kontostand.js'
import { erstelleFilter } from '../src/utils/journal/filtern.js'
import { getHistoryPositions, getPendingPositions, mindestStart } from './bitunix-api.js'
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

console.log('\nEigenes Konto und offene Positionen (gemessen 19.12.2026)\n')
{
    // Der Schlüssel gehört zu 248: alle Hauptkonto-Positionen tragen subAccountId 248,
    // und 248 als Unterkonto abzufragen beantwortet Bitunix mit 10002.
    const aufrufe = []
    const holeSeite = async (skip, limit, sub, fenster = {}) => {
        aufrufe.push({ sub, ...fenster })
        if (sub === '248') return { code: 10002, msg: 'Parameter error' }
        if (sub === '716') return { code: 0, data: { positionList: [pos(70, { subAccountId: '716' })] } }
        return { code: 0, data: { positionList: [pos(1, { subAccountId: '248' })] } }
    }
    const r = await historieAllerKonten({ unterkonten: ['248', '716'], holeSeite })
    check('eigene UID im Feld: kein Fehler, kein eigener Abruf',
        r.fehler.length === 0 && r.ok.includes('248') && !aufrufe.some(a => a.sub === '248'))
    check('…das echte Unterkonto kommt trotzdem', r.positionen.some(p => p.unterkonto === '716'))

    // Hauptkonto im Fenster leer: 10002 → einmal ohne Fenster nachsehen
    const leerImFenster = async (skip, limit, sub, fenster = {}) => {
        if (sub === '248') return { code: 10002, msg: 'Parameter error' }
        if (fenster.startTime) return { code: 0, data: { positionList: [] } }
        return { code: 0, data: { positionList: [pos(1, { subAccountId: '248' })] } }
    }
    const r2 = await historieAllerKonten({ unterkonten: ['248'], holeSeite: leerImFenster, startJeKonto: () => 5, endTime: 9 })
    check('eigene UID auch bei leerem Fenster erkannt', r2.fehler.length === 0 && r2.ok.includes('248'))

    const fremd = async (skip, limit, sub) => sub ? { code: 10002, msg: 'Parameter error' } : { code: 0, data: { positionList: [pos(1, { subAccountId: '248' })] } }
    const r3 = await historieAllerKonten({ unterkonten: ['999'], holeSeite: fremd })
    check('fremde UID mit 10002 bleibt ein Fehler', r3.fehler.length === 1 && r3.fehler[0].uid === '999')
}
{
    const roh = [{ positionId: '1', subAccountId: '248' }, { positionId: '2', subAccountId: '716' }, { positionId: '3' }]
    const m = markiereUnterkonten(roh, ['716'])
    check('offene Positionen: eine alte Kennung des Hauptkontos fällt weg',
        !('unterkonto' in markiereUnterkonten([{ positionId: '1', subAccountId: '248', unterkonto: '248' }], ['716'])[0]))
    check('offene Positionen: nur eingetragene Unterkonten bekommen die Kennung',
        m[1].unterkonto === '716' && !('unterkonto' in m[0]) && !('unterkonto' in m[2]))
}

console.log('\nErrechneter Kontostand und Kontofilter\n')
{
    check('Ausgangsstände: kaputtes JSON und Unsinn fallen weg',
        JSON.stringify(leseUnterkontoKonten('{kaputt')) === '{}'
        && JSON.stringify(leseUnterkontoKonten({ 716: { betrag: 20, seit: 100.7 }, x: { betrag: 1, seit: 1 }, 5: { betrag: -1, seit: 1 }, 6: { betrag: 1 } })) === '{"716":{"betrag":20,"seit":100}}')
    const g = setzeUnterkontoKonto('{}', '716', '20,5', 1000.9)
    check('Stand setzen: Komma als Dezimalzeichen, gilt ab jetzt', g.konten['716'].betrag === 20.5 && g.konten['716'].seit === 1000)
    check('Stand setzen: Unsinn wird abgelehnt', setzeUnterkontoKonto('{}', '716', 'abc', 1).fehler === 'betrag' && setzeUnterkontoKonto('{}', '716', -3, 1).fehler === 'betrag')
    check('Stand entfernen', !('716' in setzeUnterkontoKonto(g.konten, '716', null, 2000).konten))
    const mitName = setzeUnterkontoName(g.konten, '716', '  shitcoin\n ')
    check('Name setzen: der Ausgangsstand bleibt', mitName['716'].name === 'shitcoin' && mitName['716'].betrag === 20.5 && mitName['716'].seit === 1000)
    check('Name ohne Stand bleibt erhalten, auch wenn der Stand entfernt wird',
        setzeUnterkontoName('{}', '716', 'shitcoin')['716'].name === 'shitcoin'
        && JSON.stringify(setzeUnterkontoKonto(mitName, '716', null, 3000).konten['716']) === '{"name":"shitcoin"}')
    check('neuer Stand behält den Namen', setzeUnterkontoKonto(mitName, '716', 30, 4000).konten['716'].name === 'shitcoin')
    check('Name leeren', !('name' in setzeUnterkontoName(mitName, '716', '')['716']) && setzeUnterkontoName(mitName, '716', 'x'.repeat(60))['716'].name.length === 40)

    const offen = [
        { status: 'open', broker: 'bitunix', unrealizedPNL: 5 },
        { status: 'open', broker: 'bitunix', unrealizedPNL: -2, bitunixData: { unterkonto: '716' } },
        { status: 'pending_evaluation', broker: 'bitunix', unrealizedPNL: 99, bitunixData: { unterkonto: '716' } },
    ]
    const st = unterkontoStand({ uid: '716', konto: { betrag: 20, seit: 1000 }, ergebnisse: [[900, 50], [1000, -0.15], [1500, 1]], positionen: offen })
    check('Unterkonto: Start + Ergebnisse ab «seit» + offenes Ergebnis', Math.abs(st.aktuell - 18.85) < 1e-9 && st.trades === 2 && st.unrealisiert === -2)
    check('Unterkonto ohne Stand: keine Zahl', unterkontoStand({ uid: '716', konto: null, ergebnisse: [[1, 1]], positionen: [] }) === null)
    const haupt = kontostand({ benutzer: { balances: { bitunix: { start: 100 } } }, broker: 'bitunix', allTimeNetPnL: 10, positionen: offen, bonus: 0 })
    check('Hauptkonto: offene Position des Unterkontos zählt nicht mit', haupt.aktuell === 115)

    const basis = { boerse: 'bitunix', kategorie: 'all', bereich: { start: 0, end: 0 }, richtungen: ['long'], konten: [], gewaehlteTags: ['t000t'] }
    const n = { tagsJeTrade: new Map(), tagesTags: new Map() }
    const tr = [{ id: 'a', broker: 'bitunix', account: 'bitunix', td: 1, strategy: 'long' }, { id: 'b', broker: 'bitunix', account: 'bitunix', td: 1, strategy: 'long', unterkonto: '716' }]
    const ids = (unterkonto) => tr.filter(x => erstelleFilter({ ...basis, unterkonto })(x, n)).map(x => x.id).join('')
    check('Kontofilter: alle / nur Hauptkonto / ein Unterkonto / fremde UID', ids('') === 'ab' && ids('haupt') === 'a' && ids('716') === 'b' && ids('999') === '')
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

        await getPendingPositions('KEY', 'SECRET', { includeSubAccounts: true })
        check('offene Positionen mit includeSubAccounts=true', new URL(gesehen.url).searchParams.get('includeSubAccounts') === 'true')
        await getPendingPositions('KEY', 'SECRET', {})
        check('…ohne Unterkonten ohne den Schalter', !new URL(gesehen.url).searchParams.has('includeSubAccounts'))
    } finally {
        globalThis.fetch = echt
    }
}

// Kanon der Geldfelder (Audit 19.12.2026, H3): Netto = realizedPNL
{
    const nah = (a, b) => Math.abs(a - b) < 1e-9
    // Funding bezahlt (negativ), Gebühr in der Historie positiv
    const b = bitunixBetraege({ realizedPNL: '-7.14', fee: '0.62', funding: '-0.58' })
    check('Netto = realizedPNL (Funding nicht noch einmal abziehen)', nah(b.netto, -7.14))
    check('Brutto = realizedPNL + Gebühr − Funding', nah(b.brutto, -7.14 + 0.62 + 0.58))
    check('Brutto − Gebühr + Funding = Netto', nah(b.brutto - b.tradingFee + b.fundingFee, b.netto))
    // offene Position: Gebühr negativ geliefert
    check('negative Gebühr zählt als Betrag', nah(bitunixBetraege({ realizedPNL: '1', fee: '-0.3', funding: '0' }).tradingFee, 0.3))
    const e = bitunixBetraege({ realizedPNL: '2', fee: '0.5', funding: '0.25' })
    check('Funding erhalten senkt das Brutto', nah(e.brutto, 2.25) && nah(e.netto, 2))
}

// Importstände nach bestätigtem Schnell-Import
{
    const neu = staendeNachImport(['1', '2', '3'], { 1: 100, 2: 200, 9: 900 }, ['2', 3], 500)
    check('bestätigt: ok-Unterkonto bekommt den neuen Stand', neu['1'] === 500)
    check('…gescheitertes behält den alten', neu['2'] === 200)
    check('…gescheitertes ohne alten Stand bleibt ohne', !('3' in neu))
    check('…ausgetragenes fällt weg', !('9' in neu))
    check('…nie rückwärts', staendeNachImport(['1'], { 1: 800 }, [], 500)['1'] === 800)
}

console.log(`\n${bestanden} bestanden, ${fehlgeschlagen} fehlgeschlagen\n`)
process.exit(fehlgeschlagen ? 1 : 0)
