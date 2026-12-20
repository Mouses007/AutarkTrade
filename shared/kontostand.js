/**
 * Kontostand einer Börse — die Regel der Dashboard-Karte „Kontostand"
 * (Spezifikation ansichten.md B.5), hier, damit Journal und KI-Agent dieselbe
 * Funktion rechnen. Bis 10/2026 nahm der Agent bei einem Börseneintrag ohne
 * `start` die alte Sammel-Einzahlung `startBalance`, das Journal 0.
 *
 * Rein, Browser und Server.
 */
const zahl = (x) => {
    const n = Number(x)
    return Number.isFinite(n) ? n : 0
}

/**
 * Der Bonus geht nur in den angezeigten Stand ein, damit er mit dem Wallet
 * übereinstimmt; Performance bleibt bonusfrei, sonst sähe ein geschenkter
 * Bonus wie Handelserfolg aus. Ohne Start-Einzahlung: null (kein Stand).
 */
export function kontostand({ benutzer, broker, allTimeNetPnL, positionen, bonus }) {
    const b = broker || 'bitunix'
    const eintrag = benutzer?.balances?.[b]
    const start = eintrag ? zahl(eintrag.start) : zahl(benutzer?.startBalance)
    if (start === 0) return null
    let unrealisiert = 0
    for (const p of positionen || []) {
        if (p?.status !== 'open') continue
        if (p.broker && p.broker !== b) continue
        // Positionen eines Unterkontos gehören nicht ins Wallet des Hauptkontos
        if (unterkontoVon(p)) continue
        const u = Number(p.unrealizedPNL)
        if (Number.isFinite(u)) unrealisiert += u
    }
    const offenVerbucht = offenVerbuchtSumme(positionen, b)
    const B = zahl(bonus)
    const aktuell = start + zahl(allTimeNetPnL) + unrealisiert + offenVerbucht + B
    const pnl = aktuell - start - B
    const performance = start > 0 ? ((aktuell - B) / start - 1) * 100 : 0
    return { start, unrealisiert, offenVerbucht, bonus: B, aktuell, pnl, performance }
}

/**
 * Was eine OFFENE Bitunix-Position dem Wallet schon belastet oder gutgeschrieben
 * hat: Eröffnungsgebühr, Funding und das Ergebnis von Teilschliessungen. Bitunix
 * liefert es als `realizedPNL` der offenen Position (gemessen 19.12.2026: −0,277
 * und −0,365 bei zwei frischen Positionen). Das Journal bucht es erst beim
 * Schliessen; ohne diesen Posten zeigte der Stand während der Laufzeit zu viel,
 * und ein «Sync» in dieser Zeit schrieb den Betrag in den Startwert, wo er beim
 * Schliessen ein zweites Mal abging (Audit M3). 0 für andere Börsen.
 */
export function offenVerbucht(p) {
    if (p?.status !== 'open') return 0
    if (p.broker && p.broker !== 'bitunix') return 0
    const roh = p.bitunixData?.realizedPNL
    if (roh === undefined || roh === null || roh === '') return 0
    return zahl(roh)
}

/** Summe über die offenen Positionen des HAUPTKONTOS einer Börse. */
export function offenVerbuchtSumme(positionen, broker) {
    const b = broker || 'bitunix'
    let summe = 0
    for (const p of positionen || []) {
        if (p?.broker && p.broker !== b) continue
        if (!p?.broker && b !== 'bitunix') continue
        if (unterkontoVon(p)) continue
        summe += offenVerbucht(p)
    }
    return summe
}

/**
 * Σ Netto aller Tageszeilen einer Börse OHNE die Trades von Unterkonten: die
 * liegen in einem anderen Wallet. Für «Start = Wallet − Σ Netto» an beiden
 * Stellen, die den Startwert aus der API berechnen (bis 4.4.8 zog die
 * Einstellungsseite die Unterkonto-Trades nicht ab, Audit 19.12.2026, Z1).
 */
export function nettoHauptkonto(tage) {
    let summe = 0
    for (const tag of tage || []) {
        if (tag?.pAndL && typeof tag.pAndL === 'object') {
            const np = Number(tag.pAndL.netProceeds)
            if (Number.isFinite(np)) summe += np
        }
        for (const trade of Array.isArray(tag?.trades) ? tag.trades : []) {
            const netto = Number(trade?.netProceeds)
            if (trade?.unterkonto && Number.isFinite(netto)) summe -= netto
        }
    }
    return summe
}

/** UID des Unterkontos einer offenen Position ('' = Hauptkonto). */
export function unterkontoVon(p) {
    return String(p?.unterkonto || p?.bitunixData?.unterkonto || '')
}

/**
 * ERRECHNETER Stand eines Bitunix-Unterkontos: die Börse gibt ihn nicht
 * heraus. `betrag` ist, was das Unterkonto zum Zeitpunkt `seit` (Sekunden)
 * hatte; dazu kommen die Netto-Ergebnisse der Trades, die danach schlossen,
 * und das offene Ergebnis. Überweisungen zwischen den Konten kennt die
 * Rechnung nicht: danach setzt der Nutzer den Stand neu.
 *
 * @param {{betrag:number, seit:number}|null} konto
 * @param {Array<[number, number]>} ergebnisse  [Schlusszeit in Sekunden, netto]
 * @returns {null|{start, realisiert, unrealisiert, offenVerbucht, aktuell, trades}}
 */
export function unterkontoStand({ uid, konto, ergebnisse, positionen }) {
    if (!konto || !Number.isFinite(Number(konto.betrag))) return null
    const start = zahl(konto.betrag)
    const seit = zahl(konto.seit)
    let realisiert = 0
    let trades = 0
    for (const [zeit, netto] of ergebnisse || []) {
        if (!(Number(zeit) >= seit)) continue
        realisiert += zahl(netto)
        trades += 1
    }
    let unrealisiert = 0
    let verbucht = 0
    for (const p of positionen || []) {
        if (p?.status !== 'open' || unterkontoVon(p) !== String(uid)) continue
        unrealisiert += zahl(p.unrealizedPNL)
        verbucht += offenVerbucht(p)
    }
    return { start, realisiert, unrealisiert, offenVerbucht: verbucht, aktuell: start + realisiert + unrealisiert + verbucht, trades }
}
