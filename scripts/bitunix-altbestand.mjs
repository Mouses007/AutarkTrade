#!/usr/bin/env node
/**
 * Bitunix-Altbestand richten (server/bitunix-altbestand.js).
 *
 *   node scripts/bitunix-altbestand.mjs --historie=h.json --tage=dump.json
 *       Probelauf gegen einen Dump der Tabelle `trades` (nichts wird geschrieben).
 *   node scripts/bitunix-altbestand.mjs --historie=h.json
 *       Probelauf gegen die Datenbank dieser Installation (db-config/ENV).
 *   … --schreiben --ruecknahme=pfad.json
 *       Schreibt; vorher landen die alten Zeilen in der Rücknahme-Datei.
 *       Die Live-Datenbank `tradejournal` nur mit `--live`.
 *   node scripts/bitunix-altbestand.mjs --zurueck=pfad.json [--live]
 *       Stellt die Zeilen aus der Rücknahme-Datei wieder her.
 *
 *   … --nachtragen --ab=2026-01-01 [--schreiben --ruecknahme=pfad.json]
 *       Statt zu richten: Positionen der Börse ab diesem Tag, die im Journal
 *       fehlen, an ihren Schlusstag hängen (fehlt der Tag, wird er angelegt).
 *
 * `--pg=NAME`: direkt mit der PostgreSQL-Datenbank NAME verbinden (Zugang aus
 * DB_HOST/DB_PORT/DB_USER/DB_PASSWORD), OHNE `initDb`: so laufen keine
 * Migrationen dieses Codestands gegen die Datenbank einer anderen Version.
 *
 * Geschrieben wird je Zeile nur, wenn sie seit dem Lesen unverändert ist
 * (Vergleich der Trades); die laufende App kann währenddessen weiterarbeiten.
 *
 * `--historie`: JSON-Liste der Positionen aus get_history_positions
 * (Unterkonto-Positionen mit `unterkonto`), oder ein Objekt mit
 * `positionList`. Der Server muss dafür nicht laufen; besser ist, er steht.
 */
import fs from 'node:fs'
import { zeitzoneAus } from '../shared/zeitzone.js'
import { historieMap, korrigiereTag, fehlendePositionen, trageNach } from '../server/bitunix-altbestand.js'

const arg = (name) => { const a = process.argv.find((x) => x.startsWith(`--${name}=`)); return a ? a.slice(name.length + 3) : null }
const schalter = (name) => process.argv.includes(`--${name}`)
const json = (v) => (typeof v === 'string' ? JSON.parse(v || 'null') : v)
const z = (x) => (typeof x === 'number' ? x.toFixed(4) : String(x))

async function datenbank() {
    if (arg('pg')) {
        const { default: knexFabrik } = await import('knex')
        const [host, portAusHost] = String(process.env.DB_HOST || '').split(':')
        const knex = knexFabrik({ client: 'pg', pool: { min: 0, max: 2 }, connection: {
            host, port: Number(process.env.DB_PORT || portAusHost || 5432),
            user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: arg('pg'),
        } })
        return { knex, name: arg('pg') }
    }
    const { initDb, getKnex } = await import('../server/database.js')
    await initDb()
    const knex = getKnex()
    const v = knex.client.config.connection || {}
    return { knex, name: v.database || v.filename || '?' }
}
function pruefeZiel(name) {
    if (name === 'tradejournal' && !schalter('live')) {
        console.error('Das ist die Live-Datenbank «tradejournal». Schreiben nur mit --live.')
        process.exit(2)
    }
}

if (arg('zurueck')) {
    const alt = JSON.parse(fs.readFileSync(arg('zurueck'), 'utf8'))
    const { knex, name } = await datenbank()
    pruefeZiel(name)
    // Nur Zeilen, die noch den Stand NACH der Korrektur tragen: was die App
    // seither geändert hat (neuer Trade am selben Tag), bleibt stehen.
    let zurueck = 0, entfernt = 0
    const geaendert = []
    await knex.transaction(async (trx) => {
        for (const r of alt.zeilen) {
            const jetzt = await trx('trades').where('id', r.id).first('trades')
            const ids = (v) => (Array.isArray(v) ? v : JSON.parse(v || '[]')).map((t) => t.id)
            // Erwartet wird der Stand NACH dem Lauf: dieselben Trades, beim Nachtragen mehr
            const soll = r.nachherIds || ids(r.trades)
            const ist = jetzt ? ids(jetzt.trades) : null
            if (!ist || ist.length !== soll.length || !ist.every((x) => soll.includes(x))) { geaendert.push(r.date); continue }
            await trx('trades').where('id', r.id).update({ trades: r.trades, executions: r.executions, blotter: r.blotter, pAndL: r.pAndL })
            zurueck++
        }
        // Nachgetragene Tage, die es vorher nicht gab: weg, sofern seither nichts dazukam
        for (const n of alt.neueTage || []) {
            const jetzt = await trx('trades').where({ dateUnix: n.dateUnix, broker: 'bitunix' }).first('id', 'trades')
            if (!jetzt) continue
            const ids = (Array.isArray(jetzt.trades) ? jetzt.trades : JSON.parse(jetzt.trades || '[]')).map((t) => t.id)
            if (ids.length !== n.tradeIds.length || !ids.every((x) => n.tradeIds.includes(x))) { geaendert.push(n.date); continue }
            await trx('trades').where('id', jetzt.id).del()
            entfernt++
        }
    })
    if (entfernt) console.log(`${entfernt} nachgetragene Tageszeile(n) entfernt.`)
    console.log(`${zurueck} Tageszeile(n) in «${name}» wiederhergestellt (Stand der Datei vom ${alt.erstellt}).`)
    if (geaendert.length) console.log(`Seither verändert und deshalb ausgelassen: ${geaendert.join(', ')}`)
    await knex.destroy()
    process.exit(0)
}

