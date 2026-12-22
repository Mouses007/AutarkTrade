/**
 * Letzte Umstellung der Journal-Tage zurücknehmen (server/migrationen/journal-tag.js).
 *
 *   node scripts/journal-tag-zurueck.mjs             # zeigt nur, was zurückginge
 *   node scripts/journal-tag-zurueck.mjs --schreiben
 *
 * Nur bei GESTOPPTER App und nur, wenn danach ein Codestand vor v37 startet: der heutige
 * stellt beim nächsten Start wieder um. Seither neu importierte Trades bleiben, wie sie sind;
 * eine seither geänderte Tageszeile fällt auf ihren Stand vor dem Umzug zurück.
 */
import knexLib from 'knex'
import { loadDbConfig } from '../server/db-config.js'
import { nimmUmzugZurueck } from '../server/migrationen/journal-tag.js'

const knex = knexLib(loadDbConfig())
try {
    if (!(await knex.schema.hasTable('journal_umzug'))) { console.log('Kein Umzug gespeichert.'); process.exit(0) }
    const u = await knex('journal_umzug').orderBy('id', 'desc').first()
    if (!u) console.log('Kein Umzug gespeichert.')
    else {
        console.log(`Letzter Umzug: ${new Date(Number(u.zeit)).toISOString()}  ${u.bericht}`)
        if (process.argv.includes('--schreiben')) { await nimmUmzugZurueck(knex); console.log('Zurückgenommen.') } else console.log('Probelauf. Mit --schreiben ausführen.')
    }
} finally { await knex.destroy() }
