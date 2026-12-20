/**
 * Bitunix-Unterkonten: Historie über Haupt- und Unterkonten holen.
 *
 * Laut Bitunix-Doku (futures/position/get_history_positions, Stand 19.12.2026)
 * liefert `get_history_positions` OHNE `subAccountId` nur die Positionen des
 * Hauptkontos. Ein Unterkonto braucht seinen eigenen Aufruf mit
 * `subAccountId=<UID>`, mit dem Schlüssel des Hauptkontos. Bis v4.4.7 fehlte
 * dieser Aufruf: Trades von Unterkonten kamen nie ins Journal.
 * (`get_pending_positions` nimmt `includeSubAccounts=true` für die offenen
 * Positionen der Unterkonten, siehe `markiereUnterkonten`. Am 19.12.2026 war
 * keine Unterkonto-Position offen: mit und ohne Parameter kamen dieselben
 * zwei des Hauptkontos, die Wirkung des Parameters ist also nicht gemessen.)
 *
 * Rein bis auf die eingespeiste Seitenquelle, damit ohne Netz prüfbar
 * (`__selftest-bitunix-konten.mjs`).
 */

/**
 * UIDs aus dem Einstellungsfeld: Komma, Leerzeichen oder Zeilenumbruch trennen.
 * Nur Ziffern zählen (Bitunix: int64), Doppelte fallen weg, Reihenfolge bleibt.
 */
export function bitunixUnterkonten(text) {
    const roh = String(text ?? '').split(/[\s,;]+/).map(s => s.trim()).filter(Boolean)
    const gesehen = new Set()
    const uids = []
    for (const s of roh) {
        if (!/^\d{1,19}$/.test(s) || gesehen.has(s)) continue
        gesehen.add(s)
        uids.push(s)
    }
    return uids
}

/** Ungültige Einträge im Einstellungsfeld (zum Abweisen beim Speichern). */
export function ungueltigeUnterkonten(text) {
    return String(text ?? '').split(/[\s,;]+/).map(s => s.trim()).filter(s => s && !/^\d{1,19}$/.test(s))
}

/** Gespeicherte Importstände der Unterkonten `{ uid: ms }`; kaputt = leer. */
export function leseUnterkontoStaende(json) {
    if (!json) return {}
    try {
        const o = typeof json === 'string' ? JSON.parse(json) : json
        if (!o || typeof o !== 'object' || Array.isArray(o)) return {}
        const aus = {}
        for (const [k, v] of Object.entries(o)) {
            const n = Number(v)
            if (Number.isFinite(n) && n > 0) aus[k] = n
        }
        return aus
    } catch {
        return {}
    }
}

/**
 * Die Geldfelder einer geschlossenen Bitunix-Position, der EINE Kanon:
 * `realizedPNL` ist das Wallet-Delta, Handelsgebühr und Funding schon drin
 * (Funding negativ = bezahlt). An 12 Positionen gegen ihre Fills belegt
 * (Audit 19.12.2026): realizedPNL = Σ Fill-Ergebnis − Σ Gebühren + Funding.
 */
export function bitunixBetraege(p) {
    const netto = parseFloat(p?.realizedPNL || 0)
    const tradingFee = Math.abs(parseFloat(p?.fee || 0))
    const fundingFee = parseFloat(p?.funding || 0)
    return { netto, brutto: netto + tradingFee - fundingFee, tradingFee, fundingFee }
}

/**
 * Importstände der Unterkonten nach einem gespeicherten Schnell-Import:
 * `bis` für jedes eingetragene Unterkonto, ausser es steht in `fehlerUids`
 * (dann bleibt sein alter Stand). Ausgetragene fallen weg.
 */
export function staendeNachImport(unterkonten, staende, fehlerUids, bis) {
    const fehler = new Set((Array.isArray(fehlerUids) ? fehlerUids : []).map(String))
    const neu = {}
    for (const uid of unterkonten) {
        if (!fehler.has(uid)) neu[uid] = Math.max(bis, staende[uid] || 0)
        else if (staende[uid]) neu[uid] = staende[uid]
    }
    return neu
}

/**
 * Alle Seiten eines Kontos. `lade(skip, limit)` liefert die Bitunix-Antwort.
 * `code !== 0` wirft mit dem Wortlaut der Börse. `maxSkip` kappt eine kaputte
 * API, die immer volle Seiten liefert.
 */
