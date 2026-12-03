/**
 * Selbsttest der Indikator-Alarme (`chart-alarm-indikator.js`).
 *
 *   node server/__selftest-chart-alarm-indikator.mjs
 *
 * Auf echten Kerzen (ETHUSDT 1h): jedes Überqueren der RSI-Linien, jedes Kreuz
 * der MACD-Linien und jede Divergenz, die der Chart über die ganze Reihe zeigt,
 * muss der Alarm melden, wenn die Kerze die jüngste geschlossene ist — und neben
 * jeder Auslösung ein Fall, der NICHT auslösen darf (eine Kerze früher, dieselbe
 * Kerze zweimal, falsche Richtung, laufende Kerze, zu spät, vor der Anlage).
 */
import fs from 'node:fs'
import { rsi, macd } from '../shared/indicators.js'
import { divergenzen } from '../shared/divergenzen.js'
import {
    pruefeIndikator, indikatorEreignisse, indikatorParams, passtEreignis, indikatorText, ereignisText,
    INDIKATOR_KERZEN, INDIKATOR_MIN_KERZEN, DIV_L,
} from './chart-alarm-indikator.js'
import { TF_MS, VERZUG_MS, MAX_VERSPAETUNG_MS } from './chart-alarm-momentum.js'

let bestanden = 0
let fehlgeschlagen = 0
function check(name, ok, detail) {
    if (ok) { bestanden++; console.log(`  \x1b[32m✓\x1b[0m ${name}`) }
    else { fehlgeschlagen++; console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${detail}` : ''}`) }
}

const kerzen = JSON.parse(fs.readFileSync(new URL('../shared/fixtures/ethusdt-1h-2026-09-01_10-18.json', import.meta.url)))
    .kerzen.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
const MS = TF_MS['1h']
const n = kerzen.length
/** Die Börse kennt die Zukunft nicht: Kerzen bis i, Uhr kurz nach ihrem Schluss. */
const bis = (i) => kerzen.slice(Math.max(0, i + 1 - INDIKATOR_KERZEN), i + 1)
const nach = (i, plus = VERZUG_MS) => kerzen[i].t + MS + plus
const pruefe = (bedingung, i, mehr = {}) => pruefeIndikator({ bedingung, tf: '1h', kerzen: { '1h': bis(i) }, jetzt: nach(i), ...mehr })
// Erst ab hier vergleichen: davor ist der RSI/EMA des Ausschnitts noch nicht eingeschwungen
const AB = 300

