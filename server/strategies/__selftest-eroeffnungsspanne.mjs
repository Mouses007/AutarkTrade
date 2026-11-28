/**
 * Selbsttest der Eröffnungsspanne (Opening Range) und ihrer Vorlage — ohne Netz, ohne Datenbank.
 *
 *   node server/strategies/__selftest-eroeffnungsspanne.mjs
 *
 * Geprüft wird an erfundenen 5-Minuten-Kerzen echter Kalendertage: Montag 19.10.2026
 * (Sommerzeit, 09:30 New York = 13:30 UTC), Montag 16.11.2026 (Winterzeit, 14:30 UTC),
 * Freitag 27.11.2026 (verkürzt, Schluss 13:00) und Samstag 21.11.2026.
 */
import { eroeffnungsSpanne } from './indicators.js'
import { detectMitRegeln, sichtBedarfKerzen, BAUSTEINE } from './rule-engine.js'
import { pruefeRegeln } from './rule-validate.js'
import { VORLAGEN } from './rule-templates.js'
import { createPosition, stepCandle } from '../fill-simulator.js'
import { schlussKerze } from '../../shared/aktien-sitzung.js'
import { regelnAlsSaetze } from './rule-text.js'

let bestanden = 0, fehlgeschlagen = 0
function check(name, ok, detail) {
    if (ok) { bestanden++; console.log(`  \x1b[32m✓\x1b[0m ${name}`) }
    else { fehlgeschlagen++; console.log(`  \x1b[31m✗\x1b[0m ${name}${detail !== undefined ? ` — ${detail}` : ''}`) }
}

const MIN = 60000
/** Kerzen ab `start` (UTC) im Abstand `tf` Minuten; `form(i)` liefert [o, h, l, c]. */
function kerzen(start, anzahl, form, tf = 5) {
    const t0 = Date.parse(start)
    return Array.from({ length: anzahl }, (_, i) => {
        const [o, h, l, c] = form(i)
        return { t: t0 + i * tf * MIN, o, h, l, c, v: 100, closeTime: t0 + (i + 1) * tf * MIN - 1 }
    })
}
const flach = () => [100, 100.5, 99.5, 100]
const idx = (ks, zeit) => ks.findIndex((k) => k.t === Date.parse(zeit))

console.log('\nEröffnungsspanne — Selbsttest\n')
console.log('Die Linie')
{
    // 19.10.2026 ab 12:00 UTC (08:00 NY) bis 22:00 UTC: 120 Kerzen zu 5 Minuten
    const ks = kerzen('2026-10-19T12:00:00Z', 120, flach)
    const auf = idx(ks, '2026-10-19T13:30:00Z')            // 09:30 NY
    ks[auf] = { ...ks[auf], h: 102, l: 99 }
    ks[auf + 1] = { ...ks[auf + 1], h: 103, l: 99.5 }
    ks[auf + 2] = { ...ks[auf + 2], h: 101, l: 98 }
    ks[auf + 3] = { ...ks[auf + 3], h: 110, l: 90 }        // nach der Spanne: zählt nicht mehr
    const sp = eroeffnungsSpanne(ks, { minuten: 15 })
    check('vor der Eröffnung keine Linie', sp.hoch.slice(0, auf).every((v) => v === null))
    check('während die Spanne entsteht keine Linie (09:30, 09:35)', sp.hoch[auf] === null && sp.hoch[auf + 1] === null)
    check('ab der abschliessenden Kerze (09:40): Hoch 103, Tief 98, Mitte 100.5',
        sp.hoch[auf + 2] === 103 && sp.tief[auf + 2] === 98 && sp.mitte[auf + 2] === 100.5, `${sp.hoch[auf + 2]}/${sp.tief[auf + 2]}`)
    check('spätere Kerzen ändern die Spanne nicht', sp.hoch[auf + 3] === 103 && sp.tief[auf + 30] === 98)
    const schluss = idx(ks, '2026-10-19T20:00:00Z')        // 16:00 NY
    check('letzte Kerze der Sitzung (15:55) hat die Linie, ab 16:00 keine', sp.hoch[schluss - 1] === 103 && sp.hoch[schluss] === null && sp.hoch[schluss + 5] === null)
    check('kein Blick nach vorn: ein gekürzter Ausschnitt gibt dieselben Werte',
        JSON.stringify(eroeffnungsSpanne(ks.slice(0, auf + 10), { minuten: 15 }).hoch) === JSON.stringify(sp.hoch.slice(0, auf + 10)))
    const sp30 = eroeffnungsSpanne(ks, { minuten: 30 })
    check('30 Minuten: Linie erst ab 09:55, die grosse Kerze zählt dann mit', sp30.hoch[auf + 4] === null && sp30.hoch[auf + 5] === 110 && sp30.tief[auf + 5] === 90)
    check('Kerze länger als die Spanne (15m bei 5 Minuten): keine Linie',
        eroeffnungsSpanne(kerzen('2026-10-19T12:00:00Z', 40, flach, 15), { minuten: 5 }).hoch.every((v) => v === null))
    check('15m bei 15 Minuten: Linie ab der Eröffnungskerze selbst',
        (() => { const k15 = kerzen('2026-10-19T12:00:00Z', 40, flach, 15); return eroeffnungsSpanne(k15, { minuten: 15 }).hoch[idx(k15, '2026-10-19T13:30:00Z')] === 100.5 })())
    check('Ausschnitt beginnt nach der Eröffnung: an dem Tag keine Linie',
        eroeffnungsSpanne(ks.slice(auf + 1), { minuten: 15 }).hoch.every((v) => v === null))
    check('leere Reihe und eine einzelne Kerze brechen nicht', eroeffnungsSpanne([], {}).hoch.length === 0 && eroeffnungsSpanne(ks.slice(0, 1), {}).hoch[0] === null)
}
{
    const winter = kerzen('2026-11-16T13:00:00Z', 60, flach)
    const sp = eroeffnungsSpanne(winter, { minuten: 15 })
    check('Winterzeit: Eröffnung 14:30 UTC, Linie ab 14:40', sp.hoch[idx(winter, '2026-11-16T14:35:00Z')] === null && sp.hoch[idx(winter, '2026-11-16T14:40:00Z')] === 100.5)
    const samstag = kerzen('2026-11-21T13:00:00Z', 60, flach)
    check('Samstag: keine Linie', eroeffnungsSpanne(samstag, { minuten: 15 }).hoch.every((v) => v === null))
    const kurz = kerzen('2026-11-27T14:00:00Z', 80, flach)
    const spK = eroeffnungsSpanne(kurz, { minuten: 15 })
    check('verkürzter Tag (27.11.): Linie bis 12:55, ab 13:00 New York keine',
        spK.hoch[idx(kurz, '2026-11-27T17:55:00Z')] === 100.5 && spK.hoch[idx(kurz, '2026-11-27T18:00:00Z')] === null)
}