export async function alleSeiten(lade, { maxSkip = Infinity, pruefeCode = true } = {}) {
    const alle = []
    const limit = 100
    let skip = 0
    for (;;) {
        const r = await lade(skip, limit)
        if (pruefeCode && r && r.code !== undefined && Number(r.code) !== 0) {
            const e = new Error(r.msg || 'Bitunix API Fehler')
            e.code = Number(r.code)
            throw e
        }
        const seite = r?.data?.positionList || []
        alle.push(...seite)
        if (seite.length < limit) break
        skip += limit
        if (skip >= maxSkip) break
    }
    return alle
}

/** Gehört die UID zum Schlüssel selbst? Eine Position ohne Fenster genügt. */
async function istEigenesKonto(holeSeite, uid) {
    try {
        const r = await holeSeite(0, 1, undefined, {})
        const p = r?.data?.positionList?.[0]
        return p?.subAccountId != null && String(p.subAccountId) === uid
    } catch {
        return false
    }
}

/**
 * Offene Positionen: mit `includeSubAccounts=true` kommen auch die der
 * Unterkonten (nicht gemessen, siehe Dateikopf). Markiert Positionen eingetragener Unterkonten mit `unterkonto`.
 */
export function markiereUnterkonten(positionen, unterkonten) {
    const set = new Set(unterkonten)
    return (positionen || []).map((p) => {
        const sub = p?.subAccountId != null ? String(p.subAccountId) : ''
        if (sub && set.has(sub)) return { ...p, unterkonto: sub }
        // Eine alte Kennung nicht stehen lassen (die Zeile wird im Browser gespeichert)
        if (p && 'unterkonto' in p) { const { unterkonto: _weg, ...rest } = p; return rest }
        return p
    })
}

/**
 * Historie von Haupt- und allen Unterkonten.
 *
 * `holeSeite(skip, limit, subAccountId)`: `subAccountId` ist `undefined` fürs
 * Hauptkonto. `startJeKonto(uid|null)` gibt den Start des Fensters je Konto
 * (Unterkonten haben eigene Importstände: ein neu eingetragenes Unterkonto
 * soll nicht erst ab dem letzten Import des Hauptkontos zählen).
 *
 * Positionen eines Unterkontos tragen danach `unterkonto: '<UID>'`.
 *
 * Fehler: Das Hauptkonto wirft wie bisher (`pruefeCodeHaupt: false` = eine
 * Antwort mit `code !== 0` zählt dort als leer, wie in der Live-Sitzung bisher). Ein Unterkonto, das scheitert (falsche
 * UID, keine Berechtigung), steht in `fehler`. Die anderen Konten kommen
 * trotzdem an, und der Aufrufer schreibt den Importstand des gescheiterten nicht
 * fort, damit der nächste Import es wieder versucht.
 */
export async function historieAllerKonten({ unterkonten = [], holeSeite, startJeKonto, endTime, maxSkip, mitHauptkonto = true, pruefeCodeHaupt = true }) {
    const positionen = []
    const ok = []
    const fehler = []
    const fenster = (uid) => {
        const s = startJeKonto ? startJeKonto(uid) : undefined
        return { startTime: s, endTime }
    }

    // Kennung des Kontos, dem der Schlüssel gehört: Bitunix trägt sie als
    // `subAccountId` an jeder Position. Diese UID als «Unterkonto» abzufragen
    // beantwortet Bitunix mit 10002 «Parameter error» (gemessen 19.12.2026).
    const eigene = new Set()
    if (mitHauptkonto) {
        const { startTime } = fenster(null)
        const haupt = await alleSeiten((skip, limit) => holeSeite(skip, limit, undefined, { startTime, endTime }), { maxSkip, pruefeCode: pruefeCodeHaupt })
        positionen.push(...haupt)
        for (const p of haupt) if (p?.subAccountId != null && p.subAccountId !== '') eigene.add(String(p.subAccountId))
        ok.push(null)
    }

    for (const uid of unterkonten) {
        if (eigene.has(uid)) { ok.push(uid); continue }
        const { startTime } = fenster(uid)
        try {
            const liste = await alleSeiten((skip, limit) => holeSeite(skip, limit, uid, { startTime, endTime }), { maxSkip })
            for (const p of liste) positionen.push({ ...p, unterkonto: uid })
            ok.push(uid)
        } catch (e) {
            // 10002 kann heissen: die UID ist das eigene Konto, nur hatte es im
            // Fenster keine Position. Einmal ohne Fenster nachsehen.
            if (e?.code === 10002 && mitHauptkonto && await istEigenesKonto(holeSeite, uid)) { ok.push(uid); continue }
            fehler.push({ uid, meldung: e?.message || String(e) })
        }
    }

    // Dieselbe Position zweimal (z.B. falls Bitunix ein Unterkonto auch im
    // Hauptkonto-Aufruf führt): die erste gewinnt, die Unterkonto-Kennung bleibt.
    const gesehen = new Map()
    for (const p of positionen) {
        const id = String(p.positionId ?? '')
        if (!id) continue
        const vorher = gesehen.get(id)
        if (!vorher) gesehen.set(id, p)
        else if (!vorher.unterkonto && p.unterkonto) gesehen.set(id, { ...vorher, unterkonto: p.unterkonto })
    }
    const ohneId = positionen.filter(p => !String(p.positionId ?? ''))
    return { positionen: [...gesehen.values(), ...ohneId], ok, fehler }
}

