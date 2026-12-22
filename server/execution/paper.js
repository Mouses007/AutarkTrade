/**
 * Paper-Ausführung.
 *
 * Simuliert Orders gegen geschlossene Kerzen — mit denselben Bausteinen wie der
 * Backtest (`fill-simulator.js`), damit beide bitgleich rechnen. Der Unterschied
 * zum Backtest ist nur, dass der Zustand in der DB liegt statt im Speicher.
 *
 * Der `shadow`-Modus benutzt denselben Code, rundet aber mit den Regeln der
 * gewählten Börse (siehe `marktMetaFuer` in der Engine). Orders sendet keiner
 * von beiden — der scharfe Handel ist seit S13 ausgelagert
 * (`docs/SPAETER-SCHARFER-HANDEL.md`).
 */

import { getKnex } from '../database.js'
import { createPosition, stepCandle, closePosition } from '../fill-simulator.js'
import { getFundingHistory, timeframeMs, isValidTimeframe } from '../market-data.js'
import { fundingDerPosition } from './zwischenstand.js'
import { bereinigeFunding, leseSplitVermerk } from '../aktien/splits.js'

/**
 * Echte Funding-Summe einer Position bis `bis` — dieselbe Rechnung wie der
 * Zwischenstand offener Positionen und der Backtest. Bis 01.11.2026 zeigte der
 * Zwischenstand echtes Funding, der gebuchte Trade aber die Annahme
 * (Vorgabe 0): beim Schliessen „verschwand" das Funding.
 *
 * `undefined` heisst unbekannt (Abruf gescheitert, Spot) — dann rechnet
 * `closePosition` mit der Annahme aus den Kosten.
 *
 * Wurde die Position über einen Split umgerechnet (`pos.splits`), stehen die
 * Mark-Preise der Abrechnungen DAVOR noch im alten Massstab, die Menge im
 * neuen — `bereinigeFunding` bringt beides zusammen.
 */
async function echtesFunding(instance, pos, bis) {
    if (instance?.market === 'spot') return undefined
    try {
        const verlauf = await getFundingHistory(pos.symbol, pos.entryTime, bis)
        if (!Array.isArray(verlauf)) return undefined
        return fundingDerPosition(pos.splits?.length ? bereinigeFunding(verlauf, pos.splits) : verlauf, pos, bis)
    } catch {
        return undefined
    }
}

/**
 * Kontostand einer Instanz im Papierbetrieb:
 * Startkapital plus alles, was sie seither verdient oder verloren hat.
 */
export async function getPaperEquity(instance) {
    const knex = getKnex()
    const row = await knex('strategy_trades')
        .where({ instanceId: instance.id })
        .whereIn('mode', ['paper', 'shadow'])
        .sum({ pnl: 'netPnl' })
        .first()
    const start = Number(instance.risk?.startEquityUsdt) || 1000
    return start + (Number(row?.pnl) || 0)
}

/**
 * Öffnet eine simulierte Position und schreibt sie in `strategy_positions`.
 *
 * `clientOrderId` ist eindeutig indiziert — ein zweiter Aufruf mit demselben
 * Setup läuft in den Unique-Konflikt und öffnet keine zweite Position. Das ist
 * dieselbe Idempotenz-Zusage wie später im Live-Pfad.
 */
