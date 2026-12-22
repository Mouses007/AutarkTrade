/**
 * Selbsttest: Trades anhängen ohne Verlust bei zwei Schreibern (Gegenaudit O6) und Chart-Alarme,
 * deren Zustellung ein Neustart unterbrach (K1). Wegwerf-SQLite, nur 127.0.0.1.
 *
 * Aufruf: node server/__selftest-anhaengen-nachholen.mjs
 */
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import express from 'express'

const datei = path.join(os.tmpdir(), `at-anhaengen-${process.pid}.db`)
process.env.DB_FILE = datei
process.env.AT_DB_FILE = datei
const { initDb, getKnex } = await import('./database.js')
const { registriereApiRouten } = await import('./api-routes.js')
const { holeOffeneNach, verlaufMit, NACHHOLEN_MS } = await import('./chart-alarme.js')
const { ausloesungenAus } = await import('./esp32-alarme.js')

let ok = 0, fehl = 0
const p = (name, bed, zusatz = '') => {
    if (bed) { ok++; console.log(`  ✓ ${name}`) } else { fehl++; console.error(`  ✗ ${name}${zusatz ? ' — ' + zusatz : ''}`) }
}
let server
try {
    await initDb()
    const k = getKnex()
    const app = express(); app.use(express.json()); registriereApiRouten(app)
    server = app.listen(0, '127.0.0.1'); await new Promise((r) => server.once('listening', r))
    const T = 1_790_000_000
    const trade = (id, n) => ({ id: `t${T}_0_${id}`, td: T, symbol: 'BTCUSDT', grossProceeds: n, netProceeds: n, commission: 0, grossWinsCount: 1, grossLossCount: 0, netWinsCount: 1, netLossCount: 0 })
    const post = async (trades, extra = {}) => { const r = await fetch(`http://127.0.0.1:${server.address().port}/api/journal/anhaengen`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ broker: 'bitunix', dateUnix: T, date: '2026-09-21', trades, executions: trades.map((t) => ({ ...t, trade: t.id })), ...extra }) }); return { status: r.status, d: await r.json() } }

    console.log('Anhängen')
    await Promise.all([post([trade('A', 1)]), post([trade('B', 2)]), post([trade('C', 4)]), post([trade('A', 1)])])
    const zeilen = await k('trades').where({ broker: 'bitunix', dateUnix: T })
    const tr = JSON.parse(zeilen[0].trades)
    p('vier gleichzeitige Schreiber: eine Tageszeile, A, B und C je einmal', zeilen.length === 1 && tr.map((t) => t.id.slice(-1)).sort().join('') === 'ABC', `${zeilen.length} Zeilen, ${tr.length} Trades`)
    p('Summen und Ausführungen stimmen', JSON.parse(zeilen[0].pAndL).netProceeds === 7 && JSON.parse(zeilen[0].executions).length === 3 && JSON.parse(zeilen[0].blotter)[0].trades === 3)
    const andersId = await post([{ ...trade('B', 2), id: `t${T + 1}_7_B` }])
    p('dieselbe positionId unter anderer Nummer: doppelt, nichts geschrieben', andersId.d.neu === 0 && andersId.d.doppelt === 1)
    await post([trade('A', 5)], { broker: 'bitget' })
    p('andere Börse bekommt ihre eigene Zeile', (await k('trades').where('broker', 'bitget')).length === 1)
    p('unbrauchbare Anfrage → 400', (await post([])).status === 400 && (await post([{ id: 'x' }])).status === 400 && (await post([trade('Z', 1)], { dateUnix: 'x' })).status === 400)

    console.log('Unterbrochene Alarmmeldung')
    const jetzt = Date.now()
    const e = (t) => ({ t, p: 100, niveau: 99, titel: 'BTCUSDT steigt über 99', text: 'BTCUSDT steigt über 99 — jetzt 100' })
    const alarm = (verlauf) => ({ symbol: 'BTCUSDT', markt: 'futures', art: 'preis', bedingung: '{}', kanaele: '{}', aktiv: 0, einmalig: 1, ausgeloestAm: jetzt - 1000, verlauf })
    await k('chart_alarme').insert([alarm(verlaufMit([], { ...e(jetzt - 60_000), offen: true })), alarm(verlaufMit([], { ...e(jetzt - NACHHOLEN_MS - 1), offen: true })), alarm(verlaufMit([], e(jetzt - 5000)))])
    p('der Eintrag steht schon vor der Zustellung im Abruf des Handys', ausloesungenAus(await k('chart_alarme').select('*'), { seit: jetzt - 61_000 }).length === 2)
    const gesendet = []
    const opt = { jetzt, senden: async (_a, titel, text) => { gesendet.push(text); return { push: { ntfy: 'ok' } } }, anGeraete: async () => null }
    p('genau eine wird nachgeholt: frisch und offen, mit Vermerk', (await holeOffeneNach(k, opt)) === 1 && gesendet.length === 1 && /verspätet/.test(gesendet[0]))
    const v = (await k('chart_alarme').orderBy('id')).map((r) => JSON.parse(r.verlauf)[0])
    p('danach ist nichts mehr offen, die nachgeholte gilt als zugestellt', v.every((x) => !x.offen) && v[0].zugestellt === true && v[1].unterbrochen === true && !v[1].zugestellt)
    p('zweiter Start sendet nichts mehr', (await holeOffeneNach(k, opt)) === 0 && gesendet.length === 1)
} finally {
    server?.close(); server?.closeAllConnections?.()
    try { await getKnex().destroy() } catch { /* egal */ }
    for (const x of ['', '-wal', '-shm']) fs.rmSync(datei + x, { force: true })
}
console.log(`\n${ok} bestanden, ${fehl} fehlgeschlagen`)
process.exit(fehl ? 1 : 0)