console.log('Die Vorlage')
{
    const v = VORLAGEN.find((x) => x.key === 'eroeffnungsspanne')
    check('Vorlage ist da', !!v)
    check('Bausteine orHoch/orTief/orMitte sind angemeldet', ['orHoch', 'orTief', 'orMitte'].every((b) => BAUSTEINE.indikatoren.includes(b)))
    const pr = pruefeRegeln({ id: 'orb_test', name: 'ORB', ...v.rules })
    check('Vorlage besteht die Prüfung', pr.ok, (pr.fehler || []).join(' | '))
    const regeln = pr.regeln
    check('Sichtfenster reicht bis zur Eröffnung des Tages (5m: mindestens 288 Kerzen)', sichtBedarfKerzen(regeln, 5 * MIN, { spanne: 15 }, { aktie: true }) >= 288)

    // Zwei Tage vorher beginnen, damit die Aufwärmphase erfüllt ist; Ausbruch am 19.10. um 09:50
    const ks = kerzen('2026-10-18T12:00:00Z', 420, flach)
    const auf = idx(ks, '2026-10-19T13:30:00Z')
    ks[auf] = { ...ks[auf], h: 102, l: 98 }                                 // Spanne 98 bis 102, Mitte 100
    ks[auf + 4] = { ...ks[auf + 4], o: 100, h: 103.2, l: 100, c: 103 }      // 09:50 schliesst über 102
    for (let i = auf + 5; i < ks.length; i++) ks[i] = { ...ks[i], o: 103, h: 103.4, l: 102.6, c: 103 }
    const params = { spanne: 15, ziel: 1, stopPuffer: 0, maxHoldCandles: 72 }
    const bis = auf + 5
    const lauf = detectMitRegeln(regeln, { candles: ks.slice(0, bis), params, openSetups: [], knownSetupKeys: [], aktie: true })
    const offen = lauf.setups.map((s, i) => ({ ...s, id: i + 1 }))
    const zweit = detectMitRegeln(regeln, { candles: ks.slice(0, bis + 1), params, openSetups: offen, knownSetupKeys: [], aktie: true })
    const ev = [...lauf.events, ...zweit.events].find((e) => e.status === 'triggered')
    check('genau ein Setup, an der Ausbruchskerze 09:50', lauf.setups.length === 1 && lauf.setups[0].obCandleTime === ks[auf + 4].t, `setups=${lauf.setups.length}`)
    check('Einstieg zur Eröffnung der Folgekerze 09:55 (103)', ev && ev.entry === 103 && ev.candleTime === ks[auf + 5].t && ev.entryAtOpen === true, JSON.stringify(ev))
    check('Stop in der Mitte der Spanne (100), Ziel 1R (106)', ev && ev.stopLoss === 100 && Math.abs(ev.takeProfit - 106) < 1e-9, ev && `${ev.stopLoss}/${ev.takeProfit}`)

    const ohne = detectMitRegeln(regeln, { candles: kerzen('2026-10-18T12:00:00Z', 420, flach), params, openSetups: [], knownSetupKeys: [], aktie: true })
    check('ohne Schluss über dem Hoch kein Setup', ohne.setups.length === 0)
    // Derselbe Kursverlauf, aber am Samstag: keine Spanne, kein Signal
    const sa = kerzen('2026-10-23T12:00:00Z', 420, flach)
    const saAuf = idx(sa, '2026-10-24T13:30:00Z')
    sa[saAuf] = { ...sa[saAuf], h: 102, l: 98 }
    sa[saAuf + 4] = { ...sa[saAuf + 4], h: 103.2, c: 103 }
    check('am Samstag kein Setup trotz gleichem Verlauf',
        detectMitRegeln(regeln, { candles: sa.slice(0, saAuf + 5), params, openSetups: [], knownSetupKeys: [], aktie: true }).setups.length === 0)
}

