/**
 * Selbsttest: Zustand je Börse für die Anzeigegeräte und Alarmarten je Gerät
 * (Gegenaudit G1, G3, 23a). Ohne Netz und Datenbank.
 *
 * Aufruf: node server/__selftest-esp32-quellen.mjs
 */
import { erstelleQuellen, ausfallText, hauptBoerse, MAX_ALTER_MS } from './esp32-quellen.js'
import { geraetNimmt, pruefeGeraet } from './esp32-push.js'
import { b64url } from './webpush.js'
import crypto from 'node:crypto'

console.warn = () => { }
let ok = 0, fehl = 0
const p = (name, bed, zusatz = '') => {
    if (bed) { ok++; console.log(`  ✓ ${name}`) } else { fehl++; console.error(`  ✗ ${name}${zusatz ? ' — ' + zusatz : ''}`) }
}
const T = 1_790_000_000_000
const q = erstelleQuellen()
const da = (liste, konto = 'a') => async () => ({ konto, laden: async () => liste })
const weg = (konto = 'a') => async () => ({ konto, laden: async () => { throw new Error('Zeitüberschreitung') } })

const a = await q.hole('bitunix', da([{ symbol: 'BTCUSDT' }]), T)
p('Position da: ok, nicht veraltet', a.quelle.ok && a.liste.length === 1 && !a.liste[0].veraltet)
const b = await q.hole('bitunix', weg(), T + 60_000)
p('Ausfall: letzter Bestand mit veraltet, Quelle nicht ok, alter Stand', !b.quelle.ok && b.quelle.stand === T && b.liste.length === 1 && b.liste[0].veraltet === true)
const c = await q.hole('bitget', da([]), T + 60_000)
p('zweite Börse bleibt unberührt und ist gültig leer', c.quelle.ok && c.liste.length === 0)
p('Ausfalltext nennt nur die ausgefallene', ausfallText({ bitunix: b.quelle, bitget: c.quelle }) === 'Bitunix' && ausfallText({ bitget: c.quelle }) === '')
const d = await q.hole('bitunix', weg(), T + MAX_ALTER_MS + 1)
p('zu alter Bestand wird nicht mehr gezeigt, der Ausfall schon', d.liste.length === 0 && d.quelle.ok === false && d.quelle.stand === null)
const e = await q.hole('bitunix', da([]), T + 120_000)
p('danach gültig leer: ok ohne Positionen', e.quelle.ok && e.liste.length === 0)
await q.hole('pionex', da([{ symbol: 'X' }], 'alt'), T)
p('anderes Konto: kein Bestand des alten', (await q.hole('pionex', weg('neu'), T + 1000)).liste.length === 0)
p('nicht eingerichtet: keine Quelle', (await q.hole('pionex', async () => null, T)).quelle === null)
p('Antwort ohne Liste ist ein Ausfall', (await q.hole('bitget', da(undefined), T)).quelle.ok === false)

p('nur Bitget ohne Startsaldo → bitget', hauptBoerse({}, { bitunix: 0, bitget: 3, pionex: 0 }) === 'bitget')
p('nur Pionex → pionex', hauptBoerse({}, { pionex: 1 }) === 'pionex')
p('Startsaldo geht vor', hauptBoerse({ bitunix: { start: 500 } }, { bitunix: 1, bitget: 90 }) === 'bitunix' && hauptBoerse({ pionex: { start: '10' } }, { bitunix: 5 }) === 'pionex')
p('Gleichstand und gar nichts → feste Reihenfolge', hauptBoerse({}, { bitunix: 2, bitget: 2 }) === 'bitunix' && hauptBoerse(null, {}) === 'bitunix')

const dh = crypto.createECDH('prime256v1'); dh.generateKeys()
const roh = { endpoint: 'https://ntfy.sh/up1', p256dh: b64url(dh.getPublicKey()), auth: b64url(crypto.randomBytes(16)), geraet: 'Pixel' }
const neu = pruefeGeraet({ ...roh, arten: ['lsob', 'preis', 'quatsch'] }).daten
p('Gerät meldet seine Arten, Unbekanntes fällt weg', JSON.stringify(neu.arten) === '["preis","lsob"]')
p('nur gewählte Arten gelten', geraetNimmt(neu, 'lsob') && !geraetNimmt(neu, 'indikator') && !geraetNimmt(neu, 'momentum'))
const alt = pruefeGeraet(roh).daten
p('alte App ohne Angabe: LSOB und Indikator gelten nicht als zustellbar, der Rest schon', geraetNimmt(alt, 'momentum') && !geraetNimmt(alt, 'lsob') && !geraetNimmt(alt, 'indikator'))

console.log(`\n${ok} bestanden, ${fehl} fehlgeschlagen`)
process.exit(fehl ? 1 : 0)