console.log('\nRSI: Überqueren der Linien')
{
    const w = rsi(kerzen, 14)
    const unter = [], ueber = []
    for (let i = AB; i < n; i++) {
        if (w[i - 1] >= 30 && w[i] < 30) unter.push(i)
        if (w[i - 1] <= 70 && w[i] > 70) ueber.push(i)
    }
    check('Fixture: der RSI überquert beide Linien mehrfach', unter.length >= 3 && ueber.length >= 3, `${unter.length} unter 30, ${ueber.length} über 70`)
    const okU = unter.filter((i) => { const e = pruefe({ indikator: 'rsi', ereignis: 'zone', richtung: 'long' }, i); return e.ausloesen && e.ereignisse[0].seite === 'long' && e.ereignisse[0].grenze === 30 })
    check('jedes Fallen unter 30 löst aus (Seite long)', okU.length === unter.length, `${okU.length}/${unter.length}`)
    const okO = ueber.filter((i) => pruefe({ indikator: 'rsi', ereignis: 'zone', richtung: 'short' }, i).ausloesen)
    check('jedes Steigen über 70 löst aus (Seite short)', okO.length === ueber.length, `${okO.length}/${ueber.length}`)
    const i0 = unter[0]
    check('falsche Richtung löst nicht aus', pruefe({ indikator: 'rsi', ereignis: 'zone', richtung: 'short' }, i0).ausloesen === false)
    check('Kerze danach (RSI bleibt unten oder steigt): kein zweites Mal', !(w[i0 + 1] < 30) || pruefe({ indikator: 'rsi', ereignis: 'zone' }, i0 + 1).ausloesen === false)
    // Solange der RSI unter 30 BLEIBT, meldet nichts — nur das Überqueren zählt
    const bleibt = []
    for (let i = AB; i < n; i++) if (w[i - 1] < 30 && w[i] < 30) bleibt.push(i)
    check('unter 30 bleiben ist kein Ereignis', bleibt.length > 0 && bleibt.every((i) => !pruefe({ indikator: 'rsi', ereignis: 'zone', richtung: 'long' }, i).ausloesen), String(bleibt.length))
    // Eigene Linien: 25 statt 30 meldet seltener, und nie dort, wo nur 30 gekreuzt wurde
    const unter25 = []
    for (let i = AB; i < n; i++) if (w[i - 1] >= 25 && w[i] < 25) unter25.push(i)
    const ok25 = unter25.filter((i) => pruefe({ indikator: 'rsi', ereignis: 'zone', richtung: 'long', params: { unten: 25 } }, i).ausloesen)
    check('eigene untere Linie (25) gilt', ok25.length === unter25.length && unter25.length < unter.length + 1, `${ok25.length}/${unter25.length}`)
    check('selbe Kerze zweimal: nur einmal', pruefe({ indikator: 'rsi', ereignis: 'zone' }, i0, { gemeldetBis: kerzen[i0].t }).grund === 'schonGemeldet')
    check('laufende Kerze zählt nicht', pruefeIndikator({ bedingung: { indikator: 'rsi', ereignis: 'zone' }, tf: '1h', kerzen: { '1h': bis(i0) }, jetzt: kerzen[i0].t + MS - 1000 }).ausloesen === false)
    check('zu spät (Server war aus) wird nicht nachgemeldet', pruefe({ indikator: 'rsi', ereignis: 'zone' }, i0, { jetzt: nach(i0, MAX_VERSPAETUNG_MS + 60_000) }).ausloesen !== true)
    check('Kerze vor der Anlage des Alarms meldet nicht', pruefe({ indikator: 'rsi', ereignis: 'zone' }, i0, { abMs: nach(i0) + 1 }).grund === 'vorAnlage')
}

console.log('\nMACD: Kreuz mit der Signallinie und der Nulllinie')
{
    const hist = macd(kerzen, { line: 'hist' })
    const linie = macd(kerzen, { line: 'macd' })
    const hoch = [], runter = [], nullHoch = []
    for (let i = AB; i < n; i++) {
        if (hist[i - 1] <= 0 && hist[i] > 0) hoch.push(i)
        if (hist[i - 1] >= 0 && hist[i] < 0) runter.push(i)
        if (linie[i - 1] <= 0 && linie[i] > 0) nullHoch.push(i)
    }
    check('Fixture: Kreuze in beide Richtungen', hoch.length >= 5 && runter.length >= 5, `${hoch.length} hoch, ${runter.length} runter`)
    const okH = hoch.filter((i) => pruefe({ indikator: 'macd', ereignis: 'kreuz', richtung: 'long' }, i).ausloesen)
    const okR = runter.filter((i) => pruefe({ indikator: 'macd', ereignis: 'kreuz', richtung: 'short' }, i).ausloesen)
    check('jedes Kreuz nach oben löst aus', okH.length === hoch.length, `${okH.length}/${hoch.length}`)
    check('jedes Kreuz nach unten löst aus', okR.length === runter.length, `${okR.length}/${runter.length}`)
    check('Kreuz nach oben ist kein Short-Signal', pruefe({ indikator: 'macd', ereignis: 'kreuz', richtung: 'short' }, hoch[0]).ausloesen === false)
    check('eine Kerze vor dem Kreuz: nichts', pruefe({ indikator: 'macd', ereignis: 'kreuz', richtung: 'long' }, hoch[0] - 1).ausloesen === false)
    const okN = nullHoch.filter((i) => pruefe({ indikator: 'macd', ereignis: 'null', richtung: 'long' }, i).ausloesen)
    check('Nulllinie nach oben gekreuzt löst aus', nullHoch.length > 0 && okN.length === nullHoch.length, `${okN.length}/${nullHoch.length}`)
    check('ein Signalkreuz ist kein Nulllinien-Ereignis', hoch.filter((i) => !nullHoch.includes(i)).every((i) => !pruefe({ indikator: 'macd', ereignis: 'null' }, i).ausloesen))
}

