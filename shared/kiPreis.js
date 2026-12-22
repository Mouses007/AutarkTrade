/**
 * Preis eines KI-Modells in einer Preistabelle finden — rein, für Server und Browser.
 *
 * Gegenaudit K3: OpenRouter schreibt die Version mit Punkt (`anthropic/claude-haiku-5.5`),
 * Anthropic mit Bindestrich. Die Teilsuche traf darum `claude-haiku` und rechnete das
 * Zehnfache — und diese Zahl zehrt am Tagesbudget der Strategie-Agenten. Jetzt: erst exakt,
 * dann ohne Anbieter-Vorsatz und bei Claude mit Bindestrichen, erst dann die Teilsuche.
 * Bewusst NICHT «der längste Teilname»: `claude-fable-5.2` träfe damit `claude-fable-5`.
 *
 * @returns {[number, number]|null} [Eingabe, Ausgabe] in USD je Million Token, null = unbekannt
 */
export function preisAus(tabelle, model) {
    const voll = String(model || '').trim()
    if (!voll || !tabelle) return null
    if (/:free$/.test(voll)) return [0, 0]
    const ohneVorsatz = voll.slice(voll.lastIndexOf('/') + 1)
    const name = /^claude-/.test(ohneVorsatz) ? ohneVorsatz.replace(/(\d)\.(\d)/g, '$1-$2') : ohneVorsatz
    for (const k of [name, voll]) if (Object.hasOwn(tabelle, k)) return tabelle[k]
    for (const n of [name, voll]) {
        const treffer = Object.keys(tabelle).find((k) => n.includes(k))
        if (treffer) return tabelle[treffer]
    }
    return null
}
