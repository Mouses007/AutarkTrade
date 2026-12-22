/**
 * Selbsttest: Routen der Bot-Steuerung (steuerung-routen.js) gegen eine
 * Wegwerf-SQLite und einen nachgebauten Pionex (Lade-Haken __bot-attrappen.mjs).
 * Prüft, was das Audit vom 11.11.2026 verlangte: Einmal-Token, Sperre bei
 * Doppelklick, drei Ausgänge (unklar bei Zeitüberschreitung), Testbetrieb,
 * Haken, Einwilligung, Protokoll.
 *
 * Aufruf: node server/bots/__selftest-bot-steuerung-routen.mjs
 */
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { register } from 'node:module'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

register('./__bot-attrappen.mjs', import.meta.url)
const datei = path.join(os.tmpdir(), `at-bot-routen-${process.pid}.db`)
process.env.DB_FILE = datei
process.env.AT_DB_FILE = datei
delete process.env.AT_TESTBETRIEB

const express = (await import('express')).default
const { initDb, getKnex } = await import('../database.js')
const { encrypt } = await import('../crypto.js')
const { normalisiereBot } = await import('./pionex-bots.js')
const { FASSUNG, fassungHash, hakenText } = await import('./einwilligung.js')
const { setupBotSteuerungRoutes, _testZeiten, deuteSendung } = await import('./steuerung-routen.js')

let ok = 0, fehl = 0
const p = (name, bed, zusatz = '') => {
    if (bed) { ok++; console.log(`  ✓ ${name}`) }
    else { fehl++; console.error(`  ✗ ${name}${zusatz ? ' — ' + zusatz : ''}`) }
}
const warte = (ms) => new Promise((r) => setTimeout(r, ms))

const hier = path.dirname(fileURLToPath(import.meta.url))
const fix = JSON.parse(readFileSync(path.join(hier, '..', 'fixtures', 'pionex-bot-orders.json'), 'utf8'))
const bot = { ...normalisiereBot(fix.data.results[0]), kurs: 83.035 }

// Nachgebauter Pionex: zählt Sendungen, Verhalten je Test umschaltbar
const pionex = { modus: 'ok', sendungen: 0, verzoegerung: 0 }
globalThis.__botTest = {
    bot,
    async pionex(method, pfad, body) {
        if (method === 'GET') return { result: true, data: { results: [] } }
        if (/checkParams$/.test(pfad) && pionex.minEinsatz) {
            pionex.pruefungen = (pionex.pruefungen || 0) + 1
            if (pionex.bremse > 0) { pionex.bremse--; throw new Error('Pionex API: [TOO_MANY_REQUESTS] rate limit') }
            if (body.base !== 'USDT.PERP' && !/^\d+(\.\d{1,2})?$/.test(String(body.buOrderData.quote_investment))) throw new Error('Pionex API: [BOT_INVALID_ARGUMENT] quote_total_investment not match quote precision: max 2 decimal places')
            if (Number(body.buOrderData.quote_investment) < pionex.minEinsatz) throw new Error('Pionex API: [BOT_INVALID_ARGUMENT] less than min investment')
        }
        if (/reduceCheck$/.test(pfad)) {
            pionex.reduzierPruefungen = (pionex.reduzierPruefungen || 0) + 1
            const max = pionex.maxReduce || 200
            if (body.reduceNum > max) return { result: true, data: { checkResult: false, reason: 'REDUCE_TOO_MUCH', maxReduceNum: max } }
            return { result: true, data: { checkResult: true, maxReduceNum: max, reduceAmount: String(body.reduceNum * 0.01), reducePnl: '1.25', reduceGridprofit: '0.4', reduceInvestment: String(body.reduceNum * (pionex.jeSchritt ?? (pionex.investition ?? 20) / max)), reduceFee: '0.01', estimateLiquidationPriceDown: '0.6', estimateLiquidationPriceDownAfter: '0.55' } }
        }
        if (/Check$|checkParams$/.test(pfad)) return { result: true, data: { checkResult: true } }
        pionex.sendungen++
        if (pionex.verzoegerung) await warte(pionex.verzoegerung)
        if (pionex.modus === 'zeit') throw new Error('The operation was aborted due to timeout')
        if (pionex.modus === 'abgelehnt') throw new Error('Pionex API: [BOT_INVALID_ARGUMENT] nein')
        if (pionex.modus === 'gateway') throw new Error('Pionex API: 502 Bad Gateway')
        if (pionex.modus === 'gatewayJson') throw Object.assign(new Error('Pionex API: [INTERNAL_ERROR] try again later'), { status: 503 })
        // BUG-R-106: die Datenbank fällt aus, WÄHREND die Sendung bei Pionex ist
        if (pionex.dbWeg) await getKnex().schema.renameTable('bot_aenderungen', 'bot_aenderungen_weg')
        pionex.letzte = { pfad, body }
        return { result: true, data: pionex.neueId ? { buOrderId: pionex.neueId } : {} }
    },
}