console.log('\nDivergenzen: genau auf der Bestätigungskerze')
{
    // Was der Chart in dem Moment zeigt: die Divergenzen des Ausschnitts bis Kerze i
    let gemeldet = 0, erwartet = 0, zuFrueh = 0
    for (let i = AB; i < n; i++) {
        const ausschnitt = bis(i)
        const neu = divergenzen(ausschnitt, rsi(ausschnitt, 14), { arten: ['regulaer'] }).filter((d) => d.i2 === ausschnitt.length - 1 - DIV_L)
        if (!neu.length) continue
        erwartet++
        const e = pruefe({ indikator: 'rsi', ereignis: 'divergenz' }, i)
        if (e.ausloesen && e.ereignisse.length === neu.length && e.ereignisse[0].seite === (neu[0].art === 'bullisch' ? 'long' : 'short')) gemeldet++
        // Eine Kerze früher ist der zweite Pivot noch nicht bestätigt
        if ((indikatorEreignisse(bis(i - 1), 'rsi').filter((x) => x.typ === 'divergenz')).some((x) => x.wert === neu[0].v2)) zuFrueh++
    }
    check('jede RSI-Divergenz des Charts wird gemeldet', erwartet >= 3 && gemeldet === erwartet, `${gemeldet}/${erwartet}`)
    check('keine Divergenz vor ihrer Bestätigung (kein Blick voraus)', zuFrueh === 0, String(zuFrueh))
    let mErw = 0, mOk = 0
    for (let i = AB; i < n; i++) {
        const a = bis(i)
        const neu = divergenzen(a, macd(a, { line: 'macd' }), { arten: ['regulaer'], minDiffRel: 0.05 }).filter((d) => d.i2 === a.length - 1 - DIV_L)
        if (!neu.length) continue
        mErw++
        if (pruefe({ indikator: 'macd', ereignis: 'divergenz' }, i).ausloesen) mOk++
    }
    check('jede MACD-Divergenz des Charts wird gemeldet', mErw >= 1 && mOk === mErw, `${mOk}/${mErw}`)
    check('eine Divergenz ist kein Zonen-Ereignis', passtEreignis({ indikator: 'rsi', ereignis: 'zone' }, { typ: 'divergenz', seite: 'long' }) === false)
}

