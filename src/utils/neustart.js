/**
 * Server neu starten und auf den NEUEN Prozess warten — Einrichtung und Einstellungen › Datenbank.
 *
 * Gegenaudit 21a: Die Einrichtung schickte den Neustart ohne Bestätigungs-Token. Der Server
 * lehnte ab, die Seite fragte nach «ist er wieder da?», traf den alten Prozess und meldete
 * Erfolg — auf der alten Datenbank. Jetzt zählt erst eine andere Prozess-Kennung.
 */
import axios from 'axios'

const prozess = async () => (await axios.get('/api/setup/status', { timeout: 5000 })).data?.prozess || ''

/** @returns {Promise<{ok: true}|{ok: false, grund: 'nurLokal'|'abgelehnt'|'keineAntwort', meldung?: string}>} */
export async function neustartUndWarten({ versuche = 40, pauseMs = 1500 } = {}) {
    let vorher
    try {
        vorher = await prozess()
        const { data } = await axios.get('/api/restart/token')
        await axios.post('/api/restart', { confirmToken: data?.token })
    } catch (e) {
        if (e.response) return { ok: false, grund: e.response.status === 403 ? 'nurLokal' : 'abgelehnt', meldung: e.response.data?.error }
        if (vorher === undefined) return { ok: false, grund: 'keineAntwort' }
        // Verbindung weg, während der Neustart lief: weiter warten
    }
    for (let i = 0; i < versuche; i++) {
        await new Promise((r) => setTimeout(r, pauseMs))
        try { const jetzt = await prozess(); if (jetzt && jetzt !== vorher) return { ok: true } } catch { /* noch nicht zurück */ }
    }
    return { ok: false, grund: 'keineAntwort' }
}