if (!arg('historie')) { console.error('--historie=datei.json fehlt'); process.exit(2) }
const roh = JSON.parse(fs.readFileSync(arg('historie'), 'utf8'))
const map = historieMap(Array.isArray(roh) ? roh : roh.positionList || [])
if (!map.size) { console.error('Die Historie ist leer.'); process.exit(2) }

let knex = null, ziel = 'Dump ' + arg('tage'), zeilen
if (arg('tage')) {
    zeilen = JSON.parse(fs.readFileSync(arg('tage'), 'utf8')).filter((r) => r.broker === 'bitunix')
} else {
    const d = await datenbank(); knex = d.knex; ziel = d.name
    zeilen = await knex('trades').where('broker', 'bitunix').select('id', 'date', 'dateUnix', 'trades', 'executions', 'blotter', 'pAndL')
}
const schreiben = schalter('schreiben')
if (schreiben && !knex) { console.error('--schreiben geht nur gegen eine Datenbank, nicht gegen --tage.'); process.exit(2) }
if (schreiben) { pruefeZiel(ziel); if (!arg('ruecknahme')) { console.error('--ruecknahme=pfad.json fehlt'); process.exit(2) } }

if (schalter('nachtragen')) {
    const abMs = Date.parse(`${arg('ab') || ''}T00:00:00Z`)
    if (!Number.isFinite(abMs)) { console.error('--ab=JJJJ-MM-TT fehlt'); process.exit(2) }
    const geparst = zeilen.map((r) => ({ id: r.id, date: r.date, dateUnix: r.dateUnix, trades: json(r.trades), executions: json(r.executions), blotter: json(r.blotter), pAndL: json(r.pAndL) }))
    const fehlend = fehlendePositionen(geparst, map, abMs)
    const plan = trageNach(geparst, fehlend, zeitzoneAus(knex ? (await knex('settings').where('id', 1).first('timeZone'))?.timeZone : arg('zone')))
    console.log(`Ziel: ${ziel}  (${schreiben ? 'SCHREIBEN' : 'Probelauf, nichts wird geschrieben'})`)
    console.log(`Fehlend seit ${arg('ab')}: ${fehlend.length} Position(en), Netto zusammen ${fehlend.reduce((s, p) => s + Number(p.realizedPNL), 0).toFixed(4)} USDT`)
    for (const tag of plan) {
        console.log(`${tag.date} ${tag.neu ? '(neuer Tag)' : `(Tag mit ${tag.zeile.trades.length} Trade(s))`}${tag.summenAusgelassen ? ' Tagessummen bleiben' : ''}`)
        for (const t of tag.dazu) console.log(`   ${t.symbol} ${t.strategy} Menge ${t.buyQuantity} netto ${t.netProceeds.toFixed(4)}  ${t.id}`)
    }
    if (schreiben && plan.length) {
        const s = (v, leer) => JSON.stringify(v ?? leer)
        const alt = plan.filter((p) => !p.neu).map((p) => ({ id: p.zeile.id, date: p.date, nachherIds: p.trades.map((t) => t.id), trades: s(p.zeile.trades, []), executions: s(p.zeile.executions, []), blotter: s(p.zeile.blotter, []), pAndL: s(p.zeile.pAndL, {}) }))
        const neueTage = plan.filter((p) => p.neu).map((p) => ({ dateUnix: p.dateUnix, date: p.date, tradeIds: p.trades.map((t) => t.id) }))
        fs.writeFileSync(arg('ruecknahme'), JSON.stringify({ erstellt: new Date().toISOString(), datenbank: ziel, zeilen: alt, neueTage }))
        const verpasst = []
        await knex.transaction(async (trx) => {
            for (const p of plan) {
                const felder = { trades: s(p.trades, []), executions: s(p.executions, []), blotter: s(p.blotter, []), pAndL: s(p.pAndL, {}) }
                const jetzt = await trx('trades').where({ dateUnix: p.dateUnix, broker: 'bitunix' }).forUpdate().first('id', 'trades')
                if (p.neu) {
                    if (jetzt) { verpasst.push(p.date); continue }
                    await trx('trades').insert({ date: p.date, dateUnix: p.dateUnix, broker: 'bitunix', openPositions: 0, ...felder })
                } else {
                    if (!jetzt || JSON.stringify(json(jetzt.trades)) !== s(p.zeile.trades, [])) { verpasst.push(p.date); continue }
                    await trx('trades').where('id', jetzt.id).update(felder)
                }
            }
        })
        if (verpasst.length) console.log(`Seit dem Lesen verändert, NICHT geschrieben (Lauf wiederholen): ${verpasst.join(', ')}`)
        console.log(`Geschrieben: ${plan.length - verpasst.length} Tag(e). Rücknahme: node scripts/bitunix-altbestand.mjs --zurueck=${arg('ruecknahme')}`)
    }
    if (knex) await knex.destroy()
    process.exit(0)
}

