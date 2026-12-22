/**
 * Der Journal-Tag: Mitternacht der eingestellten Zeitzone (`settings.timeZone`), in Sekunden.
 *
 * Entscheid E2 (21.12.2026), Gegenaudit 14.1: Bis dahin stempelten alle Importwege die
 * UTC-Mitternacht der Schlusszeit. In Zürich landete ein Trade, der um 00:15 schloss, am
 * Vortag und fiel aus dem Filter seines Tages; in New York war fast der ganze Tag verschoben.
 * Der Bestand wird umgestellt von `server/migrationen/journal-tag.js`.
 *
 * Rein, Browser und Server, ohne dayjs.
 */
const formate = new Map()
function teile(ms, zone) {
    let f = formate.get(zone)
    if (!f) {
        f = new Intl.DateTimeFormat('en-CA', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
        formate.set(zone, f)
    }
    const t = {}
    for (const p of f.formatToParts(new Date(ms))) t[p.type] = p.value
    return t
}

/** Kalendertag `JJJJ-MM-TT` eines Zeitpunkts (ms) in der Zone. */
export function tagIn(ms, zone) {
    const t = teile(ms, zone)
    return `${t.year}-${t.month}-${t.day}`
}

/** Versatz der Zone zu UTC in ms zum Zeitpunkt `ms`. */
function versatz(ms, zone) {
    const t = teile(ms, zone)
    return Date.UTC(Number(t.year), Number(t.month) - 1, Number(t.day), Number(t.hour), Number(t.minute), Number(t.second)) - Math.floor(ms / 1000) * 1000
}

/** Beginn eines Kalendertags `JJJJ-MM-TT` in der Zone, in Sekunden. */
export function beginnVon(datum, zone) {
    const [j, m, t] = String(datum).split('-').map(Number)
    const alsUtc = Date.UTC(j, m - 1, t)
    let ms = alsUtc - versatz(alsUtc, zone)
    ms = alsUtc - versatz(ms, zone)
    // Beginnt der Tag wegen der Sommerzeit erst um 01:00 (z. B. Beirut), liegt 00:00 noch am Vortag
    while (tagIn(ms, zone) < datum) ms += 30 * 60_000
    return Math.floor(ms / 1000)
}

/** Journal-Tag (Sekunden) eines Zeitpunkts in ms. */
export const journalTagVon = (ms, zone) => beginnVon(tagIn(ms, zone), zone)