console.log('\nEingabe und Text')
{
    check('Vorgaben werden nicht gespeichert', JSON.stringify(indikatorParams('rsi', { laenge: 14, oben: 70, unten: 30 })) === '{}')
    check('Grenzen: Länge ganzzahlig und ≥ 1, Linien in ihren Hälften', JSON.stringify(indikatorParams('rsi', { laenge: 9.6, oben: 20, unten: 90 })) === JSON.stringify({ laenge: 10, oben: 50, unten: 50 }))
    check('unbekannte Felder fallen weg', JSON.stringify(indikatorParams('macd', { schnell: 8, boese: 1, divBasis: 'hist' })) === JSON.stringify({ schnell: 8, divBasis: 'hist' }))
    check('unbekannter Indikator: nichts', pruefeIndikator({ bedingung: { indikator: 'stoch' }, tf: '1h', kerzen: { '1h': bis(400) }, jetzt: nach(400) }).grund === 'indikator')
    check('zu wenige Kerzen: nichts', pruefeIndikator({ bedingung: { indikator: 'rsi' }, tf: '1h', kerzen: { '1h': kerzen.slice(0, INDIKATOR_MIN_KERZEN - 1) }, jetzt: kerzen[INDIKATOR_MIN_KERZEN - 2].t + MS + VERZUG_MS }).grund === 'zuWenigKerzen')
    check('Text Zone', ereignisText({ typ: 'zone', seite: 'long', wert: 28.44, grenze: 30 }) === 'fällt unter 30 (28.4)')
    check('Text Kreuz', ereignisText({ typ: 'kreuz', seite: 'short' }) === 'kreuzt die Signallinie nach unten')
    check('Text Divergenz', ereignisText({ typ: 'divergenz', seite: 'long', art: 'versteckt' }) === 'versteckte bullische Divergenz')
    const t1 = indikatorText({ bedingung: { indikator: 'macd' }, notiz: 'Einstieg prüfen' }, [{ symbol: 'ETHUSDT', markt: 'futures', tf: '4h', ereignisse: [{ typ: 'kreuz', seite: 'long' }], preis: 1700 }])
    check('Titel nennt Indikator, Symbol, Zeiteinheit und Ereignis', t1.titel === 'MACD ETHUSDT 4 Std: kreuzt die Signallinie nach oben' && t1.text.endsWith('Einstieg prüfen'), JSON.stringify(t1))
}

