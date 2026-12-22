/**
 * Journal-Tage auf die eingestellte Zeitzone stellen (Entscheid E2, Gegenaudit 14.1).
 *
 * `trades.dateUnix`, das Feld `td` in jedem Trade und die Tagesstempel von Notizen, Tags,
 * Zufriedenheit, Exkursionen, Tagebuch, Playbook und Bildern waren UTC-Mitternachten. Jetzt
 * sind sie die Mitternacht der Zone aus `settings.timeZone` (`shared/journalTag.js`).
 *
 * - Der Tag eines Trades kommt aus seiner Schlusszeit (`exitTime`); ohne sie bleibt der
 *   Kalendertag. Trades, die dadurch den Tag wechseln, ziehen in dessen Zeile um; die Summen
 *   beider Zeilen werden neu gebildet.
 * - Die Trade-IDs (`t<alter Stempel>_…`) bleiben, wie sie sind: an ihnen hängen Notizen,
 *   Tags, Bilder und KI-Gespräche. Der Stempel darin ist nur noch ein Name.
 * - Läuft bei jedem Start, nach einem Backup-Import und wenn die Zeitzone geändert wird.
 *   Idempotent: ein schon richtiger Bestand wird gelesen, nicht geschrieben.
 * - Alles in EINER Transaktion. Stimmen danach Zahl oder Netto der Trades je Börse nicht,
 *   wird nichts geschrieben.
 * - Der Stand davor liegt gepackt in `journal_umzug` (die letzten 3), zurück mit
 *   `node scripts/journal-tag-zurueck.mjs`.
 */
import { gzipSync, gunzipSync } from 'node:zlib'
import { zeitzoneAus } from '../../shared/zeitzone.js'
import { journalTagVon, beginnVon, tagIn } from '../../shared/journalTag.js'
import { tagesSummen } from '../../shared/coinM.js'
import { weitereSummen } from '../bitunix-altbestand.js'

const AUFGEHOBEN = 3
/** Tabellen, deren Zeilen an einem Trade oder an einem Tag hängen. */
const ANHANG = ['notes', 'tags', 'satisfactions', 'excursions']
const TAG_TABELLEN = ['diaries', 'playbooks']

/** Fehlende Zahlen eines alten Trades zählen in der Tagessumme 0 (am Trade selbst bleibt er, wie er ist). */
const SUMMENFELDER = ['grossProceeds', 'netProceeds', 'commission', 'grossWinsCount', 'grossLossCount', 'netWinsCount', 'netLossCount']
const mitZahlen = (t) => ({ ...t, ...Object.fromEntries(SUMMENFELDER.map((f) => [f, Number(t?.[f]) || 0])) })

const parse = (v, ersatz) => {
    if (v == null || v === '') return ersatz
    if (typeof v !== 'string') return v
    try { return JSON.parse(v) } catch { return undefined }
}

/**
 * Ein gespeicherter Tagesstempel → derselbe Kalendertag in der neuen Zone. Was weder eine
 * UTC-Mitternacht noch eine der alten Zone ist, ist kein Tagesstempel und bleibt (null).
 */
export function umgestellt(sek, alteZone, zone) {
    const s = Number(sek)
    if (!(s > 0)) return null
    if (s % 86400 === 0) return beginnVon(new Date(s * 1000).toISOString().slice(0, 10), zone)
    for (const z of [zone, alteZone]) {
        if (!z) continue
        const tag = tagIn(s * 1000, z)
        if (beginnVon(tag, z) === s) return beginnVon(tag, zone)
    }
    return null
}

/**
 * Tageszeilen umstellen (rein). `zeilen`: JSON-Felder geparst, eine mit unlesbaren Trades
 * (`undefined`) bleibt bis auf ihren Stempel, wie sie ist.
 *
 * @returns {{aendern: object[], anlegen: object[], loeschen: number[], tagJeTrade: Map<string, number>, umgezogen: number}}
 */
