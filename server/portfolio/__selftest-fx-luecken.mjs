/**
 * Wechselkurs-Lücken (Gegenaudit CL-15-1, B3, B4, 15.1 — 21.12.2026).
 *
 *   node server/portfolio/__selftest-fx-luecken.mjs
 *
 * Eine Samstagseinzahlung bei Netzausfall zählte 0 CHF (fxAm fand keinen Tageskurs,
 * obwohl der Freitagskurs gespeichert war), die Bilanz zeigte dann +80 %; ein
 * kurzfristiger Tausch ohne CHF-Wert liess die Haltedauer „erfüllt"; ohne EUR-Kurs
 * galt 1 EUR = 1 CHF. Wegwerf-SQLite, kein Netz: `fetch` wirft.
 */
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'

const datei = path.join(os.tmpdir(), `at-fx-luecken-${process.pid}.db`)
process.env.DB_FILE = datei
process.env.AT_DB_FILE = datei
process.env.AT_SECRET = process.env.AT_SECRET || 'selbsttest-fx-luecken-geheimnis-0123456789'
delete process.env.AT_TESTBETRIEB
let netzAufrufe = 0
globalThis.fetch = async () => { netzAufrufe++; throw new Error('kein Netz im Test') }

const { initDb, getKnex } = await import('../database.js')
const { fxAm, nurWochenendeDazwischen } = await import('./kurse.js')
const { gewerbsKriterien, veraeusserungen } = await import('./steuer-rechnung.js')

let bestanden = 0
let fehlgeschlagen = 0
function check(name, ok, zusatz = '') {
    if (ok) { bestanden++; console.log(`  ✓ ${name}`) }
    else { fehlgeschlagen++; console.log(`  ✗ ${name}${zusatz ? ' — ' + zusatz : ''}`) }
}

try {
    // ── rein ──
    check('Fr → Sa: nur Wochenende', nurWochenendeDazwischen('2026-12-18', '2026-12-19'))
    check('Fr → So: nur Wochenende', nurWochenendeDazwischen('2026-12-18', '2026-12-20'))
    check('Fr → Mo: nicht nur Wochenende', !nurWochenendeDazwischen('2026-12-18', '2026-12-21'))
    check('Do → Sa: Freitag fehlt', !nurWochenendeDazwischen('2026-12-17', '2026-12-19'))
    check('gleicher Tag: nein', !nurWochenendeDazwischen('2026-12-18', '2026-12-18'))

    const basis = { volumen: 0, vermoegenAnfang: 1000, kurzfristigErloes: 0, haltedauerUnbekanntErloes: 0, erloes: 1000, futuresTrades: 0 }
    const k = (m) => Object.fromEntries(gewerbsKriterien({ ...basis, ...m }).map((x) => [x.id, x.erfuellt]))
    check('ohne Lücken: Haltedauer erfüllt', k({}).haltedauer === true)
    check('kurzfristiger Abgang ohne Erlös: Haltedauer offen', k({ ohneErloesKurzfristig: 1 }).haltedauer === null)
    check('mit bekanntem kurzfristigem Erlös bleibt „nicht erfüllt"', k({ ohneErloesKurzfristig: 1, kurzfristigErloes: 500 }).haltedauer === false)
    check('Volumen 4000 bei 1000 ohne Lücken: erfüllt', k({ volumen: 4000 }).volumen === true)
    check('Volumen 4000 mit Futures-Tagen ohne Kurs: offen', k({ volumen: 4000, volumenLuecken: 3 }).volumen === null)
    check('Volumen 6000 mit Lücken: bleibt „nicht erfüllt"', k({ volumen: 6000, volumenLuecken: 3 }).volumen === false)

    const vs = veraeusserungen([
        { art: 'tausch', erloes: null, kosten: 100, kurzfristigAnteil: 1, unbekanntAnteil: 0 },
        { art: 'verkauf', erloes: 1000, kosten: 500, gewinn: 500, kurzfristigAnteil: 0, unbekanntAnteil: 0 },
    ])
    check('PEPE→WIF ohne CHF-Wert zählt als kurzfristig ohne Erlös', vs.ohneErloesKurzfristig === 1 && vs.ohneErloes === 1)
    check('…und macht die Haltedauer offen statt erfüllt', gewerbsKriterien({ ...basis, ...vs, volumen: 0 }).find((x) => x.id === 'haltedauer').erfuellt === null)

    // ── fxAm gegen die Wegwerf-DB ──
    await initDb()
    const knex = getKnex()
    await knex('portfolio_kurse').insert({ schluessel: 'usdchf', datum: '2026-12-18', usd: 0.8, quelle: 'EZB' })
    await knex('portfolio_kurse').insert({ schluessel: 'usdeur', datum: '2026-12-18', usd: 0.9, quelle: 'EZB' })
    netzAufrufe = 0
    check('Samstag ohne Netz: Freitagskurs', (await fxAm('2026-12-19', 'CHF')) === 0.8)
    check('Sonntag EUR ohne Netz: Freitagskurs', (await fxAm('2026-12-20', 'EUR')) === 0.9)
    check('…ohne einen einzigen Netzaufruf', netzAufrufe === 0, `${netzAufrufe} Aufrufe`)
    const mo = await fxAm('2026-12-21', 'CHF')
    check('Montag ohne Netz: fragt das Netz und fällt auf den Freitagskurs zurück', netzAufrufe > 0 && mo === 0.8, `${mo}`)
    check('ohne jeden gespeicherten Kurs: null, nicht 0', (await fxAm('2025-01-04', 'CHF')) === null)
    check('Kurs älter als 6 Tage zählt nicht', (await fxAm('2026-12-28', 'CHF')) === null)
} catch (e) {
    fehlgeschlagen++
    console.log('  ✗ Ausnahme:', e.stack || e.message)
} finally {
    try { await getKnex()?.destroy() } catch { /* */ }
    for (const f of [datei, `${datei}-wal`, `${datei}-shm`]) fs.rmSync(f, { force: true })
}

console.log(`\n${bestanden} bestanden, ${fehlgeschlagen} fehlgeschlagen`)
process.exit(fehlgeschlagen ? 1 : 0)