export async function openPaperPosition({ instance, setup, size, entryPrice, entryTime, costs, clientOrderId, abKerze = null, leverage = null }) {
    const knex = getKnex()

    const pos = createPosition({
        setup, qty: size.qty, entryPrice, entryTime,
        // `leverage`: der wirksame Hebel (Instanz, gedeckelt durch `strategyMaxLeverage`).
        // Bis 16.11.2026 begrenzte der Deckel nur die Grösse; gebucht wurde mit dem
        // Hebel der Instanz, also mit dessen kleiner Marge und naher Liquidation.
        leverage: Number(leverage) > 0 ? Number(leverage) : instance.risk.leverage, costs,
    })

    const datensatz = {
        instanceId: instance.id,
        setupId: setup.id,
        mode: instance.mode,
        broker: instance.broker,
        symbol: setup.symbol,
        timeframe: setup.timeframe,
        direction: pos.direction,
        qty: pos.qty,
        initialQty: pos.initialQty,
        entryPrice: pos.entryPrice,
        entryTime: pos.entryTime,
        stopLoss: pos.stopLoss,
        initialStopLoss: pos.initialStopLoss,
        takeProfit: pos.takeProfit,
        leverage: pos.leverage,
        notionalUsdt: pos.notionalUsdt,
        marginUsdt: pos.marginUsdt,
        feeOpen: pos.feeOpen,
        clientOrderId,
        externalOrderId: '',
        maePrice: pos.maePrice,
        mfePrice: pos.mfePrice,
        // Bis hierhin ist die Position bewertet. Ein Einstieg zur Eröffnung
        // lässt die Einstiegskerze selbst noch offen (`abKerze`).
        lastCandleTime: abKerze ?? entryTime,
        breakEvenDone: 0,
        // Unter welchem Stand die Position entstand — der Trade wird damit
        // gebucht, auch wenn die Instanz bis zum Schliessen eine neue
        // Version bekommt (FUN-L2-002, BUG-L2-004).
        paramsVersion: Number(instance.paramsVersion) || 1,
        ruleVersion: Number(instance.strategie?.regelFassung) || 0,
        // Papier und Schatten buchen direkt 'open'. ('pending' war die
        // Reservierung vor einer Live-Order — seit S13 gibt es keine.)
        status: 'open',
    }

    const isPg = knex.client.config.client === 'pg'
    try {
        const id = isPg
            ? (await knex('strategy_positions').insert(datensatz).returning('id'))[0]?.id
            : (await knex('strategy_positions').insert(datensatz))[0]
        return { ok: true, positionId: id, position: { ...datensatz, id } }
    } catch (e) {
        // Unique-Konflikt auf clientOrderId = der Trade läuft bereits
        if (/unique|constraint/i.test(e.message)) {
            return { ok: false, reason: 'duplicate_order', detail: clientOrderId }
        }
        throw e
    }
}

/**
 * Versionen, unter denen ein Trade gebucht wird: die der Position (beim
 * Eröffnen gemerkt). Altbestand ohne Eintrag fällt auf den Stand der Instanz
 * zurück — so wurde bis 31.10.2026 immer gebucht.
 */
function versionenDerPosition(row, instance) {
    return {
        paramsVersion: Number(row.paramsVersion) || Number(instance.paramsVersion) || 1,
        ruleVersion: Number(row.ruleVersion) || 0,
    }
}

/** DB-Zeile → Objekt, wie es der Fill-Simulator erwartet. */
export function zuPosition(row) {
    return {
        setupId: row.setupId,
        symbol: row.symbol,
        timeframe: row.timeframe,
        direction: row.direction,
        qty: Number(row.qty),
        entryPrice: Number(row.entryPrice),
        entryTime: Number(row.entryTime),
        stopLoss: Number(row.stopLoss),
        initialStopLoss: Number(row.initialStopLoss),
        takeProfit: Number(row.takeProfit),
        leverage: Number(row.leverage),
        notionalUsdt: Number(row.notionalUsdt),
        marginUsdt: Number(row.marginUsdt),
        feeOpen: Number(row.feeOpen),
        maePrice: Number(row.maePrice),
        mfePrice: Number(row.mfePrice),
        breakEvenDone: Boolean(row.breakEvenDone),
        // Teilausstieg aus der Zeile zurückholen. `initialQty` fällt bei alten
        // Zeilen auf die aktuelle Menge zurück — dort gab es keinen Teilausstieg,
        // also stimmt der Bezug für R weiterhin.
        partialDone: Boolean(row.partialDone),
        partialQty: Number(row.partialQty) || 0,
        partialPrice: Number(row.partialPrice) || 0,
        partialGross: Number(row.partialGross) || 0,
        partialFee: Number(row.partialFee) || 0,
        partialTime: Number(row.partialTime) || 0,
        initialQty: Number(row.initialQty) || Number(row.qty),
        // Splits, über die die Position schon umgerechnet wurde (Aktien-Futures; sonst leer)
        splits: leseSplitVermerk(row.splitsAngewendet),
        status: row.status,
    }
}

/** Erste Lücke nach `ab` in einer aufsteigenden Reihe: `{von, bis}` (Kerze davor, Kerze danach) oder null. */
export function ersteLuecke(kerzen, ab, kerzeMs, erlaubt = null) {
    if (!(kerzeMs > 0) || !(ab > 0)) return null
    let zuletzt = ab
    for (const k of kerzen) {
        if (k.t <= zuletzt) continue
        if (k.t > zuletzt + kerzeMs && !erlaubt?.(zuletzt, k.t)) return { von: zuletzt, bis: k.t }
        zuletzt = k.t
    }
    return null
}

