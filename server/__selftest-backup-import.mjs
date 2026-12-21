/**
 * Laufzeit-Test der Rücksicherung (`POST /api/db-import`, `/api/db-import/datei`)
 * gegen eine Wegwerf-SQLite — Gegenaudit O2, O7, CL-19-1 (21.12.2026).
 *
 *   node server/__selftest-backup-import.mjs
 *
 * Vorher leerte eine Sicherung mit `trades: {}` (oder "abc", 1, true) die Tabelle,
 * fügte nichts ein und meldete Erfolg; `settings: []` löschte die einzige Zeile
 * id 1 mit Passwort-Gate und Schlüsseln, und der Start legte sie nie wieder an.
 * `AT_DB_FILE` übersteuert eine db-config.json — der Test trifft nie eine echte DB.
 */
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { gzipSync } from 'node:zlib'
import { spawnSync } from 'node:child_process'

const datei = path.join(os.tmpdir(), `at-backup-import-${process.pid}.db`)
process.env.DB_FILE = datei
process.env.AT_DB_FILE = datei
process.env.AT_SECRET = process.env.AT_SECRET || 'selbsttest-backup-import-geheimnis-0123456789'
delete process.env.AT_TESTBETRIEB

const express = (await import('express')).default
const { initDb, getKnex } = await import('./database.js')
const { setupBackupRoutes, pruefeImportTabellen, wirdGeleert, leseSicherungsDatei, baueExport } = await import('./backup-api.js')

let bestanden = 0
let fehlgeschlagen = 0
function check(name, ok, zusatz = '') {
    if (ok) { bestanden++; console.log(`  ✓ ${name}`) }
    else { fehlgeschlagen++; console.log(`  ✗ ${name}${zusatz ? ' — ' + zusatz : ''}`) }
}