export function planeTage(zeilen, alteZone, zone) {
    const tagJeTrade = new Map()
    const jeBoerse = new Map()
    for (const z of zeilen) jeBoerse.set(z.broker || '', [...(jeBoerse.get(z.broker || '') || []), z])
    const aendern = [], anlegen = [], loeschen = []
    let umgezogen = 0

    for (const liste of jeBoerse.values()) {
        const ziel = new Map()      // neuer Stempel → { zeile (Original oder null), trades, executions, anders }
        const nimm = (tag) => {
            if (!ziel.has(tag)) ziel.set(tag, { tag, zeile: null, trades: [], executions: [], anders: false })
            return ziel.get(tag)
        }
        const zusammen = []         // alle bestehenden Zeilen; ein Umzug geht in die erste seines Tages
        for (const z of liste) {
            const tag = umgestellt(z.dateUnix, alteZone, zone) ?? Number(z.dateUnix)
            if (!Array.isArray(z.trades)) { if (tag !== Number(z.dateUnix)) aendern.push({ id: z.id, dateUnix: tag }); continue }
            // Zwei Zeilen, die schon vorher denselben Stempel trugen, bleiben zwei (Altbestand).
            // Führen erst jetzt zwei Stempel auf denselben Tag, wird daraus eine Zeile.
            const eigen = { tag, zeile: z, trades: [], executions: [], anders: false }
            const erste = ziel.get(tag)
            if (!erste) ziel.set(tag, eigen)
            else if (Number(erste.zeile.dateUnix) !== Number(z.dateUnix)) eigen.in = erste
            zusammen.push(eigen)
        }
        for (const e of [...zusammen]) {
            const z = e.zeile
            const tagVon = new Map()
            for (const t of z.trades) {
                const zeit = Number(t?.exitTime)
                const neu = zeit > 0 ? journalTagVon(zeit * 1000, zone) : umgestellt(t?.td, alteZone, zone) ?? e.tag
                if (t?.id != null) { tagVon.set(String(t.id), neu); tagJeTrade.set(String(t.id), neu) }
                const hin = neu === e.tag ? e.in || e : nimm(neu)
                hin.trades.push(Number(t?.td) === neu ? t : { ...t, td: neu })
                if (hin !== e) { umgezogen++; e.anders = true; hin.anders = true }
                else if (Number(t?.td) !== neu) e.stempel = true
            }
            for (const x of Array.isArray(z.executions) ? z.executions : []) {
                const neu = tagVon.get(String(x?.trade ?? x?.id)) ?? e.tag
                const hin = neu === e.tag ? e.in || e : nimm(neu)
                hin.executions.push(Number(x?.td) === neu ? x : { ...x, td: neu })
                if (Number(x?.td) !== neu) e.stempel = true
            }
        }
        for (const e of [...new Set([...zusammen, ...ziel.values()])]) {
            const z = e.zeile
            const datum = tagIn(e.tag * 1000, zone)
            if (z && !e.trades.length && z.trades.length) { loeschen.push(z.id); continue }
            if (z && !e.anders && !e.stempel && e.tag === Number(z.dateUnix)) continue
            const summen = e.anders ? tagesSummen(e.trades.map(mitZahlen)) : null
            const inhalt = {
                dateUnix: e.tag, date: datum, trades: e.trades, executions: e.executions,
                ...(summen ? { blotter: summen.blotter, pAndL: { ...weitereSummen(z?.pAndL, e.trades), ...summen.pAndL } } : {}),
            }
            if (z) aendern.push({ id: z.id, ...inhalt })
            else anlegen.push({ broker: liste[0].broker, openPositions: 0, ...inhalt })
        }
    }
    return { aendern, anlegen, loeschen, tagJeTrade, umgezogen }
}