function bisZurLuecke(kerzen, ab, kerzeMs, erlaubt) {
    const l = ersteLuecke(kerzen, ab, kerzeMs, erlaubt)
    return l ? kerzen.filter((k) => k.t <= l.von) : kerzen
}

/**
 * Schreibt alle offenen Positionen eines Symbols bis zur jüngsten Kerze fort.
 *
 * Es werden nur Kerzen NACH `lastCandleTime` ausgewertet — so wird keine Kerze
 * doppelt gezählt, und ein Neustart des Servers holt verpasste Kerzen sauber
 * nach, statt sie zu überspringen.
 *
 * Fehlt dazwischen eine Kerze, endet die Fortschreibung VOR der Lücke (Gegenaudit 06.1):
 * ein Stop in der fehlenden Strecke würde sonst nie ausgewertet. `lueckeErlaubt(von, bis)`
 * sagt, welche Lücken bestätigt sind (die Börse hat dort wirklich keine Kerzen); über sie
 * geht es hinweg, und die Lücken-Regel des Simulators bewertet die erste Kerze danach.
 *
 * @returns {Promise<Array>} die dabei geschlossenen Trades
 */
export async function stepPaperPositions({ instance, symbol, timeframe = '', candles, costs, breakEvenAtR, maxHoldMs = 0, sitzungsSchluss = false, partialTpR = 0, partialTpPct = 0, maintenanceMarginPct, lueckeErlaubt = null }) {
    const knex = getKnex()
    // NUR Papier und Schatten. Eine Live-Position hier fortzuschreiben würde
    // sie in der DB schliessen, während sie an der Börse weiterläuft — der
    // Simulator darf Live-Bestand niemals finalisieren. Live-Positionen werden
    // erst wieder verwaltet, wenn eine echte Broker-Abstimmung existiert.
    // Eine Instanz kann mehrere Zeiteinheiten gleichzeitig fahren. Dann gehören
    // die übergebenen Kerzen zu GENAU EINER davon — eine 1h-Position mit
    // 15m-Kerzen fortzuschreiben hiesse, sie zweimal je Takt zu bewerten und
    // ihren Zeitausstieg in der falschen Einheit zu messen.
    const offen = await knex('strategy_positions')
        .where({ instanceId: instance.id, symbol, status: 'open' })
        .modify((q) => { if (timeframe) q.where('timeframe', timeframe) })
        .whereIn('mode', ['paper', 'shadow'])

    const geschlossen = []

    for (const row of offen) {
        const pos = zuPosition(row)
        const ab = Number(row.lastCandleTime) || Number(row.entryTime) || 0
        const kerzeMs = isValidTimeframe(row.timeframe) ? timeframeMs(row.timeframe) : 0
        const neue = bisZurLuecke(candles.filter((k) => k.t > ab), ab, kerzeMs, lueckeErlaubt)
        if (!neue.length) continue

        let exit = null
        for (const k of neue) {
            const r = stepCandle(pos, k, {
                breakEvenAtR, maxHoldMs, sitzungsSchluss, partialTpR, partialTpPct, maintenanceMarginPct, costs,
                kerzeMs,
            })
            if (r.exit) { exit = r.exit; break }
        }

        if (!exit) {
            await knex('strategy_positions').where('id', row.id).update({
                stopLoss: pos.stopLoss,
                maePrice: pos.maePrice,
                mfePrice: pos.mfePrice,
                breakEvenDone: pos.breakEvenDone ? 1 : 0,
                // Teilausstieg muss einen Neustart überleben, sonst wird er doppelt genommen
                qty: pos.qty,
                partialDone: pos.partialDone ? 1 : 0,
                partialQty: Number(pos.partialQty) || 0,
                partialPrice: Number(pos.partialPrice) || 0,
                partialGross: Number(pos.partialGross) || 0,
                partialFee: Number(pos.partialFee) || 0,
                partialTime: Number(pos.partialTime) || 0,
                lastCandleTime: neue[neue.length - 1].t,
                updatedAt: knex.fn.now(),
            })
            continue
        }

        const funding = await echtesFunding(instance, pos, exit.time)
        const trade = closePosition(pos, exit, costs, funding === undefined ? {} : { funding })
        let doppelt = false
        await knex.transaction(async (trx) => {
            const beansprucht = await trx('strategy_positions')
                .where({ id: row.id, status: 'open' })
                .update({ status: 'closed', updatedAt: trx.fn.now() })
            if (!beansprucht) { doppelt = true; return }
            await trx('strategy_trades').insert({
                instanceId: instance.id,
                setupId: row.setupId,
                positionId: row.id,
                strategyId: instance.strategyId,
                mode: row.mode,
                broker: row.broker,
                symbol: row.symbol,
                timeframe: row.timeframe,
                direction: trade.direction,
                qty: trade.qty,
                notionalUsdt: trade.notionalUsdt,
                leverage: trade.leverage,
                entryPrice: trade.entryPrice,
                entryTime: trade.entryTime,
                exitPrice: trade.exitPrice,
                exitTime: trade.exitTime,
                stopLoss: trade.stopLoss,
                takeProfit: trade.takeProfit,
                grossPnl: trade.grossPnl,
                fees: trade.fees,
                funding: trade.funding,
                netPnl: trade.netPnl,
                rMultiple: trade.rMultiple,
                exitReason: trade.exitReason,
                maeR: trade.maeR,
                mfeR: trade.mfeR,
                holdingMinutes: trade.holdingMinutes,
                ...versionenDerPosition(row, instance),
            })
            await trx('strategy_positions').where('id', row.id).update({
                stopLoss: pos.stopLoss,
                maePrice: pos.maePrice,
                mfePrice: pos.mfePrice,
                lastCandleTime: exit.time,
                updatedAt: knex.fn.now(),
            })
            await trx('strategy_setups').where('id', row.setupId).update({
                status: 'closed', updatedAt: knex.fn.now(),
            })
        })

        if (!doppelt) geschlossen.push({ ...trade, positionId: row.id })
    }

    return geschlossen
}

