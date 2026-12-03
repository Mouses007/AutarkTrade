/**
 * Abgekündigte KI-Modelle in gespeicherten Wahlen ersetzen (01.12.2026).
 *
 * Idempotent, läuft bei jedem Start. Nur die Einstellungen, in denen eine
 * Modell-Wahl steht (Spaltennamen mit „model"/„modell"/„provider"/„aiTask"),
 * und die Hype-Radar-Einstellungen — Verbrauchs- und Kostenhistorie bleibt
 * unberührt, dort steht, was damals wirklich lief.
 *
 *   kimi-k2.6, kimi-k2.7, kimi-k2.7-code → kimi-k3.1-pro   K2-Reihe endet Ende 12/2026
 *   claude-fable-5-1                      → claude-fable-5-2  5.2 seit 09.11.2026, billiger
 *   gpt-4o-mini-transcribe                → gpt-transcribe    Abschaltung 26.02.2027
 *
 * OpenRouter-Kennungen (`moonshotai/kimi-k2.5`, `anthropic/claude-fable-5.1`)
 * fasst das bewusst nicht an: dort entscheidet der Katalog von OpenRouter.
 */
const ERSATZ = [
    // `anbieter/modell` (Aufgaben-Wahl) zählt mit; nur `moonshotai/…` ist OpenRouter
    [/(?<![\w.-])(?<!moonshotai\/)kimi-k2\.(?:6|7)(?:-code)?(?![\w.-])/g, 'kimi-k3.1-pro'],
    // Bindestrich-Form gibt es nur bei Anthropic direkt (OpenRouter schreibt `claude-fable-5.1`)
    [/(?<![\w.-])claude-fable-5-1(?![\w.-])/g, 'claude-fable-5-2'],
    [/(?<![\w.-])gpt-4o-mini-transcribe(?![\w.-])/g, 'gpt-transcribe'],
]

/** Text mit ersetzten Modell-IDs (unverändert, wenn keine vorkommt). */
export function ersetzeModelle(text) {
    if (typeof text !== 'string' || !text) return text
    let s = text
    for (const [muster, neu] of ERSATZ) s = s.replace(muster, neu)
    return s
}

const WAHL_SPALTE = /model|modell|provider|aitask/i

export async function migriereKiModelle(knex) {
    const s = await knex('settings').where('id', 1).first()
    if (s) {
        const aenderung = {}
        for (const [spalte, wert] of Object.entries(s)) {
            if (!WAHL_SPALTE.test(spalte) || typeof wert !== 'string') continue
            const neu = ersetzeModelle(wert)
            if (neu !== wert) aenderung[spalte] = neu
        }
        if (Object.keys(aenderung).length) {
            await knex('settings').where('id', 1).update(aenderung)
            console.log(` -> KI-Modelle: abgekündigte Wahl ersetzt (${Object.keys(aenderung).join(', ')})`)
        }
    }
    if (await knex.schema.hasTable('hype_settings')) {
        for (const z of await knex('hype_settings').select('schluessel', 'wert')) {
            const neu = ersetzeModelle(z.wert)
            if (neu !== z.wert) {
                await knex('hype_settings').where('schluessel', z.schluessel).update({ wert: neu })
                console.log(` -> KI-Modelle: Hype-Radar „${z.schluessel}" umgestellt`)
            }
        }
    }
}