const text = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v && typeof v === 'object' ? JSON.stringify(v) : v]))
function pruefsumme(zeilen) {
    const m = {}
    for (const z of zeilen) for (const t of Array.isArray(z.trades) ? z.trades : []) {
        const e = m[z.broker || ''] ||= { anzahl: 0, netto: 0 }
        e.anzahl++; e.netto += Number(t?.netProceeds) || 0
    }
    return m
}
const lies = async (trx) => (await trx('trades').select('id', 'dateUnix', 'date', 'broker', 'trades', 'executions', 'blotter', 'pAndL').orderBy('id'))
    .map((z) => ({ ...z, trades: parse(z.trades, []), executions: parse(z.executions, []), blotter: parse(z.blotter, []), pAndL: parse(z.pAndL, {}) }))

/** Bestand auf die Zone der Einstellungen stellen. Wirft bei einem Fehler, dann ist nichts geschrieben. */
export async function stelleJournalTageUm(knex, { jetzt = Date.now() } = {}) {
    return knex.transaction(async (trx) => {
        const kopf = trx('settings').where('id', 1).select('timeZone', 'journalTagZone').first()
        // Zwei Prozesse starten an derselben PostgreSQL: der zweite wartet und findet nichts mehr zu tun
        const s = knex.client.config.client === 'pg' ? await kopf.forUpdate() : await kopf
        const zone = zeitzoneAus(s?.timeZone), alteZone = s?.journalTagZone || ''
        const vorher = {}
        const merke = (tabelle, zeile) => { (vorher[tabelle] ||= []).push(zeile) }

        const zeilen = await lies(trx)
        const plan = planeTage(zeilen, alteZone, zone)
        const roh = new Map((plan.aendern.length || plan.loeschen.length ? await trx('trades').whereIn('id', [...plan.aendern.map((a) => a.id), ...plan.loeschen].slice(0, 30_000)).select('*') : []).map((r) => [r.id, r]))
        for (const { id, ...neu } of plan.aendern) { merke('trades', roh.get(id)); await trx('trades').where('id', id).update(text(neu)) }
        for (const id of plan.loeschen) { merke('trades', roh.get(id)); await trx('trades').where('id', id).del() }
        const angelegt = []
        for (const neu of plan.anlegen) {
            const r = await trx('trades').insert(text(neu)).returning('id')
            angelegt.push(typeof r[0] === 'object' ? r[0].id : r[0])
        }

        let anhang = 0
        for (const tabelle of ANHANG) {
            for (const z of await trx(tabelle).select('id', 'dateUnix', 'tradeId')) {
                const id = z.tradeId == null ? '' : String(z.tradeId)
                // Tages-Zeile (`tradeId` leer oder der Stempel selbst) oder Zeile eines Trades
                const tagesZeile = id === '' || id === String(z.dateUnix)
                const neu = (tagesZeile ? null : plan.tagJeTrade.get(id)) ?? umgestellt(z.dateUnix, alteZone, zone)
                if (neu == null || neu === Number(z.dateUnix)) continue
                merke(tabelle, { id: z.id, dateUnix: z.dateUnix, tradeId: z.tradeId })
                await trx(tabelle).where('id', z.id).update({ dateUnix: neu, ...(tagesZeile && id !== '' ? { tradeId: String(neu) } : {}) })
                anhang++
            }
        }
        for (const tabelle of TAG_TABELLEN) {
            for (const z of await trx(tabelle).select('id', 'dateUnix')) {
                const neu = umgestellt(z.dateUnix, alteZone, zone)
                if (neu == null || neu === Number(z.dateUnix)) continue
                merke(tabelle, z)
                await trx(tabelle).where('id', z.id).update({ dateUnix: neu })
                anhang++
            }
        }
        // Bilder hängen über Tag und Symbol am Trade: zog dieser um, zieht das Bild mit
        const zuege = new Map()
        for (const z of zeilen) for (const t of Array.isArray(z.trades) ? z.trades : []) {
            const neu = plan.tagJeTrade.get(String(t?.id))
            if (neu == null) continue
            const k = `${z.dateUnix}|${t.symbol}`
            zuege.set(k, zuege.has(k) && zuege.get(k) !== neu ? null : neu)
        }
        for (const z of await trx('screenshots').select('id', 'dateUnixDay', 'symbol')) {
            const neu = zuege.get(`${z.dateUnixDay}|${z.symbol}`) ?? umgestellt(z.dateUnixDay, alteZone, zone)
            if (neu == null || neu === Number(z.dateUnixDay)) continue
            merke('screenshots', { id: z.id, dateUnixDay: z.dateUnixDay })
            await trx('screenshots').where('id', z.id).update({ dateUnixDay: neu })
            anhang++
        }

        const a = pruefsumme(zeilen), b = pruefsumme(await lies(trx))
        for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
            if (a[k]?.anzahl !== b[k]?.anzahl || Math.abs((a[k]?.netto || 0) - (b[k]?.netto || 0)) > 1e-6) throw new Error(`Prüfsumme ${k || 'ohne Börse'}: ${JSON.stringify(a[k])} → ${JSON.stringify(b[k])}`)
        }
        const bericht = { von: alteZone || 'UTC', nach: zone, tage: plan.aendern.length + plan.anlegen.length + plan.loeschen.length, umgezogen: plan.umgezogen, angelegt, geloescht: plan.loeschen.length, anhang }
        if (Object.keys(vorher).length || angelegt.length) {
            await trx('journal_umzug').insert({ zeit: jetzt, bericht: JSON.stringify(bericht), vorher: gzipSync(JSON.stringify(vorher)).toString('base64') })
            const alt = await trx('journal_umzug').orderBy('id', 'desc').select('id')
            if (alt.length > AUFGEHOBEN) await trx('journal_umzug').whereIn('id', alt.slice(AUFGEHOBEN).map((x) => x.id)).del()
        }
        if (alteZone !== zone) await trx('settings').where('id', 1).update({ journalTagZone: zone })
        return bericht
    })
}

