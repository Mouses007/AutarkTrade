#!/usr/bin/env node
/**
 * Trades von einer Börse zur anderen umbuchen und ihre Beträge setzen
 * (`bucheUm` in server/bitunix-altbestand.js).
 *
 *   node scripts/trade-umbuchung.mjs --pg=NAME --auftrag=a.json
 *       Probelauf. a.json: {von, nach, trades: [{positionId, netto, brutto, gebuehr, funding}]}
 *   … --schreiben --ruecknahme=pfad.json     (Live-DB `tradejournal` nur mit --live)
 *   node scripts/trade-umbuchung.mjs --pg=NAME --zurueck=pfad.json [--live]
 *
 * Zugang aus DB_HOST/DB_PORT/DB_USER/DB_PASSWORD, ohne initDb (keine Migrationen).
 * Geschrieben wird nur, wenn jede betroffene Zeile seit dem Lesen unverändert ist.
 */
import fs from 'node:fs'
import knexFabrik from 'knex'
import { bucheUm } from '../server/bitunix-altbestand.js'

const arg = (name) => { const a = process.argv.find((x) => x.startsWith(`--${name}=`)); return a ? a.slice(name.length + 3) : null }
const schalter = (name) => process.argv.includes(`--${name}`)
const json = (v) => (typeof v === 'string' ? JSON.parse(v || 'null') : v)
const s = (v, leer) => JSON.stringify(v ?? leer)
const ids = (v) => (json(v) || []).map((t) => t.id)
const gleich = (a, b) => a.length === b.length && a.every((x) => b.includes(x))

const name = arg('pg')
if (!name) { console.error('--pg=NAME fehlt'); process.exit(2) }
const schreibt = schalter('schreiben') || !!arg('zurueck')
if (name === 'tradejournal' && schreibt && !schalter('live')) { console.error('Live-Datenbank «tradejournal»: Schreiben nur mit --live.'); process.exit(2) }
const [host, portAusHost] = String(process.env.DB_HOST || '').split(':')
const knex = knexFabrik({ client: 'pg', pool: { min: 0, max: 2 }, connection: { host, port: Number(process.env.DB_PORT || portAusHost || 5432), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: name } })

if (arg('zurueck')) {
    const r = JSON.parse(fs.readFileSync(arg('zurueck'), 'utf8'))
    let ok = true
    await knex.transaction(async (trx) => {
        // Nur wenn alles noch den Stand NACH der Umbuchung trägt
        for (const n of r.nachher) {
            const z = await trx('trades').where({ broker: n.broker, dateUnix: n.dateUnix }).forUpdate().first('id', 'trades')
            if (n.geloescht ? !!z : (!z || !gleich(ids(z.trades), n.tradeIds))) { ok = false; console.log(`Seither verändert: ${n.broker} ${n.date}`) }
        }
        if (!ok) return
        for (const n of r.nachher.filter((x) => x.angelegt)) await trx('trades').where({ broker: n.broker, dateUnix: n.dateUnix }).del()
        for (const v of r.vorher) {
            const da = await trx('trades').where('id', v.id).first('id')
            if (da) await trx('trades').where('id', v.id).update({ trades: v.trades, executions: v.executions, blotter: v.blotter, pAndL: v.pAndL })
            else await trx('trades').insert(v)
        }
    })
    console.log(ok ? `Zurückgenommen in «${name}»: ${r.vorher.length} Zeile(n) wiederhergestellt.` : 'Nichts zurückgenommen.')
    await knex.destroy(); process.exit(ok ? 0 : 1)
}

const auftrag = JSON.parse(fs.readFileSync(arg('auftrag'), 'utf8'))
const roh = await knex('trades').whereIn('broker', [auftrag.von, auftrag.nach]).select('*')
const zeilen = roh.map((r) => ({ ...r, trades: json(r.trades), executions: json(r.executions), blotter: json(r.blotter), pAndL: json(r.pAndL) }))
const plan = bucheUm(zeilen, auftrag.trades, auftrag.von, auftrag.nach)
console.log(`Ziel: ${name}  (${schalter('schreiben') ? 'SCHREIBEN' : 'Probelauf, nichts wird geschrieben'})  ${auftrag.von} → ${auftrag.nach}`)
for (const t of plan.liste) console.log(`   ${t.date} ${t.symbol} netto ${t.nettoAlt.toFixed(4)} → ${t.nettoNeu.toFixed(4)}  ${t.id}`)
if (plan.nichtGefunden.length) console.log(`Nicht unter ${auftrag.von} gefunden: ${plan.nichtGefunden.join(', ')}`)
for (const p of plan.schritte) console.log(`   ${p.broker} ${p.date}: ${p.art}${p.art === 'loeschen' ? '' : `, danach ${p.trades.length} Trade(s), Netto ${Number(p.pAndL?.netProceeds).toFixed(4)}`}`)

if (schalter('schreiben') && plan.schritte.length) {
    const rohVon = (id) => roh.find((r) => r.id === id)
    const text = (r) => ({ ...r, trades: s(json(r.trades), []), executions: s(json(r.executions), []), blotter: s(json(r.blotter), []), pAndL: s(json(r.pAndL), {}), cashJournal: typeof r.cashJournal === 'string' ? r.cashJournal : s(r.cashJournal, {}) })
    fs.writeFileSync(arg('ruecknahme'), JSON.stringify({
        erstellt: new Date().toISOString(), datenbank: name,
        vorher: plan.schritte.filter((p) => p.vorher).map((p) => text(rohVon(p.vorher.id))),
        nachher: plan.schritte.map((p) => ({ broker: p.broker, dateUnix: p.dateUnix, date: p.date, angelegt: p.art === 'anlegen', geloescht: p.art === 'loeschen', tradeIds: p.trades.map((t) => t.id) })),
    }))
    let ok = true
    await knex.transaction(async (trx) => {
        for (const p of plan.schritte) {
            const z = await trx('trades').where({ broker: p.broker, dateUnix: p.dateUnix }).forUpdate().first('id', 'trades')
            if (p.vorher ? (!z || s(json(z.trades), []) !== s(p.vorher.trades, [])) : !!z) { ok = false; console.log(`Seit dem Lesen verändert: ${p.broker} ${p.date}`) }
        }
        if (!ok) return
        for (const p of plan.schritte) {
            const felder = { trades: s(p.trades, []), executions: s(p.executions, []), blotter: s(p.blotter, []), pAndL: s(p.pAndL, {}) }
            if (p.art === 'loeschen') await trx('trades').where('id', p.vorher.id).del()
            else if (p.art === 'aendern') await trx('trades').where('id', p.vorher.id).update(felder)
            else await trx('trades').insert({ date: p.date, dateUnix: p.dateUnix, broker: p.broker, openPositions: 0, ...felder })
        }
    })
    console.log(ok ? `Geschrieben: ${plan.schritte.length} Tageszeile(n). Rücknahme: --zurueck=${arg('ruecknahme')}` : 'NICHTS geschrieben (Lauf wiederholen).')
}
await knex.destroy()
