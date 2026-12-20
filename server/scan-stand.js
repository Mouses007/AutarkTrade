/**
 * Scan- und Importstand der Börsen (`lastHistoryScan`, `lastApiImport`).
 *
 * Bis 4.4.8 schrieb der Server den Stand fort, sobald er die Positionen an den
 * Browser geliefert hatte. Gespeichert wird aber erst im Browser: brach der ab
 * (Tab zu, Netzfehler, Fehler bei einer Position), kam der Rest nie wieder.
 * Audit 19.12.2026 (H1, Z2): neun Bitunix-Positionen fehlten so im Journal.
 *
 * Jetzt liefert die Abrufroute nur `bis` mit, und der Browser meldet nach dem
 * Speichern zurück (`…/bestaetigt`). Ohne Rückmeldung fragt der nächste Lauf
 * dasselbe Fenster noch einmal ab; die Dedup über die `positionId` verhindert
 * Doppelte.
 *
 * Rein bis auf `schreibeStandVor`, Selbsttest `__selftest-scan-stand.mjs`.
 */

/** Weiter als das reicht ein unvollständiger Lauf nicht zurück (ms). */
export const RUECKHALT_MS = 7 * 24 * 60 * 60 * 1000

/**
 * `bis` aus der Rückmeldung des Browsers: Millisekunden, nicht in der Zukunft
 * (eine Minute Uhrenabweichung geduldet). Sonst `null`.
 */
export function gueltigesBis(roh, jetzt = Date.now()) {
    const n = typeof roh === 'string' && /^\d{13}$/.test(roh) ? Number(roh) : roh
    if (typeof n !== 'number' || !Number.isSafeInteger(n)) return null
    if (n < 1000000000000 || n > jetzt + 60000) return null
    return n
}

/**
 * Bis wohin der Stand nach diesem Lauf gelten darf. Vollständig: bis zum Ende
 * des Fensters. Unvollständig (ein Konto oder eine Teilquelle scheiterte): er
 * bleibt stehen, damit der nächste Lauf es wieder versucht, aber höchstens
 * `RUECKHALT_MS` zurück. Ein dauerhaft scheiterndes Unterkonto (falsche UID)
 * liesse das Fenster sonst mit jedem Lauf wachsen.
 */
export function bisNachLauf({ startTime, endTime, vollstaendig }) {
    if (vollstaendig) return endTime
    return Math.max(startTime, endTime - RUECKHALT_MS)
}

/** Schreibt den Stand nur VORWÄRTS (zwei Geräte, vertauschte Rückmeldungen). */
export async function schreibeStandVor(knex, tabelle, spalte, bis) {
    return knex(tabelle).where('id', 1)
        .where((q) => q.whereNull(spalte).orWhere(spalte, '<', bis))
        .update({ [spalte]: bis })
}

/**
 * Route `POST <pfad>`: nimmt `{bis}` entgegen und schreibt den Stand vor.
 * `danach(knex, bis, body)` für Zusätze (Importstände der Unterkonten).
 */
export function bestaetigtRoute(app, pfad, { getKnex, tabelle, spalte, danach }) {
    app.post(pfad, async (req, res) => {
        try {
            const bis = gueltigesBis(req.body?.bis)
            if (bis === null) return res.status(400).json({ ok: false, error: 'bis ungültig' })
            const knex = getKnex()
            await schreibeStandVor(knex, tabelle, spalte, bis)
            if (danach) await danach(knex, bis, req.body || {})
            res.json({ ok: true })
        } catch (error) {
            res.status(500).json({ ok: false, error: 'Interner Serverfehler' })
        }
    })
}
