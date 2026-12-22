/**
 * Selbsttest: Journal-Tag in der eingestellten Zeitzone und die Umstellung des Bestands
 * (Entscheid E2, Gegenaudit 14.1). Wegwerf-SQLite, kein Netz.
 *
 * Aufruf: node server/__selftest-journal-tag.mjs
 */
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc.js'
import timezone from 'dayjs/plugin/timezone.js'
dayjs.extend(utc); dayjs.extend(timezone)
import { journalTagVon, beginnVon, tagIn } from '../shared/journalTag.js'

const datei = path.join(os.tmpdir(), `at-journal-tag-${process.pid}.db`)
process.env.DB_FILE = datei
process.env.AT_DB_FILE = datei
const { initDb, getKnex } = await import('./database.js')
const { stelleJournalTageUm, nimmUmzugZurueck, umgestellt } = await import('./migrationen/journal-tag.js')

let ok = 0, fehl = 0
const p = (name, bed, zusatz = '') => {
    if (bed) { ok++; console.log(`  ✓ ${name}`) } else { fehl++; console.error(`  ✗ ${name}${zusatz ? ' — ' + zusatz : ''}`) }
}
const Z = 'Europe/Zurich', NY = 'America/New_York'
const s = (iso) => Date.parse(iso) / 1000

console.log('Rechnung')
p('Zürich 01.01. 00:15 gehört zum 1.1.', tagIn(s('2026-01-01T00:15:00+01:00') * 1000, Z) === '2026-01-01' && journalTagVon(s('2026-01-01T00:15:00+01:00') * 1000, Z) === s('2026-01-01T00:00:00+01:00'))
p('Zürich 02.01. 00:15 gehört nicht zum 1.1.', journalTagVon(s('2026-01-02T00:15:00+01:00') * 1000, Z) === s('2026-01-02T00:00:00+01:00'))
p('New York 01.01. 12:00 gehört zum 1.1.', journalTagVon(s('2026-01-01T12:00:00-05:00') * 1000, NY) === s('2026-01-01T00:00:00-05:00'))
let gleich = true, laengen = new Set()
for (const zone of [Z, NY, 'Asia/Tokyo', 'Asia/Kolkata', 'Australia/Sydney', 'UTC', 'Pacific/Auckland']) for (let i = 0; i < 800; i++) {
    const ms = Date.UTC(2025, 0, 1) + i * 86400000 + (i * 7919 % 86400) * 1000
    const a = journalTagVon(ms, zone), b = dayjs(ms).tz(zone).startOf('day').unix()
    // dayjs irrt an Umstelltagen: massgeblich ist, dass der Stempel 00:00 desselben Tages ist
    const uhr = dayjs.unix(a).tz(zone).format('YYYY-MM-DD HH:mm')
    if (uhr !== `${tagIn(ms, zone)} 00:00`) { gleich = false; console.error(zone, new Date(ms).toISOString(), uhr, b) }
    if (zone === Z) laengen.add((beginnVon(tagIn((a + 30 * 3600) * 1000, zone), zone) - a) / 3600)
}
p('Stempel ist immer 00:00 des Kalendertags, in sieben Zonen über 800 Tage', gleich)
p('Umstelltage haben 23 und 25 Stunden', laengen.has(23) && laengen.has(25), [...laengen].join())
p('Tag ohne Mitternacht (Beirut, 30.03.2025) beginnt am selben Datum', tagIn(beginnVon('2025-03-30', 'Asia/Beirut') * 1000, 'Asia/Beirut') === '2025-03-30')
p('kein Tagesstempel bleibt unberührt', umgestellt(s('2026-01-01T13:37:00Z'), '', Z) === null)

