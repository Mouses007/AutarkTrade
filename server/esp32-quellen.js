/**
 * Offene Positionen je Börse für die Anzeigegeräte — mit Zustand je Quelle.
 *
 * Gegenaudit G1: Fiel eine Börse aus, lieferte die Sammelroute einfach keine
 * Positionen von ihr, und jedes Gerät schrieb «Keine offenen Positionen», obwohl
 * welche offen waren. Jetzt drei Fälle: `ok` mit Liste (auch leer), nicht
 * eingerichtet (kein Eintrag) und ausgefallen (`ok: false`). Beim Ausfall steht der
 * letzte gute Bestand höchstens MAX_ALTER_MS lang weiter da, je Position mit
 * `veraltet: true` — danach leer, aber weiterhin als Ausfall gemeldet.
 *
 * Ältere Firmware übergeht die Zusatzfelder. Rein bis auf den Merker.
 */
export const MAX_ALTER_MS = 30 * 60_000
const NAMEN = { bitunix: 'Bitunix', bitget: 'Bitget', pionex: 'Pionex' }

export function erstelleQuellen({ maxAlterMs = MAX_ALTER_MS } = {}) {
    const letzter = new Map()   // broker → { liste, stand, konto }
    return {
        /**
         * @param {string} broker
         * @param {() => Promise<{konto: string, laden: () => Promise<object[]>}|null>} zugang
         *        null = Börse nicht eingerichtet; `konto` trennt den Merker beim Schlüsselwechsel
         * @returns {Promise<{liste: object[], quelle: {ok: boolean, stand: number|null}|null}>}
         */
        async hole(broker, zugang, jetzt = Date.now()) {
            let konto = null
            try {
                const z = await zugang()
                if (!z) { letzter.delete(broker); return { liste: [], quelle: null } }
                konto = z.konto
                const liste = await z.laden()
                if (!Array.isArray(liste)) throw new Error('Antwort ohne Positionsliste')
                letzter.set(broker, { liste, stand: jetzt, konto })
                return { liste, quelle: { ok: true, stand: jetzt } }
            } catch (e) {
                console.warn(`ESP32 ${broker}:`, e.message)
                const alt = letzter.get(broker)
                const gilt = alt && (konto == null || alt.konto === konto) && jetzt - alt.stand <= maxAlterMs
                return {
                    liste: gilt ? alt.liste.map((p) => ({ ...p, veraltet: true })) : [],
                    quelle: { ok: false, stand: gilt ? alt.stand : null },
                }
            }
        },
    }
}

/** Namen der ausgefallenen Börsen als kurzer Text für die Displays («Bitunix, Pionex»), leer = alles da. */
export function ausfallText(quellen) {
    return Object.entries(quellen || {}).filter(([, q]) => q && !q.ok).map(([b]) => NAMEN[b] || b).join(', ')
}

/**
 * Börse, deren Kennzahlen in den Hauptfeldern stehen (Gegenaudit G3): die mit Startsaldo,
 * sonst die mit den meisten Handelstagen. Bis dahin stand fest «bitunix» — wer nur Bitget
 * oder Pionex nutzt, sah auf den drei ESP32-Anzeigen überall 0.
 *
 * @param {object} balances  settings.balances
 * @param {object} anzahl    broker → Zahl der gespeicherten Zeilen
 */
export function hauptBoerse(balances, anzahl) {
    const reihe = ['bitunix', 'bitget', 'pionex']
    const mitSaldo = reihe.find((b) => parseFloat(balances?.[b]?.start || 0) > 0)
    if (mitSaldo) return mitSaldo
    // Gleichstand: die feste Reihenfolge entscheidet, damit die Anzeige nicht springt
    return reihe.reduce((a, b) => ((anzahl?.[b] || 0) > (anzahl?.[a] || 0) ? b : a))
}