console.log('\nTrendwächter, Profilverschiebung, Zonenradar: Alarm = Chart-Indikator')
{
    const { trendWaechter } = await import('../shared/indicators.js')
    const { profilverschiebung } = await import('../shared/profilverschiebung.js')
    const { zonenradar } = await import('../shared/zonenradar.js')
    // Der Alarm sieht nur INDIKATOR_KERZEN Kerzen bis i; der Chart rechnet über alles bis i.
    // Verglichen wird ab AB, wo beide eingeschwungen sind.
    const tw = trendWaechter(kerzen, { period: 10, mult: 3 })
    const kipp = []
    for (let i = AB; i < n; i++) if (tw.wechsel[i]) kipp.push(i)
    check('Fixture: der Trendwächter kippt mehrfach', kipp.length >= 4, String(kipp.length))
    const okTw = kipp.filter((i) => { const e = pruefe({ indikator: 'trendwaechter', ereignis: 'wechsel' }, i); return e.ausloesen && e.ereignisse[0].seite === (tw.richtung[i] === 1 ? 'long' : 'short') })
    check('jeder Trendwechsel löst aus, mit der neuen Richtung', okTw.length === kipp.length, `${okTw.length}/${kipp.length}`)
    const ruhig = []
    for (let i = AB; i < n && ruhig.length < 40; i++) if (!tw.wechsel[i]) ruhig.push(i)
    check('ohne Wechsel kein Alarm', ruhig.every((i) => !pruefe({ indikator: 'trendwaechter', ereignis: 'wechsel' }, i).ausloesen))
    check('eigene Einstellung (Faktor 1) wirkt', (() => {
        const t1 = trendWaechter(kerzen, { period: 10, mult: 1 })
        const k1 = []; for (let i = AB; i < n; i++) if (t1.wechsel[i] && !tw.wechsel[i]) k1.push(i)
        return k1.length > 0 && k1.every((i) => pruefe({ indikator: 'trendwaechter', ereignis: 'wechsel', params: { mult: 1 } }, i).ausloesen)
    })())

    const pv = profilverschiebung(kerzen, { maxHistorie: 100000 })
    const pvS = pv.signale.filter((x) => x.i >= AB)
    check('Fixture: Profil-Signale vorhanden', pvS.length >= 4, String(pvS.length))
    // Der Alarm sieht nur 500 Kerzen — ein Abschnitt, der davor beginnt, bleibt gleich, solange beide
    // Swings im Fenster liegen. Gezählt wird, wie viele übereinstimmen.
    const okPv = pvS.filter((x) => { const e = pruefe({ indikator: 'profilverschiebung', ereignis: 'signal' }, x.i); return e.ausloesen && e.ereignisse[0].seite === x.seite })
    check('jedes Profil-Signal des Charts löst aus', okPv.length === pvS.length, `${okPv.length}/${pvS.length}`)
    const pvI = new Set(pv.signale.map((x) => x.i))
    const leer = []
    for (let i = AB; i < n && leer.length < 60; i++) if (!pvI.has(i)) leer.push(i)
    check('ohne Profil-Signal kein Alarm', leer.every((i) => !pruefe({ indikator: 'profilverschiebung', ereignis: 'signal' }, i).ausloesen))

    const zr = zonenradar(kerzen, { maxJeArt: 100000, maxHistorie: 100000, gleich: false })
    const idx = new Map(kerzen.map((k, i) => [k.t, i]))
    const neuL = zr.alleZonen.filter((z) => z.art === 'luecke' && idx.get(z.entstehT) >= AB)
    const neuB = zr.alleZonen.filter((z) => z.art === 'block' && idx.get(z.entstehT) >= AB)
    // Griffe an Swings, die der Alarm in seinen INDIKATOR_KERZEN noch sieht (ältere kennt er nicht)
    const gr = zr.marken.filter((m) => idx.get(m.t) >= AB && idx.get(m.t) - idx.get(m.swingT) < INDIKATOR_KERZEN - 20)
    check('Fixture: Lücken, Blöcke und Griffe vorhanden', neuL.length >= 5 && neuB.length >= 3 && gr.length >= 2, `${neuL.length}/${neuB.length}/${gr.length}`)
    const trifft = (ereignis, liste, zeit) => liste.filter((z) => {
        const e = pruefe({ indikator: 'zonenradar', ereignis }, idx.get(zeit(z)))
        return e.ausloesen && e.ereignisse.some((x) => x.typ === ereignis)
    }).length
    check('jede neue Lücke löst „luecke“ aus', trifft('luecke', neuL, (z) => z.entstehT) === neuL.length)
    check('jeder neue Block löst „block“ aus', trifft('block', neuB, (z) => z.entstehT) === neuB.length)
    check('jeder Griff löst „griff“ aus', trifft('griff', gr, (m) => m.t) === gr.length)
    const lzeiten = new Set(neuL.map((z) => z.entstehT))
    const ohne = []
    for (let i = AB; i < n && ohne.length < 40; i++) if (!lzeiten.has(kerzen[i].t)) ohne.push(i)
    check('ohne neue Lücke kein Lücken-Alarm', ohne.every((i) => !pruefe({ indikator: 'zonenradar', ereignis: 'luecke' }, i).ausloesen))
    const l0 = neuL.find((z) => z.seite === 'long') || neuL[0]
    const gegen = l0.seite === 'long' ? 'short' : 'long'
    check('Richtung filtert (Lücke aufwärts ≠ short)', pruefe({ indikator: 'zonenradar', ereignis: 'luecke', richtung: gegen }, idx.get(l0.entstehT)).ereignisse?.every((x) => x.seite === gegen) ?? true)
    check('Texte der neuen Ereignisse', ereignisText({ typ: 'wechsel', seite: 'long', wert: 100 }) === 'kippt aufwärts (Linie 100)'
        && ereignisText({ typ: 'griff', seite: 'short', wert: 2500 }).startsWith('Liquiditätsgriff über')
        && ereignisText({ typ: 'luecke', seite: 'long', unten: 1, oben: 2 }) === 'neue Lücke aufwärts 1–2')
    check('Parameter: nur bekannte Schlüssel in Grenzen, Vorgaben weg', JSON.stringify(indikatorParams('trendwaechter', { laenge: 10, mult: 99, fremd: 1 })) === '{"mult":10}'
        && JSON.stringify(indikatorParams('zonenradar', { zrSwing: 3, divVersteckt: true })) === '{"zrSwing":3}')
}

console.log(`\n${bestanden} bestanden, ${fehlgeschlagen} fehlgeschlagen\n`)
if (fehlgeschlagen) process.exit(1)