console.log('Umstellung')
try {
    await initDb()
    const k = getKnex()
    await k('settings').where('id', 1).update({ timeZone: Z })
    const U1 = s('2026-07-01T00:00:00Z'), U2 = s('2026-07-02T00:00:00Z'), U3 = s('2026-07-05T00:00:00Z')
    const D = (d) => s(`2026-07-0${d}T00:00:00+02:00`)
    const trade = (id, td, zu, netto, extra = {}) => ({ id, td, symbol: 'BTCUSDT', exitTime: zu, entryTime: (zu || td) - 600, grossProceeds: netto, netProceeds: netto, commission: 0, grossWinsCount: netto > 0 ? 1 : 0, grossLossCount: netto > 0 ? 0 : 1, netWinsCount: netto > 0 ? 1 : 0, netLossCount: netto > 0 ? 0 : 1, ...extra })
    const zeile = (dateUnix, broker, trades) => ({ dateUnix, date: new Date(dateUnix * 1000).toISOString().slice(0, 10), broker, trades: JSON.stringify(trades), executions: JSON.stringify(trades.map((t) => ({ ...t, trade: t.id }))), blotter: '[]', pAndL: JSON.stringify({ netProceeds: trades.reduce((a, t) => a + t.netProceeds, 0), trades: trades.length }) })
    const a = trade(`t${U1}_0_A`, U1, s('2026-07-01T10:00:00Z'), 10)
    const b = trade(`t${U1}_1_B`, U1, s('2026-07-01T22:30:00Z'), -4)                  // 00:30 am 2.7. in Zürich
    const c = trade(`t${U2}_0_C`, U2, s('2026-07-02T09:00:00Z'), 7)
    const allein = trade(`t${U3}_0_D`, U3, s('2026-07-05T23:00:00Z'), 3)                // ganze Zeile zieht um
    const ohne = trade(`t${U3}_0_alt`, U3, 0, 5, { exitTime: undefined, netWinsCount: undefined, symbol: 'SOLUSDT' })
    await k('trades').insert([zeile(U1, 'bitunix', [a, b]), zeile(U2, 'bitunix', [c]), zeile(U3, 'bitunix', [allein]), zeile(U3, 'bitget', [ohne]), zeile(U1, 'bitget', [])])
    await k('notes').insert([{ dateUnix: U1, tradeId: b.id, note: 'B' }, { dateUnix: U1, tradeId: '', note: 'Tag' }])
    await k('tags').insert([{ dateUnix: U1, tradeId: String(U1), tags: '["t1"]' }, { dateUnix: U1, tradeId: b.id, tags: '["t2"]' }])
    await k('satisfactions').insert({ dateUnix: U2, tradeId: '', satisfaction: 1 })
    await k('diaries').insert({ dateUnix: U1, diary: 'x' })
    await k('screenshots').insert([{ name: 'u', symbol: 'BTCUSDT', dateUnixDay: U3, dateUnix: U3 + 500 }, { name: 'n', symbol: 'ETHUSDT', dateUnixDay: U1 }, { name: 'cockpit', symbol: 'X', dateUnixDay: U1 + 777 }])
    const abzug = async () => JSON.stringify(await Promise.all(['trades', 'notes', 'tags', 'satisfactions', 'diaries', 'screenshots'].map((t) => k(t).orderBy('id').select('*'))))
    const vorher = await abzug()

    const r = await stelleJournalTageUm(k)
    const lies = async (broker, dateUnix) => { const z = await k('trades').where({ broker, dateUnix }).first(); return z && { ...z, trades: JSON.parse(z.trades), executions: JSON.parse(z.executions), pAndL: JSON.parse(z.pAndL), blotter: JSON.parse(z.blotter) } }
    const t1 = await lies('bitunix', D(1)), t2 = await lies('bitunix', D(2))
    p('1.7. behält A, B zieht auf den 2.7.', t1.trades.map((t) => t.id).join() === a.id && t2.trades.map((t) => t.id).sort().join() === [b.id, c.id].sort().join(), JSON.stringify(r))
    p('Summen beider Tage neu, Gesamtnetto gleich', t1.pAndL.netProceeds === 10 && t2.pAndL.netProceeds === 3 && t2.blotter[0].trades === 2)
    p('Stempel in Trades und Ausführungen', [...t2.trades, ...t2.executions].every((t) => t.td === D(2)) && t2.executions.length === 2)
    p('IDs bleiben', t2.trades.some((t) => t.id === `t${U1}_1_B`))
    const t6 = await lies('bitunix', D(6))
    p('Tag, dessen einziger Trade umzieht: neue Zeile am 6.7., alte weg, Datum stimmt', t6?.trades[0].id === allein.id && t6.date === '2026-07-06' && !(await lies('bitunix', D(5))))
    p('Trade ohne Schlusszeit bleibt an seinem Kalendertag', (await lies('bitget', D(5)))?.trades[0].id === ohne.id)
    const n = await k('notes').orderBy('id'), tg = await k('tags').orderBy('id')
    p('Notiz zieht mit ihrem Trade, Tagesnotiz bleibt am Tag', n[0].dateUnix === D(2) && n[1].dateUnix === D(1))
    p('Tages-Tag trägt den neuen Stempel als Kennung, Trade-Tag die alte ID', tg[0].tradeId === String(D(1)) && tg[0].dateUnix === D(1) && tg[1].tradeId === b.id && tg[1].dateUnix === D(2))
    const b2 = await k('screenshots').orderBy('id')
    p('Bild folgt dem umgezogenen Trade, fremder Zeitpunkt bleibt', b2[0].dateUnixDay === D(6) && b2[1].dateUnixDay === D(1) && b2[2].dateUnixDay === U1 + 777)
    p('Zufriedenheit und Tagebuch', (await k('satisfactions').first()).dateUnix === D(2) && (await k('diaries').first()).dateUnix === D(1))

    const fertig = await abzug()
    const r2 = await stelleJournalTageUm(k)
    p('zweiter Lauf ändert nichts und legt keinen Umzug an', r2.tage === 0 && r2.anhang === 0 && (await abzug()) === fertig && (await k('journal_umzug')).length === 1, JSON.stringify(r2))

    // Ein alter Codestand schreibt noch einen UTC-Tag → der nächste Start heilt ihn
    await k('trades').insert(zeile(U2, 'bitunix', [trade(`t${U2}_0_neu`, U2, s('2026-07-02T10:00:00Z'), 1)]))
    await stelleJournalTageUm(k)
    p('nachträglicher UTC-Tag geht in der bestehenden Zeile auf', (await k('trades').where({ dateUnix: U2 })).length === 0 && (await k('trades').where({ dateUnix: D(2), broker: 'bitunix' })).length === 1 && (await lies('bitunix', D(2))).pAndL.netProceeds === 4)

    await k('settings').where('id', 1).update({ timeZone: NY })
    await stelleJournalTageUm(k)
    const ny1 = await lies('bitunix', s('2026-07-01T00:00:00-04:00'))
    p('Zeitzonenwechsel nach New York: A und B wieder am 1.7.', ny1?.trades.length === 2 && ny1.pAndL.netProceeds === 6)
    p('… Tagesnotiz und Trade ohne Schlusszeit behalten ihren Kalendertag', (await k('notes').orderBy('id'))[1].dateUnix === s('2026-07-01T00:00:00-04:00') && !!(await lies('bitget', s('2026-07-05T00:00:00-04:00'))))

    await nimmUmzugZurueck(k); await nimmUmzugZurueck(k); await nimmUmzugZurueck(k)
    const nach = JSON.parse(await abzug()), soll = JSON.parse(vorher)
    const ohneTest = nach.map((t, i) => t.filter((z) => soll[i].some((x) => x.id === z.id)))
    // dazu nur die Zeile, die der Test nachträglich schrieb
    p('Rücknahme stellt jede Zeile bytegleich her', JSON.stringify(ohneTest) === JSON.stringify(soll) && nach[0].length === soll[0].length + 1, `${nach[0].length} Zeilen`)

    // Leerer Bestand und kaputte Zeile
    await k('trades').insert({ dateUnix: U1, date: '2026-07-01', broker: 'pionex', trades: '{kaputt', executions: '[]' })
    await k('settings').where('id', 1).update({ timeZone: Z })
    await stelleJournalTageUm(k)
    const kap = await k('trades').where('broker', 'pionex').first()
    p('Zeile mit unlesbaren Trades behält ihren Inhalt', kap.trades === '{kaputt' && kap.dateUnix === D(1))
} finally {
    try { await getKnex().destroy() } catch { /* egal */ }
    for (const e of ['', '-wal', '-shm']) fs.rmSync(datei + e, { force: true })
}
console.log(`\n${ok} bestanden, ${fehl} fehlgeschlagen`)
process.exit(fehl ? 1 : 0)