/** Letzten Umzug zurücknehmen (für `scripts/journal-tag-zurueck.mjs`). Danach nur mit älterem Code starten. */
export async function nimmUmzugZurueck(knex) {
    return knex.transaction(async (trx) => {
        const u = await trx('journal_umzug').orderBy('id', 'desc').first()
        if (!u) return null
        const bericht = JSON.parse(u.bericht), vorher = JSON.parse(gunzipSync(Buffer.from(u.vorher, 'base64')).toString())
        if (bericht.angelegt.length) await trx('trades').whereIn('id', bericht.angelegt).del()
        for (const [tabelle, zeilen] of Object.entries(vorher)) for (const { id, ...rest } of zeilen) {
            const n = await trx(tabelle).where('id', id).update(rest)
            if (!n && tabelle === 'trades') await trx('trades').insert({ id, ...rest })
        }
        await trx('settings').where('id', 1).update({ journalTagZone: bericht.von === 'UTC' ? '' : bericht.von })
        await trx('journal_umzug').where('id', u.id).del()
        return bericht
    })
}

/** Beim Start. Ein Fehler hält den Start nicht auf: der Bestand bleibt dann, wie er war. */
export async function migriereJournalTage(knex, addColumnIfNotExists) {
    await addColumnIfNotExists('settings', 'journalTagZone', (t) => t.text('journalTagZone').defaultTo(''))
    if (!(await knex.schema.hasTable('journal_umzug'))) {
        await knex.schema.createTable('journal_umzug', (t) => {
            t.increments('id').primary()
            t.bigInteger('zeit')
            t.text('bericht')
            t.text('vorher', 'longtext')
        })
    }
    try {
        const b = await stelleJournalTageUm(knex)
        if (b.tage || b.anhang) console.log(` -> Journal-Tage auf ${b.nach} gestellt: ${b.tage} Tageszeile(n), ${b.umgezogen} Trade(s) mit neuem Tag, ${b.anhang} Notiz-/Tag-/Bildzeile(n)`)
    } catch (e) {
        console.error(` -> [db] Journal-Tage nicht umgestellt, Bestand unverändert: ${e.message}`)
    }
}
