/**
 * Selbsttest Scan- und Importstand — ohne Netz, mit einer SQLite im Speicher.
 *
 *   node server/__selftest-scan-stand.mjs
 *
 * Audit 19.12.2026 (H1, M4, Z2, Z4): der Stand darf erst weiter, wenn der
 * Browser gespeichert hat, nie rückwärts, und nach einem unvollständigen Lauf
 * bleibt er stehen (höchstens sieben Tage zurück).
 */
import knexFabrik from 'knex'
import fs from 'node:fs'
import { gueltigesBis, bisNachLauf, schreibeStandVor, RUECKHALT_MS } from './scan-stand.js'

let bestanden = 0
let fehlgeschlagen = 0
function check(name, ok, detail) {
    if (ok) { bestanden++; console.log(`  \x1b[32m✓\x1b[0m ${name}`) }
    else { fehlgeschlagen++; console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${detail}` : ''}`) }
}

const JETZT = 1797700000000
check('bis: Millisekunden von eben gelten', gueltigesBis(JETZT - 5000, JETZT) === JETZT - 5000)
check('…als Ziffernfolge auch', gueltigesBis(String(JETZT), JETZT) === JETZT)
check('…Zukunft nicht', gueltigesBis(JETZT + 3600000, JETZT) === null)
check('…Sekunden statt Millisekunden nicht', gueltigesBis(1797700000, JETZT) === null)
check('…kein Text, kein Bruch, kein Objekt', ['abc', 1.5e12 + 0.5, {}, null, undefined, NaN].every(x => gueltigesBis(x, JETZT) === null))

check('vollständiger Lauf: bis ans Ende', bisNachLauf({ startTime: 1, endTime: JETZT, vollstaendig: true }) === JETZT)
const alt = JETZT - 3600000
check('unvollständig: der Stand bleibt stehen', bisNachLauf({ startTime: alt, endTime: JETZT, vollstaendig: false }) === alt)
check('…aber höchstens sieben Tage zurück', bisNachLauf({ startTime: JETZT - 30 * 86400000, endTime: JETZT, vollstaendig: false }) === JETZT - RUECKHALT_MS)

const knex = knexFabrik({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true })
try {
    await knex.schema.createTable('x_config', (t) => { t.integer('id').primary(); t.bigInteger('lastHistoryScan') })
    await knex('x_config').insert({ id: 1, lastHistoryScan: null })
    const stand = async () => Number((await knex('x_config').where('id', 1).first()).lastHistoryScan)
    await schreibeStandVor(knex, 'x_config', 'lastHistoryScan', 1000)
    check('leerer Stand wird gesetzt', await stand() === 1000)
    await schreibeStandVor(knex, 'x_config', 'lastHistoryScan', 2000)
    check('vorwärts', await stand() === 2000)
    await schreibeStandVor(knex, 'x_config', 'lastHistoryScan', 1500)
    check('nie rückwärts (verspätete Rückmeldung eines zweiten Geräts)', await stand() === 2000)
} finally {
    await knex.destroy()
}

// Kein Abruf schreibt den Stand mehr selbst fort
for (const [datei, tabelle] of [['bitunix-api.js', 'bitunix_config'], ['bitget-api.js', 'bitget_config'], ['pionex-api.js', 'pionex_config']]) {
    const text = fs.readFileSync(new URL(`./${datei}`, import.meta.url), 'utf8')
    const direkt = text.match(/update\(\{\s*(lastHistoryScan|lastApiImport):\s*endTime/g) || []
    check(`${datei}: Stand nur noch über die Bestätigung`, direkt.length === 0, direkt.join(' | '))
    check(`${datei}: beide Bestätigungsrouten da`, text.includes(`recent-closed/bestaetigt', { getKnex, tabelle: '${tabelle}'`) && text.includes(`quick-import/bestaetigt', {`))
}

console.log(`\n${bestanden} bestanden, ${fehlgeschlagen} fehlgeschlagen\n`)
process.exit(fehlgeschlagen ? 1 : 0)