console.log('Ausstieg zum Börsenschluss')
{
    const T = (z) => Date.parse(z), F = 5 * MIN
    // Montag 19.10.2026 (Sommerzeit): Schluss 16:00 NY = 20:00 UTC
    check('15:55 ist die Schlusskerze, 15:50 nicht', schlussKerze(T('2026-10-19T19:55:00Z'), F, T('2026-10-19T14:00:00Z')) && !schlussKerze(T('2026-10-19T19:50:00Z'), F, T('2026-10-19T14:00:00Z')))
    check('verkürzter Tag 27.11.: 12:55 New York ist die Schlusskerze', schlussKerze(T('2026-11-27T17:55:00Z'), F, T('2026-11-27T15:00:00Z')))
    check('1h-Kerze 15:00 bis 16:00 ist die Schlusskerze', schlussKerze(T('2026-10-19T19:00:00Z'), 60 * MIN, T('2026-10-19T14:00:00Z')))
    check('Tageskerze nie', !schlussKerze(T('2026-10-19T00:00:00Z'), 1440 * MIN, T('2026-10-16T14:00:00Z')))
    check('Lücke: fehlt 15:55, schliesst die erste Kerze danach (Einstieg regulär)', schlussKerze(T('2026-10-19T20:00:00Z'), F, T('2026-10-19T14:00:00Z')))
    check('nachbörslicher Einstieg: nachbörslich kein Schluss, erst am nächsten Handelstag',
        !schlussKerze(T('2026-10-19T20:30:00Z'), F, T('2026-10-19T20:05:00Z')) && schlussKerze(T('2026-10-20T19:55:00Z'), F, T('2026-10-19T20:05:00Z')))

    const neu = (zeit) => createPosition({ setup: { direction: 'long', stopLoss: 95, takeProfit: 110 }, qty: 1, entryPrice: 100, entryTime: T(zeit), leverage: 1, costs: {} })
    const kz = (zeit, o, h, l, c) => ({ t: T(zeit), o, h, l, c, v: 1 })
    const an = { sitzungsSchluss: true, kerzeMs: F }
    const mitte = stepCandle(neu('2026-10-19T14:00:00Z'), kz('2026-10-19T15:00:00Z', 100, 101, 99, 100.5), an)
    check('mitten in der Sitzung bleibt die Position offen', mitte.exit === null)
    const ende = stepCandle(neu('2026-10-19T14:00:00Z'), kz('2026-10-19T19:55:00Z', 100, 102, 99, 101.5), an)
    check('Schlusskerze: Ausstieg zum Schlusskurs 101.5, Grund session_close, Zeit 16:00',
        ende.exit && ende.exit.price === 101.5 && ende.exit.reason === 'session_close' && ende.exit.time === T('2026-10-19T20:00:00Z'), JSON.stringify(ende.exit))
    const stop = stepCandle(neu('2026-10-19T14:00:00Z'), kz('2026-10-19T19:55:00Z', 100, 101, 94, 99), an)
    check('Stop in der Schlusskerze hat Vorrang', stop.exit && stop.exit.reason === 'sl' && stop.exit.price === 95)
    const ziel = stepCandle(neu('2026-10-19T14:00:00Z'), kz('2026-10-19T19:55:00Z', 100, 111, 99, 105), an)
    check('Ziel in der Schlusskerze hat Vorrang', ziel.exit && ziel.exit.reason === 'tp' && ziel.exit.price === 110)
    const aus = stepCandle(neu('2026-10-19T14:00:00Z'), kz('2026-10-19T19:55:00Z', 100, 102, 99, 101.5), { kerzeMs: F })
    check('ohne Schalter (Coins, alte Strategien) kein Ausstieg', aus.exit === null)

    const v = VORLAGEN.find((x) => x.key === 'eroeffnungsspanne')
    const pr = pruefeRegeln({ id: 'orb_test', name: 'ORB', ...v.rules })
    check('Vorlage trägt den Schalter durch die Prüfung', pr.ok && pr.regeln.exitAtSessionClose === true)
    check('der Klartext nennt den Börsenschluss', JSON.stringify(regelnAlsSaetze(pr.regeln)).includes('Schluss der regulären US-Sitzung'))
    const ohne = pruefeRegeln({ id: 'orb_test', name: 'ORB', ...v.rules, exitAtSessionClose: undefined })
    check('fehlt der Schalter, ist er aus', ohne.ok && ohne.regeln.exitAtSessionClose === false)
}

console.log(`\n${bestanden} bestanden, ${fehlgeschlagen} fehlgeschlagen`)
process.exit(fehlgeschlagen ? 1 : 0)