let server
try {
    // ── reine Teile ──
    check('Liste von Objekten ist gültig', pruefeImportTabellen({ trades: [{ id: 1 }], settings: [] }) === null)
    check('fehlende und null-Tabellen sind gültig', pruefeImportTabellen({ trades: null }) === null)
    for (const [name, wert] of [['{}', {}], ['"abc"', 'abc'], ['1', 1], ['true', true], ['[1]', [1]], ['[[]]', [[]]]]) {
        check(`trades = ${name} wird abgelehnt`, typeof pruefeImportTabellen({ trades: wert }) === 'string')
    }
    check('tables als Liste wird abgelehnt', typeof pruefeImportTabellen([]) === 'string')
    check('settings [] wird NICHT geleert', wirdGeleert('settings', { settings: [] }) === false)
    check('settings mit Zeile wird geleert', wirdGeleert('settings', { settings: [{ id: 1 }] }) === true)
    check('trades [] wird geleert (beabsichtigt leer)', wirdGeleert('trades', { trades: [] }) === true)
    check('gzip-Datei wird entpackt', leseSicherungsDatei(gzipSync(Buffer.from('{"tables":{"a":1}}'))).tables.a === 1)
    check('rohe JSON-Datei wird gelesen', leseSicherungsDatei(Buffer.from('{"tables":{}}')).tables !== undefined)

    // ── Laufzeit gegen Wegwerf-DB ──
    await initDb()
    const knex = getKnex()
    await knex('settings').where('id', 1).update({ authEnabled: 1, authPasswordHash: 'HASH-VOR-IMPORT' })
    await knex('trades').insert([{ dateUnix: 1, date: 'a' }, { dateUnix: 2, date: 'b' }, { dateUnix: 3, date: 'c' }])
    const anzahl = async () => Number((await knex('trades').count({ n: '*' }))[0].n)

    const app = express()
    app.use(express.json({ limit: '50mb' }))
    setupBackupRoutes(app)
    server = app.listen(0, '127.0.0.1')
    await new Promise((fertig) => server.once('listening', fertig))
    const basis = `http://127.0.0.1:${server.address().port}`
    const json = async (body) => {
        const r = await fetch(basis + '/api/db-import', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
        return { status: r.status, d: await r.json() }
    }
    const roh = async (puffer) => {
        const r = await fetch(basis + '/api/db-import/datei', { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: puffer })
        return { status: r.status, d: await r.json() }
    }

    for (const wert of [{}, 'abc', 1, true]) {
        const r = await json({ tables: { trades: wert } })
        check(`Import trades=${JSON.stringify(wert)} → 400`, r.status === 400, `${r.status} ${JSON.stringify(r.d)}`)
        check(`…und die 3 Trades bleiben`, (await anzahl()) === 3)
    }

    const s0 = await json({ tables: { settings: {} } })
    check('Import settings={} → 400', s0.status === 400)

    const s1 = await json({ tables: { settings: [], trades: [{ dateUnix: 9, date: 'neu' }] } })
    check('Import settings=[] + 1 Trade → 200', s1.status === 200 && s1.d.ok === true, JSON.stringify(s1.d))
    const zeile = await knex('settings').where('id', 1).first()
    check('…Einstellungszeile bleibt', !!zeile)
    check('…Passwort-Gate bleibt an', Number(zeile?.authEnabled) === 1 && zeile?.authPasswordHash === 'HASH-VOR-IMPORT')
    check('…Trades ersetzt', (await anzahl()) === 1)

    const gz = await roh(gzipSync(Buffer.from(JSON.stringify({ tables: { trades: [{ dateUnix: 7, date: 'x' }, { dateUnix: 8, date: 'y' }] } }))))
    check('Datei-Route nimmt .json.gz an', gz.status === 200 && gz.d.ok === true, JSON.stringify(gz.d))
    check('…und spielt sie ein', (await anzahl()) === 2)
    const kaputt = await roh(Buffer.from('kein json'))
    check('Datei-Route: unlesbare Datei → 400', kaputt.status === 400)
    check('…Bestand bleibt', (await anzahl()) === 2)

    // O3: Export liest in einer Transaktion und bricht bei einem Lesefehler ab
    const gut = await baueExport()
    check('Export enthält die Trades', Array.isArray(gut.tables.trades) && gut.tables.trades.length === 2)
    await knex.raw("ALTER TABLE trades ADD COLUMN kaputt TEXT GENERATED ALWAYS AS (json_extract(date, '$.a')) VIRTUAL")
    let exportFehler = null
    try { await baueExport() } catch (e) { exportFehler = e }
    check('Lesefehler bricht den Export ab statt die Tabelle wegzulassen', /trades/.test(exportFehler?.message || ''), exportFehler?.message || 'kein Fehler')
    await knex.raw('ALTER TABLE trades DROP COLUMN kaputt')
    check('danach wieder vollständig', (await baueExport()).tables.trades?.length === 2)

    // CL-19-1: fehlt die Zeile, legt der nächste Start sie wieder an
    // (eigener Prozess, denn `initDb` läuft je Prozess nur einmal)
    await knex('settings').del()
    const start = spawnSync(process.execPath, ['--input-type=module', '-e',
        `const { initDb, getKnex } = await import(${JSON.stringify(new URL('./database.js', import.meta.url).href)}); await initDb(); await getKnex().destroy()`],
        { env: process.env, encoding: 'utf8', timeout: 60000 })
    check('Neustart läuft durch', start.status === 0, (start.stderr || '').slice(-300))
    check('fehlende Einstellungszeile wird beim Start angelegt', !!(await knex('settings').where('id', 1).first()))
} catch (e) {
    fehlgeschlagen++
    console.log(`  ✗ Ausnahme: ${e.stack || e.message}`)
} finally {
    if (server) server.close()
    try { await getKnex()?.destroy() } catch { /* egal */ }
    for (const f of [datei, datei + '-wal', datei + '-shm']) fs.rmSync(f, { force: true })
}

console.log(`\n${bestanden} bestanden, ${fehlgeschlagen} fehlgeschlagen`)
process.exit(fehlgeschlagen ? 1 : 0)