let tage = 0, nurSummen = 0, trades = 0, nettoDelta = 0, ohne = [], ausgelassen = []
const felder = {}
const alt = [], neu = []
for (const r of zeilen) {
    const zeile = { trades: json(r.trades), executions: json(r.executions), blotter: json(r.blotter), pAndL: json(r.pAndL) }
    const k = korrigiereTag(zeile, map)
    ohne.push(...k.ohneBeleg)
    if (k.summenAusgelassen) ausgelassen.push(r.date)
    if (!k.geaendert) continue
    tage++
    if (!k.liste.length) nurSummen++
    for (const t of k.liste) {
        trades++
        for (const a of t.aenderungen) {
            felder[a.feld] = (felder[a.feld] || 0) + 1
            if (a.feld === 'netProceeds') nettoDelta += a.neu - (Number(a.alt) || 0)
        }
        if (schalter('einzeln')) console.log(`${r.date} ${t.symbol} ${t.id}: ` + t.aenderungen.map((a) => `${a.feld} ${z(a.alt)} → ${z(a.neu)}`).join(', '))
    }
    alt.push({ id: r.id, date: r.date, trades: JSON.stringify(zeile.trades), executions: JSON.stringify(zeile.executions ?? []), blotter: JSON.stringify(zeile.blotter ?? []), pAndL: JSON.stringify(zeile.pAndL ?? {}) })
    neu.push({ id: r.id, date: r.date, gelesen: JSON.stringify(zeile.trades), trades: JSON.stringify(k.trades), executions: JSON.stringify(k.executions ?? []), blotter: JSON.stringify(k.blotter ?? []), pAndL: JSON.stringify(k.pAndL ?? {}) })
}

console.log(`Ziel: ${ziel}  (${schreiben ? 'SCHREIBEN' : 'Probelauf, nichts wird geschrieben'})`)
console.log(`Historie: ${map.size} Positionen, Journal: ${zeilen.length} Bitunix-Tage`)
console.log(`Zu ändern: ${tage} Tageszeile(n), davon ${nurSummen} nur in den Tagessummen; ${trades} Trade(s); Netto zusammen ${nettoDelta >= 0 ? '+' : ''}${nettoDelta.toFixed(4)} USDT`)
console.log('Geänderte Felder:', JSON.stringify(felder))
console.log(`Ohne Gegenstück in der Historie (unverändert): ${ohne.length}${ohne.length ? ' → ' + ohne.join(', ') : ''}`)
if (ausgelassen.length) console.log(`Tagessummen nicht neu gebildet (Trade mit unvollständigen Feldern): ${ausgelassen.join(', ')}`)

if (schreiben && neu.length) {
    fs.writeFileSync(arg('ruecknahme'), JSON.stringify({ erstellt: new Date().toISOString(), datenbank: ziel, zeilen: alt }))
    const verpasst = []
    await knex.transaction(async (trx) => {
        for (const r of neu) {
            // Inhalt vergleichen, nicht `updatedAt`: PostgreSQL führt Mikrosekunden,
            // die ein JS-Datum verliert (erster Live-Lauf 20.12.2026: 102 von 137
            // Zeilen galten deshalb fälschlich als verändert).
            const jetzt = await trx('trades').where('id', r.id).forUpdate().first('trades')
            if (!jetzt || JSON.stringify(json(jetzt.trades)) !== r.gelesen) { verpasst.push(r.date); continue }
            await trx('trades').where('id', r.id).update({ trades: r.trades, executions: r.executions, blotter: r.blotter, pAndL: r.pAndL })
        }
    })
    if (verpasst.length) console.log(`Seit dem Lesen verändert, NICHT geschrieben (Lauf wiederholen): ${verpasst.join(', ')}`)
    console.log(`Geschrieben: ${neu.length - verpasst.length} Tageszeile(n). Rücknahme: node scripts/bitunix-altbestand.mjs --zurueck=${arg('ruecknahme')}`)
}
if (knex) await knex.destroy()