/** Schliesst eine offene Position von Hand (Kill-Switch, Nutzer-Eingriff). */
export async function closePaperPositionManually({ instance, positionRow, price, time, costs, reason = 'manual' }) {
    // Eine Live-Position (vor S13) hier zu buchen wäre die gefährlichste Art
    // von Fehler: im Journal stünde ein geschlossener Trade, während die
    // Position an der Börse vielleicht WEITERLÄUFT. Seit der scharfe Handel
    // ausgelagert ist, gibt es keinen Weg mehr, das Schliessen zu bezeugen.
    if (positionRow.mode === 'live') {
        throw new Error('Live-Position kann nicht als Papier-Position geschlossen werden')
    }
    const knex = getKnex()
    const pos = zuPosition(positionRow)
    const funding = await echtesFunding(instance, pos, time)
    const trade = closePosition(pos, { price, reason, time }, costs, funding === undefined ? {} : { funding })

    await knex.transaction(async (trx) => {
        // Atomarer Claim: nur wer die Zeile von 'open' wegbewegt, darf den
        // Trade schreiben. HTTP-Route, Takt und Not-Aus können dieselbe
        // Position parallel lesen — ohne den Claim buchte jeder von ihnen.
        const beansprucht = await trx('strategy_positions')
            // 'closing' bleibt beanspruchbar: Altbestand aus der Zeit des
            // Stop-Wächters, der diesen Zwischenzustand setzte.
            .where('id', positionRow.id).whereIn('status', ['open', 'closing'])
            .update({ status: 'closed', updatedAt: trx.fn.now() })
        if (!beansprucht) throw new Error('Position ist bereits geschlossen')

        await trx('strategy_trades').insert({
            instanceId: instance.id,
            setupId: positionRow.setupId,
            positionId: positionRow.id,
            strategyId: instance.strategyId,
            mode: positionRow.mode,
            broker: positionRow.broker,
            symbol: positionRow.symbol,
            timeframe: positionRow.timeframe,
            direction: trade.direction,
            qty: trade.qty,
            notionalUsdt: trade.notionalUsdt,
            leverage: trade.leverage,
            entryPrice: trade.entryPrice,
            entryTime: trade.entryTime,
            exitPrice: trade.exitPrice,
            exitTime: trade.exitTime,
            stopLoss: trade.stopLoss,
            takeProfit: trade.takeProfit,
            grossPnl: trade.grossPnl,
            fees: trade.fees,
            funding: trade.funding,
            netPnl: trade.netPnl,
            rMultiple: trade.rMultiple,
            exitReason: reason,
            maeR: trade.maeR,
            mfeR: trade.mfeR,
            holdingMinutes: trade.holdingMinutes,
            ...versionenDerPosition(positionRow, instance),
        })
        await trx('strategy_setups').where('id', positionRow.setupId).update({
            status: 'closed', updatedAt: knex.fn.now(),
        })
    })

    return trade
}