let server
try {
    await initDb()
    const knex = getKnex()
    _testZeiten({ sperre: 0, pruefPause: 0, nachlesen: 0, minPause: 0 })
    const app = express()
    app.use(express.json())
    setupBotSteuerungRoutes(app)
    // Nur Loopback (Gegenaudit CL-20-1): ohne Host lauschte der Test auf 0.0.0.0
    server = app.listen(0, '127.0.0.1')
    await new Promise((fertig) => server.once('listening', fertig))
    const basis = `http://127.0.0.1:${server.address().port}`
    const post = async (pfad, body) => {
        const r = await fetch(basis + pfad, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
        return { status: r.status, d: await r.json() }
    }
    const haken = hakenText('de')
    const pruefe = async (eingabe = { betrag: '0.5' }) => (await post(`/api/bots/${bot.id}/aktion/pruefen`, { aktion: 'margeDazu', eingabe })).d
    const sende = (token, extra = {}) => post(`/api/bots/${bot.id}/aktion/senden`, { aktion: 'margeDazu', eingabe: { betrag: '0.5' }, token, haken: true, hakenText: haken, ...extra })

    console.log('Ohne Einwilligung')
    await knex('bot_steuerung').where('id', 1).update({ apiKey: encrypt('k'), secretKey: encrypt('s') })
    p('Prüfen ohne Einwilligung → 403', (await post(`/api/bots/${bot.id}/aktion/pruefen`, { aktion: 'margeDazu', eingabe: { betrag: '1' } })).status === 403)
    p('Freischalten mit falschem Hash → 409', (await post('/api/bots/steuerung/freischalten', { fassung: FASSUNG, hash: 'x', bestaetigt: true })).status === 409)
    p('Freischalten richtig → ok, protokolliert', (await post('/api/bots/steuerung/freischalten', { fassung: FASSUNG, hash: fassungHash(), bestaetigt: true })).d.ok
        && (await knex('bot_aenderungen').where({ aktion: 'freischalten' })).length === 1)

    console.log('Normal: prüfen, senden')
    const pr = await pruefe()
    p('Prüfung bestanden, Token da', pr.bestanden && typeof pr.token === 'string')
    const s1 = await sende(pr.token)
    p('Senden ausgeführt, genau eine Sendung', s1.d.ok && s1.d.zustand === 'ausgefuehrt' && pionex.sendungen === 1)
    p('Soll/Ist geliefert', s1.d.soll && s1.d.ist !== undefined)

    console.log('Einmal-Token (Audit SEC-01)')
    const s2 = await sende(pr.token)
    p('derselbe Token ein zweites Mal → 409 verbraucht, keine Sendung', s2.status === 409 && s2.d.code === 'verbraucht' && pionex.sendungen === 1)

    console.log('Doppelklick (Audit SEC-01)')
    const pr2 = await pruefe()
    pionex.verzoegerung = 150
    const [a, b] = await Promise.all([sende(pr2.token), sende(pr2.token)])
    pionex.verzoegerung = 0
    p('zwei gleichzeitige Sendungen → genau eine geht an Pionex', pionex.sendungen === 2 && [a, b].filter((x) => x.d.ok).length === 1)
    p('die zweite wird abgewiesen (laeuft/verbraucht)', [a, b].some((x) => ['laeuft', 'verbraucht'].includes(x.d.code)))

    console.log('Ausgang unklar (Audit SEC-02)')
    pionex.modus = 'zeit'
    const pr3 = await pruefe()
    const s3 = await sende(pr3.token)
    p('Zeitüberschreitung → zustand unklar, ok false', s3.d.zustand === 'unklar' && s3.d.ok === false)
    const zeileUnklar = await knex('bot_aenderungen').where({ zustand: 'unklar' }).first()
    p('im Protokoll als „unklar", nicht als abgelehnt', !!zeileUnklar && !zeileUnklar.ok)
    // Audit STG-02: nach «unklar» keine zweite Sendung derselben Art, bis der Stand bei Pionex klar sein kann
    const entsperre = () => knex('bot_aenderungen').whereIn('zustand', ['unklar', 'laeuft']).update({ zeit: Date.now() - 11 * 60_000 })
    pionex.modus = 'ok'
    const vorSperre = pionex.sendungen
    const gesperrt = await sende((await pruefe()).token)
    p('gleich nach «unklar»: 409 unklarOffen mit Wartezeit, nichts gesendet, als abgewiesen protokolliert', gesperrt.status === 409 && gesperrt.d.code === 'unklarOffen' && gesperrt.d.minuten >= 1 && pionex.sendungen === vorSperre && !!(await knex('bot_aenderungen').where({ zustand: 'abgewiesen', code: 'unklarOffen' }).first()), JSON.stringify(gesperrt.d))
    // Gegenaudit A1: eine später bestätigte andere Aktion hebt die Sperre nicht auf; Stops bleiben frei
    const mach = async (aktion, eingabe) => {
        const g = (await post(`/api/bots/${bot.id}/aktion/pruefen`, { aktion, eingabe }))
        const t = g.d.token
        return { geprueft: g, gesendet: await post(`/api/bots/${bot.id}/aktion/senden`, { aktion, eingabe, token: t, haken: true, hakenText: haken }) }
    }
    const stopEin = { stopLoss: String((bot.richtung === 'SHORT' ? 1.3 : 0.7) * bot.kurs) }
    const st = await mach('stops', stopEin)
    p('Stop nach «unklar» geht durch (Schutzhandlung)', st.gesendet.d.zustand === 'ausgefuehrt', JSON.stringify(st.gesendet.d))
    const vorA1 = pionex.sendungen
    p('danach bleibt margeDazu gesperrt', (await sende((await pruefe()).token)).d.code === 'unklarOffen' && pionex.sendungen === vorA1)
    const weg = await mach('margeWeg', { betrag: '0.001' })
    p('margeWeg nach «unklar» → 409, nichts gesendet', weg.gesendet.status === 409 && weg.gesendet.d.code === 'unklarOffen' && pionex.sendungen === vorA1, JSON.stringify(weg.gesendet.d))
    // Gegenaudit CL-04-1: ohne Symboltabelle kein Preis an Pionex
    globalThis.__botTest.ohneTabelle = true
    const ohne = await mach('stops', stopEin)
    p('ohne Symboltabelle: Stop → 503 praezisionFehlt (Prüfen und Senden), nichts gesendet', ohne.geprueft.status === 503 && ohne.gesendet.d.code === 'praezisionFehlt' && pionex.sendungen === vorA1)
    p('… Stop entfernen geht weiterhin', (await mach('stops', { stopLoss: '' })).gesendet.d.zustand === 'ausgefuehrt')
    globalThis.__botTest.ohneTabelle = false
    await entsperre()
    pionex.modus = 'abgelehnt'
    const s4 = await sende((await pruefe()).token)
    p('Pionex-Fehler → abgelehnt', s4.d.zustand === 'abgelehnt')
    console.log('5xx mit JSON-Körper (Audit SEC-R-103)')
    pionex.modus = 'gatewayJson'
    const vor503 = pionex.sendungen
    const s503 = await sende((await pruefe()).token)
    p('HTTP 503 mit JSON-Körper → unklar, nicht abgelehnt; genau eine Sendung', s503.d.zustand === 'unklar' && s503.d.ok === false && pionex.sendungen === vor503 + 1, JSON.stringify(s503.d))
    await entsperre()
    const fe = (text, status) => Object.assign(new Error(text), status == null ? {} : { status })
    p('Status 500/503/504 und 408 am Fehler → unklar', [500, 503, 504, 408].every((st) => deuteSendung(null, fe('Pionex API: [X] y', st)).zustand === 'unklar'))
    p('Status 400/401/429 mit Pionex-Text → abgelehnt; 200 mit result false ebenso', [400, 401, 429, 200].every((st) => deuteSendung(null, fe('Pionex API: [BOT_INVALID_ARGUMENT] nein', st)).zustand === 'abgelehnt'))
    p('ohne Status zählt der Text: „408 …" unklar, „[CODE] …" abgelehnt', deuteSendung(null, fe('Pionex API: 408 Request Timeout')).zustand === 'unklar' && deuteSendung(null, fe('Pionex API: [X] y')).zustand === 'abgelehnt')
    p('Netzabbruch und Zeitüberschreitung → unklar', deuteSendung(null, new TypeError('fetch failed')).zustand === 'unklar' && deuteSendung(null, fe('The operation was aborted due to timeout')).zustand === 'unklar')
    pionex.modus = 'ok'
    p('5xx gilt als unklar, leere Antwort ebenso', deuteSendung(null, new Error('Pionex API: 502 Bad Gateway')).zustand === 'unklar' && deuteSendung(null).zustand === 'unklar' && deuteSendung({ result: true }).zustand === 'ausgefuehrt')

    console.log('Haken und Testbetrieb')
    const pr5 = await pruefe()
    const vorher = pionex.sendungen
    const s5 = await sende(pr5.token, { hakenText: 'ok' })
    p('falscher Haken-Text → 400, protokolliert als abgewiesen, keine Sendung', s5.status === 400 && pionex.sendungen === vorher && !!(await knex('bot_aenderungen').where({ zustand: 'abgewiesen', code: 'haken' }).first()))
    const s6 = await sende(pr5.token, { eingabe: { betrag: '0.6' } })
    p('anderer Betrag als geprüft → 409 neuPruefen', s6.status === 409 && s6.d.code === 'neuPruefen' && pionex.sendungen === vorher)
    process.env.AT_TESTBETRIEB = '1'
    const s7 = await sende((await pruefe()).token)
    p('Testbetrieb → 403, keine Sendung', s7.status === 403 && s7.d.code === 'testbetrieb' && pionex.sendungen === vorher)
    delete process.env.AT_TESTBETRIEB

    console.log('Bot-Planer: Start aus einem Plan')
    globalThis.__botTest.kurs = 160
    const plan = { coin: 'SOL', coinM: true, richtung: 'LONG', unten: '120', oben: '200', anzahl: '100', art: 'arithmetic', hebel: '4', einsatz: '1' }
    const falsch = await post('/api/bots/plan/aktion/pruefen', { aktion: 'band', eingabe: plan })
    p('Plan kennt nur „starten"', falsch.status === 400 && falsch.d.code === 'aktion')
    const ausserhalb = await post('/api/bots/plan/aktion/pruefen', { aktion: 'starten', eingabe: { ...plan, unten: '170' } })
    p('Kurs ausserhalb des Bands → 400', ausserhalb.status === 400 && ausserhalb.d.code === 'kursAusserhalb')
    const pp = (await post('/api/bots/plan/aktion/pruefen', { aktion: 'starten', eingabe: plan })).d
    const bd = pp.anfrage?.body?.buOrderData
    p('Prüfung über checkParams, Token da, kein „vorher"', pp.bestanden && !!pp.token && pp.vorher === null)
    p('Coin-M: base USDT.PERP, quote SOL, Long der Coin = trend short, Band invers', pp.anfrage.body.base === 'USDT.PERP' && pp.anfrage.body.quote === 'SOL' && bd.trend === 'short' && Math.abs(Number(bd.top) - 1 / 120) < 1e-6 && Math.abs(Number(bd.bottom) - 1 / 200) < 1e-6 && bd.cateType === 'FUTURE_GRID_COIN_MARGINED' && bd.row === 100 && bd.leverage === 4)
    const vor = pionex.sendungen
    pionex.neueId = bot.id
    const sp = await post('/api/bots/plan/aktion/senden', { aktion: 'starten', eingabe: plan, token: pp.token, haken: true, hakenText: haken })
    pionex.neueId = null
    p('Start gesendet (create), genau eine Sendung', sp.d.zustand === 'ausgefuehrt' && pionex.sendungen === vor + 1 && /\/create$/.test(pionex.letzte.pfad))
    p('Ist = der neue Bot (ID aus der Antwort)', sp.d.ist?.neueId === bot.id)
    const anders = await post('/api/bots/plan/aktion/senden', { aktion: 'starten', eingabe: { ...plan, hebel: '5' }, token: (await post('/api/bots/plan/aktion/pruefen', { aktion: 'starten', eingabe: plan })).d.token, haken: true, hakenText: haken })
    p('anderer Hebel als geprüft → 409 neuPruefen', anders.status === 409 && anders.d.code === 'neuPruefen')

    console.log('Jede Aktion einmal bis zum gesendeten Körper (Audit STG-14)')
    {
        const SPERRE = 10_500   // Pause je Bot zwischen zwei Sendungen
        const faelle = [
            ['band', { unten: '90', oben: '210', anzahl: '300' }, /\/adjustParams$/, (b) => b.type === 'adjust_params' && b.row === 300 && b.keepInvestment === true],
            ['investieren', { betrag: '0.5' }, /\/adjustParams$/, (b) => b.type === 'invest_in' && b.quoteInvestment === 0.5],
            ['margeWeg', { betrag: '0.1' }, /\/reduceMargin$/, (b) => b.amount === 0.1 && b.coin === bot.marginCoin],
            ['stops', { stopLoss: '70', takeProfit: '250' }, /\/updateTriggerProfitLoss$/, (b) => Array.isArray(b.list) && b.list.length >= 1 && b.bu_order_id === bot.id],
            ['pausieren', {}, /\/pause$/, (b) => b.mode === 'immediate' && b.stopLossEnabled === true],
            ['beenden', {}, /\/cancel$/, (b) => b.closeSellModel === 'TO_QUOTE' && b.buOrderId === bot.id],
        ]
        pionex.modus = 'ok'
        for (const [aktion, eingabe, pfad, koerperOk] of faelle) {
            // die Sperre «zuSchnell» und «unklarOffen» gehören nicht zu diesem Test
            await knex('bot_aenderungen').whereIn('zustand', ['unklar', 'laeuft']).update({ zeit: Date.now() - 11 * 60_000 })
            const pr = (await post(`/api/bots/${bot.id}/aktion/pruefen`, { aktion, eingabe })).d
            let se
            for (let i = 0; i < 3; i++) {
                se = await post(`/api/bots/${bot.id}/aktion/senden`, { aktion, eingabe, token: pr.token, haken: true, hakenText: haken })
                if (se.d.code !== 'zuSchnell') break
                await new Promise((ok) => setTimeout(ok, SPERRE / 3))
            }
            p(`${aktion}: geprüft${pr.ohnePruefung ? ' (ohne Prüfabfrage)' : ''}, gesendet an ${String(pfad).replace(/[\\/$]/g, '')} mit dem gebundenen Körper`,
                !!pr.token && se.d.ok === true && pfad.test(pionex.letzte?.pfad || '') && koerperOk(pionex.letzte.body) && JSON.stringify(pionex.letzte.body) === JSON.stringify({ ...pr.anfrage.body, openPrice: pionex.letzte.body.openPrice }),
                JSON.stringify({ code: se.d.code, pfad: pionex.letzte?.pfad, body: pionex.letzte?.body }))
        }
    }

    console.log('Position reduzieren')
    // Der Nachbau gibt je Schritt 1/Höchstmenge der heutigen Investition frei (Anteil = Schritte / Höchstmenge)
    pionex.investition = bot.einsatz.aktuell
    const vorR = pionex.sendungen
    const rp = (await post(`/api/bots/${bot.id}/aktion/pruefen`, { aktion: 'reduzieren', eingabe: { anteil: '25' } })).d
    p('25 % → reduceNum 50 von Pionex-Höchstmenge 200, Schätzungen von Pionex', rp.bestanden && rp.eingabe?.reduceNum === '50' && rp.reduzieren?.max === 200 && rp.reduzieren?.pnl === 1.25 && rp.anfrage.pfad.endsWith('/reduce') && rp.anfrage.body.reduceNum === 50 && rp.warnungen.includes('teilverkauf'), JSON.stringify(rp))
    p('Prüfen sendet nichts', pionex.sendungen === vorR)
    const rs = await post(`/api/bots/${bot.id}/aktion/senden`, { aktion: 'reduzieren', eingabe: { anteil: '25', ...rp.eingabe }, token: rp.token, haken: true, hakenText: haken })
    p('Senden mit der geprüften Menge: ausgeführt, reduce mit reduceNum 50', rs.d.ok && rs.d.zustand === 'ausgefuehrt' && pionex.letzte.pfad.endsWith('/reduce') && pionex.letzte.body.reduceNum === 50, JSON.stringify(rs.d))
    const r2 = (await post(`/api/bots/${bot.id}/aktion/pruefen`, { aktion: 'reduzieren', eingabe: { anteil: '25' } })).d
    const rAnders = await post(`/api/bots/${bot.id}/aktion/senden`, { aktion: 'reduzieren', eingabe: { reduceNum: '60' }, token: r2.token, haken: true, hakenText: haken })
    p('andere Menge als geprüft → abgewiesen, nichts gesendet', rAnders.status >= 400 && pionex.sendungen === vorR + 1)
    {
        const inv = bot.einsatz.aktuell
        const b5 = (await post(`/api/bots/${bot.id}/aktion/pruefen`, { aktion: 'reduzieren', eingabe: { einheit: 'betrag', betrag: String(inv / 4) } })).d
        p('Betrag = ¼ der Investition → reduceNum 50, tatsächlich 25 %', b5.bestanden && b5.eingabe?.reduceNum === '50' && Math.abs(b5.anteil?.tatsaechlich - 25) < 1e-6 && b5.anteil?.gewuenscht === null, JSON.stringify(b5.anteil))
        p('Stückzahl = Position × Anteil', Math.abs(b5.reduzieren.stueck - Math.abs(Number(bot.position?.menge)) * 0.25) < 1e-6 * Math.abs(Number(bot.position?.menge)), JSON.stringify(b5.reduzieren))
        const zuGross = await post(`/api/bots/${bot.id}/aktion/pruefen`, { aktion: 'reduzieren', eingabe: { einheit: 'betrag', betrag: String(inv * 1.5) } })
        p('Betrag über der Höchstmenge → 400 betragZuGross mit Höchstwert', zuGross.status === 400 && zuGross.d.code === 'betragZuGross' && Math.abs(zuGross.d.max - inv) < 0.01, JSON.stringify(zuGross.d))
        const zuKlein = await post(`/api/bots/${bot.id}/aktion/pruefen`, { aktion: 'reduzieren', eingabe: { einheit: 'betrag', betrag: String(inv / 1000) } })
        p('Betrag unter einem halben Schritt → 400 betragZuKlein', zuKlein.status === 400 && zuKlein.d.code === 'betragZuKlein', JSON.stringify(zuKlein.d))
        p('Betrag 0 oder leer → 400 betrag', (await post(`/api/bots/${bot.id}/aktion/pruefen`, { aktion: 'reduzieren', eingabe: { einheit: 'betrag', betrag: '' } })).d.code === 'betrag')
    }
    {
        // Audit STG-01: zwischen Prüfen und Senden bedeutet ein Schritt plötzlich etwas anderes → neu prüfen
        const vorher = pionex.sendungen
        const g1 = (await post(`/api/bots/${bot.id}/aktion/pruefen`, { aktion: 'reduzieren', eingabe: { anteil: '25' } })).d
        pionex.jeSchritt = (pionex.investition / 200) * 2
        const g2 = await post(`/api/bots/${bot.id}/aktion/senden`, { aktion: 'reduzieren', eingabe: { anteil: '25', ...g1.eingabe }, token: g1.token, haken: true, hakenText: haken })
        pionex.jeSchritt = undefined
        p('Schritt bedeutet beim Senden das Doppelte → 409 neuPruefen, nichts gesendet', g2.status === 409 && g2.d.code === 'neuPruefen' && pionex.sendungen === vorher, JSON.stringify(g2.d))
        // Audit STG-03: Soll für den Vergleich nach dem Senden
        const h1 = (await post(`/api/bots/${bot.id}/aktion/pruefen`, { aktion: 'reduzieren', eingabe: { anteil: '25' } })).d
        const h2 = await post(`/api/bots/${bot.id}/aktion/senden`, { aktion: 'reduzieren', eingabe: { anteil: '25', ...h1.eingabe }, token: h1.token, haken: true, hakenText: haken })
        p('Reduzieren: Soll nennt die Investition danach (¾ der heutigen)', h2.d.ok && Math.abs(h2.d.soll?.einsatz - bot.einsatz.aktuell * 0.75) < 1e-6 * bot.einsatz.aktuell, JSON.stringify(h2.d.soll))
        // Audit STG-05: beim Betrag wird ABgerundet
        const ab = (await post(`/api/bots/${bot.id}/aktion/pruefen`, { aktion: 'reduzieren', eingabe: { einheit: 'betrag', betrag: String(pionex.investition / 200 * 1.9) } })).d
        p('Betrag für 1.9 Schritte → 1 Schritt (nie mehr als verlangt)', ab.eingabe?.reduceNum === '1', JSON.stringify(ab.eingabe))
        // Audit STG-07: keine Exponential- oder Hex-Schreibweise
        const hex = await post(`/api/bots/${bot.id}/aktion/pruefen`, { aktion: 'reduzieren', eingabe: { anteil: '0x19' } })
        const exp = await post(`/api/bots/${bot.id}/aktion/pruefen`, { aktion: 'reduzieren', eingabe: { einheit: 'betrag', betrag: '2.5e1' } })
        p('«0x19» und «2.5e1» → 400', hex.status === 400 && exp.status === 400, `${hex.status} ${exp.status}`)
    }
    p('Anteil 0 oder über 100 → 400', (await post(`/api/bots/${bot.id}/aktion/pruefen`, { aktion: 'reduzieren', eingabe: { anteil: '150' } })).status === 400)
    // Audit FUN-R-105: tatsächlicher Anteil zurück, Rundung auf 0 abgelehnt
    p('25 % von 200: tatsächlicher Anteil 25 %', rp.anteil?.gewuenscht === 25 && rp.anteil?.tatsaechlich === 25, JSON.stringify(rp.anteil))
    pionex.maxReduce = 3
    const vorK = pionex.sendungen
    const k10 = await post(`/api/bots/${bot.id}/aktion/pruefen`, { aktion: 'reduzieren', eingabe: { anteil: '10' } })
    p('Höchstmenge 3, 10 % → rundet auf 0: 400 anteilZuKlein, kein Token, kleinster Schritt genannt', k10.status === 400 && k10.d.code === 'anteilZuKlein' && !k10.d.token && k10.d.schritt === 33.3, JSON.stringify(k10.d))
    const k20 = (await post(`/api/bots/${bot.id}/aktion/pruefen`, { aktion: 'reduzieren', eingabe: { anteil: '20' } })).d
    p('Höchstmenge 3, 20 % → 1 Schritt, tatsächlich 33 % statt 20 %', k20.bestanden && k20.eingabe?.reduceNum === '1' && k20.anteil?.gewuenscht === 20 && Math.abs(k20.anteil?.tatsaechlich - 100 / 3) < 1e-9, JSON.stringify(k20.anteil))
    // Echter Fall XRP 15.11.2026: ein Schritt = 25 % der Position, Pionex erlaubt höchstens 2 Schritte
    pionex.maxReduce = 2; pionex.jeSchritt = bot.einsatz.aktuell / 4
    const x5 = (await post(`/api/bots/${bot.id}/aktion/pruefen`, { aktion: 'reduzieren', eingabe: { einheit: 'betrag', betrag: String(bot.einsatz.aktuell * 5 / 15.36) } })).d
    p('5 von 15.36 gewünscht, Schritt 3.84 → 1 Schritt = 25 % (nicht 50 %), Abweichung gemeldet', x5.eingabe?.reduceNum === '1' && Math.abs(x5.anteil.tatsaechlich - 25) < 1e-6 && Math.abs(x5.anteil.betragTatsaechlich - bot.einsatz.aktuell / 4) < 1e-9 && Math.abs(x5.reduzieren.stueck - Math.abs(Number(bot.position.menge)) / 4) < 1e-6 * Math.abs(Number(bot.position.menge)), JSON.stringify(x5.anteil))
    const x50 = (await post(`/api/bots/${bot.id}/aktion/pruefen`, { aktion: 'reduzieren', eingabe: { anteil: '50' } })).d
    p('50 % → 2 Schritte', x50.eingabe?.reduceNum === '2' && Math.abs(x50.anteil.tatsaechlich - 50) < 1e-6)
    const x80 = await post(`/api/bots/${bot.id}/aktion/pruefen`, { aktion: 'reduzieren', eingabe: { anteil: '80' } })
    p('80 % bei Höchstmenge 50 % → 400 anteilZuGross', x80.status === 400 && x80.d.code === 'anteilZuGross' && x80.d.max === 50, JSON.stringify(x80.d))
    const x10 = await post(`/api/bots/${bot.id}/aktion/pruefen`, { aktion: 'reduzieren', eingabe: { anteil: '10' } })
    p('10 % bei Schritt 25 % → 400 anteilZuKlein, Schritt 25', x10.status === 400 && x10.d.code === 'anteilZuKlein' && x10.d.schritt === 25, JSON.stringify(x10.d))
    pionex.jeSchritt = undefined
    p('beides nur geprüft, nichts gesendet', pionex.sendungen === vorK)
    pionex.maxReduce = 0

    console.log('Datenbankfehler nach dem Senden (Audit BUG-R-106)')
    const prD = await pruefe()
    const vorD = pionex.sendungen
    pionex.dbWeg = true
    const sD = await sende(prD.token)
    pionex.dbWeg = false
    await knex.schema.renameTable('bot_aenderungen_weg', 'bot_aenderungen')
    p('Protokoll scheitert nach dem Senden → kein 502, Ausgang der Sendung + protokollFehler', sD.status === 200 && sD.d.zustand === 'ausgefuehrt' && sD.d.ok === true && sD.d.protokollFehler === true && pionex.sendungen === vorD + 1, JSON.stringify(sD))
    const sD2 = await sende(prD.token)
    // die Zeile blieb auf «laeuft» stehen (Protokoll scheiterte) → die Sperre nach unklarem Ausgang greift vor dem Einmal-Token
    p('derselbe Token danach → abgewiesen (unklarOffen oder verbraucht), keine zweite Sendung', sD2.status === 409 && ['verbraucht', 'unklarOffen'].includes(sD2.d.code) && pionex.sendungen === vorD + 1, JSON.stringify(sD2.d))
    await knex('bot_aenderungen').whereIn('zustand', ['unklar', 'laeuft']).update({ zeit: Date.now() - 11 * 60_000 })
    p('ohne Datenbankfehler kein Vermerk', s1.d.protokollFehler === undefined)

    console.log('Bot-Planer: Mindesteinsatz')
    pionex.minEinsatz = 37.3; pionex.pruefungen = 0
    const zuKlein = (await post('/api/bots/plan/aktion/pruefen', { aktion: 'starten', eingabe: { ...plan, einsatz: '5' } })).d
    p('zu kleiner Einsatz: nicht bestanden, Grund erkannt, kein Token', !zuKlein.bestanden && zuKlein.grund === 'einsatzZuKlein' && !zuKlein.token)
    p('Prüfung nennt den Mindesteinsatz (aufgerundet, nie darunter)', zuKlein.minEinsatz >= 37.3 && zuKlein.minEinsatz <= 40, String(zuKlein.minEinsatz))
    p('Suche bleibt bei wenigen Abfragen', pionex.pruefungen <= 15, String(pionex.pruefungen))
    const vorM = pionex.sendungen
    const m1 = (await post('/api/bots/plan/mindesteinsatz', { eingabe: { ...plan, einsatz: '5' } })).d
    p('Planer: 5 USDT reichen nicht, Minimum genannt', m1.reichtAus === false && m1.min >= 37.3 && m1.min <= 40)
    p('Planer-Suche sendet nichts', pionex.sendungen === vorM)
    pionex.pruefungen = 0
    const m2 = (await post('/api/bots/plan/mindesteinsatz', { eingabe: { ...plan, einsatz: '50' } })).d
    p('gleicher Plan, anderer Einsatz: aus dem Speicher, ohne Abfrage', m2.reichtAus === true && m2.min === m1.min && pionex.pruefungen === 0)
    const m3 = (await post('/api/bots/plan/mindesteinsatz', { eingabe: { ...plan, anzahl: '80', einsatz: '100' } })).d
    p('Einsatz reicht: eine Abfrage, kein Minimum', m3.reichtAus === true && m3.min === null && pionex.pruefungen === 1)
    const m4 = await post('/api/bots/plan/mindesteinsatz', { eingabe: { ...plan, unten: '170' } })
    p('ungültiger Plan → 400', m4.status === 400 && m4.d.code === 'kursAusserhalb')
    // Pionex bremst mitten in der Suche (gesehen 14.11.2026): nochmal fragen statt abbrechen
    pionex.pruefungen = 0
    const erste = (await post('/api/bots/plan/mindesteinsatz', { eingabe: { ...plan, anzahl: '70', einsatz: '5' } })).d
    pionex.bremse = 1
    const m5 = (await post('/api/bots/plan/mindesteinsatz', { eingabe: { ...plan, anzahl: '71', einsatz: '5' } })).d
    p('Bremse während der Suche: nochmal gefragt, Minimum trotzdem gefunden', erste.min >= 37.3 && m5.reichtAus === false && m5.min >= 37.3 && m5.min <= 40, JSON.stringify(m5))
    pionex.pruefungen = 0
    const m7 = (await post('/api/bots/plan/mindesteinsatz', { eingabe: { ...plan, coinM: false, anzahl: '73', einsatz: '5' }, schaetzung: 19.411764705882354 })).d
    p('Schätzwert mit vielen Nachkommastellen: auf 2 gerundet geprüft, Minimum gefunden', m7.reichtAus === false && m7.min >= 37.3 && m7.min <= 40, JSON.stringify(m7))
    pionex.bremse = 99
    const m6 = (await post('/api/bots/plan/mindesteinsatz', { eingabe: { ...plan, anzahl: '72', einsatz: '5' } })).d
    p('Pionex bremst dauernd: unbekannt statt „zu klein"', m6.ok && m6.reichtAus !== false && m6.min === null, JSON.stringify(m6))
    pionex.bremse = 0
    // Audit FUN-R-102: Coin-M-Minimum 0.02 SOL wurde als 0.1 gemeldet, und aus dem Speicher kam danach «reicht nicht»
    pionex.minEinsatz = 0.02; pionex.pruefungen = 0
    const c1 = (await post('/api/bots/plan/mindesteinsatz', { eingabe: { ...plan, anzahl: '90', einsatz: '0.005' } })).d
    p('Coin-M: Minimum 0.02 wird nicht auf 0.1 aufgerundet', c1.reichtAus === false && c1.min >= 0.02 && c1.min <= 0.024, JSON.stringify(c1))
    pionex.pruefungen = 0
    const c2 = (await post('/api/bots/plan/mindesteinsatz', { eingabe: { ...plan, anzahl: '90', einsatz: '0.05' } })).d
    p('Coin-M: 0.05 reicht (aus dem Speicher, ohne Abfrage)', c2.reichtAus === true && c2.min === c1.min && pionex.pruefungen === 0, JSON.stringify(c2))
    const c3 = (await post('/api/bots/plan/mindesteinsatz', { eingabe: { ...plan, anzahl: '90', einsatz: '0.01' } })).d
    p('Coin-M: 0.01 reicht nicht (aus dem Speicher)', c3.reichtAus === false && pionex.pruefungen === 0, JSON.stringify(c3))
    const c4 = (await post('/api/bots/plan/aktion/pruefen', { aktion: 'starten', eingabe: { ...plan, anzahl: '91', einsatz: '0.005' } })).d
    p('Coin-M: Prüfung im Dialog nennt das kleine Minimum', c4.minEinsatz >= 0.02 && c4.minEinsatz <= 0.024, String(c4.minEinsatz))
    pionex.minEinsatz = 0

    console.log('Protokoll')
    const prot = await (await fetch(`${basis}/api/bots/${bot.id}/aenderungen`)).json()
    p('Protokoll liefert Zustände und Freischalten', prot.aenderungen.some((x) => x.zustand === 'unklar') && prot.aenderungen.some((x) => x.aktion === 'freischalten'))
} catch (e) {
    fehl++
    console.error('  ✗ Ausnahme:', e)
} finally {
    server?.close()
    try { await getKnex().destroy() } catch { }
    for (const f of [datei, `${datei}-wal`, `${datei}-shm`]) { try { fs.unlinkSync(f) } catch { } }
}

console.log(`\n${ok} bestanden, ${fehl} fehlgeschlagen`)
process.exit(fehl ? 1 : 0)
