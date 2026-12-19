/**
 * Bitunix-Unterkonten: Historie über Haupt- und Unterkonten holen.
 *
 * Laut Bitunix-Doku (futures/position/get_history_positions, Stand 19.12.2026)
 * liefert `get_history_positions` OHNE `subAccountId` nur die Positionen des
 * Hauptkontos. Ein Unterkonto braucht seinen eigenen Aufruf mit
 * `subAccountId=<UID>`, mit dem Schlüssel des Hauptkontos. Bis v4.4.7 fehlte
 * dieser Aufruf: Trades von Unterkonten kamen nie ins Journal.
 * (`get_pending_positions` liefert dagegen ohne Parameter schon Haupt- und
 * Unterkonten. Darum standen offene Unterkonto-Positionen unter «Pendente
 * Trades», ihr Abschluss wurde aber nie gefunden.)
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
            throw new Error(r.msg || 'Bitunix API Fehler')
        }
        const seite = r?.data?.positionList || []
        alle.push(...seite)
        if (seite.length < limit) break
        skip += limit
        if (skip >= maxSkip) break
    }
    return alle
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

    if (mitHauptkonto) {
        const { startTime } = fenster(null)
        const haupt = await alleSeiten((skip, limit) => holeSeite(skip, limit, undefined, { startTime, endTime }), { maxSkip, pruefeCode: pruefeCodeHaupt })
        positionen.push(...haupt)
        ok.push(null)
    }

    for (const uid of unterkonten) {
        const { startTime } = fenster(uid)
        try {
            const liste = await alleSeiten((skip, limit) => holeSeite(skip, limit, uid, { startTime, endTime }), { maxSkip })
            for (const p of liste) positionen.push({ ...p, unterkonto: uid })
            ok.push(uid)
        } catch (e) {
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