/**
 * Ausgangsstand je Unterkonto für den ERRECHNETEN Kontostand. Bitunix gibt
 * den Kontostand eines Unterkontos über keinen Endpunkt heraus (gemessen
 * 19.12.2026: futures/account ignoriert jede Kontoangabe, die Steuerdaten
 * führen nur «Main»). Der Nutzer trägt deshalb ein, was das Unterkonto zu
 * einem Zeitpunkt hatte: `{uid: {betrag, seit}}`, `seit` in Sekunden. Ab
 * `seit` rechnet das Journal die Ergebnisse dazu (`shared/kontostand.js`).
 */
export function leseUnterkontoKonten(json) {
    let roh
    try { roh = typeof json === 'string' ? JSON.parse(json || '{}') : (json || {}) } catch { roh = {} }
    const aus = {}
    for (const [uid, k] of Object.entries(roh && typeof roh === 'object' ? roh : {})) {
        if (!/^\d{1,19}$/.test(uid)) continue
        const eintrag = {}
        const betrag = k?.betrag == null ? NaN : Number(k.betrag)
        const seit = Number(k?.seit)
        if (Number.isFinite(betrag) && betrag >= 0 && seit > 0) Object.assign(eintrag, { betrag, seit: Math.floor(seit) })
        const name = unterkontoName(k?.name)
        if (name) eintrag.name = name
        if (Object.keys(eintrag).length) aus[uid] = eintrag
    }
    return aus
}

/**
 * Neuer Ausgangsstand ab `jetztSek`; `betrag` leer/null löscht ihn.
 * @returns {{konten: object}|{fehler: string}}
 */
export function setzeUnterkontoKonto(konten, uid, betrag, jetztSek) {
    const neu = { ...leseUnterkontoKonten(konten) }
    const name = neu[uid]?.name
    if (betrag === null || betrag === undefined || betrag === '') {
        if (name) neu[uid] = { name }
        else delete neu[uid]
        return { konten: neu }
    }
    const wert = typeof betrag === 'string' ? Number(betrag.trim().replace(',', '.')) : Number(betrag)
    if (!Number.isFinite(wert) || wert < 0 || wert > 1e12) return { fehler: 'betrag' }
    neu[uid] = { ...(name ? { name } : {}), betrag: wert, seit: Math.floor(jetztSek) }
    return { konten: neu }
}

/** Anzeigename eines Unterkontos: eine Zeile, höchstens 40 Zeichen. */
export function unterkontoName(roh) {
    return String(roh ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40)
}

/** Name setzen oder (leer) löschen; der Ausgangsstand bleibt, wie er ist. */
export function setzeUnterkontoName(konten, uid, roh) {
    const neu = { ...leseUnterkontoKonten(konten) }
    const { name: _alt, ...rest } = neu[uid] || {}
    const name = unterkontoName(roh)
    const eintrag = { ...(name ? { name } : {}), ...rest }
    if (Object.keys(eintrag).length) neu[uid] = eintrag
    else delete neu[uid]
    return neu
}
