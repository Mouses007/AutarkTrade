/**
 * Selbsttest Datei-Import und Steuer-Rechnung (Spot-Portfolio).
 *
 *   node server/portfolio/__selftest-steuer.mjs
 *
 * Was hier still danebengehen würde:
 *   - Import: eine Zeile mit falschem Vorzeichen bucht den Bestand doppelt
 *     statt leer — der Leser muss sie ABLEHNEN, mit Zeilennummer.
 *   - Stichtag: Bewegungen nach dem 31.12. dürfen nicht mitzählen.
 *   - Einkommen: ein eigener Transfer ist kein Einkommen, auch wenn er wie
 *     ein Zufluss aussieht; ein als „Einkommen" eingeordneter Zufluss schon.
 *   - FIFO: ein Transfer Börse → Ledger darf das Los NICHT neu starten,
 *     sonst wird aus einer Haltedauer von zwei Jahren eine von zwei Tagen.
 */
import { leseImportCsv, leseDatumUtc } from './import.js'
import { bestandAm, einkommen, fifo, veraeusserungen, gewerbsKriterien, istMigration, einstandJeAsset, bestandesrechnung, veraenderungen, ortSchluessel } from './steuer-rechnung.js'
import { coinName } from '../../shared/coin-namen.js'
import { totalverlustStatistik } from './totalverlust-seite.js'
import { abJahrVon } from './totalverlust.js'
import { beendeteQuellen } from './uebersicht.js'
import { uebergaben, ohneUebernommene } from './uebergabe.js'
import { kursAn, tokenOrteVon, TOKEN, steuerCsv, jahrGrenzen } from './steuer.js'
import { spamEntscheid, assetsMitHerkunft } from './spam.js'

let bestanden = 0, fehlgeschlagen = 0
function check(name, ok, detail) {
    if (ok) { bestanden++; console.log(`  \x1b[32m✓\x1b[0m ${name}`) }
    else { fehlgeschlagen++; console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${detail}` : ''}`) }
}
const nah = (a, b, e = 1e-9) => Math.abs(a - b) <= e * Math.max(1, Math.abs(b))
const T = (s) => Date.parse(s)

console.log('\nImport-Leser')
{
    const kopf = 'externe_id;datum_utc;ort;art;asset;menge;gegen_asset;gegen_menge;gebuehr_asset;gebuehr_menge;chf_wert;txhash;kette;kontrakt;einordnung;sicherheit;notiz'
    const gut = [kopf,
        'c1;2022-01-03T10:00:00Z;Crypto.com;kauf;BTC;0.001;CHF;-50;CHF;1.5;50;;;;;beleg;Wochenkauf',
        'c2;2022-05-14T10:00:00Z;Crypto.com;auszahlung;XRP;-777.51;;;XRP;0.25;;0xabc;xrp;;transfer;beleg;"Ledger XRP; via Hot-Wallet"',
        "c3;2023-12-31T23:59:59Z;Firefly (IOTA);staking;MIOTA;1'436.38;;;;;250;;;;;abgeleitet;",
        'c4;2019-01-01T00:00:00Z;Unbekannt;bestand;BTC;0.5;;;;;;;;;;offen;',
    ].join('\n')
    const r = leseImportCsv(gut)
    check('vier gültige Zeilen, keine Fehler', r.zeilen.length === 4 && r.fehler.length === 0, JSON.stringify(r.fehler))
    check('Notiz mit Semikolon in Anführungszeichen', r.zeilen[1].notiz === 'Ledger XRP; via Hot-Wallet')
    check("Tausendertrennzeichen ' gelesen", r.zeilen[2].menge === 1436.38)
    check('Orte gezählt', r.orte['Crypto.com'].n === 2 && Object.keys(r.orte).length === 3)
    check('Quelle = i:Ort', r.zeilen[0].quelle === 'i:Crypto.com')
    const schlecht = leseImportCsv([kopf,
        'x1;2022-01-03T10:00:00Z;Crypto.com;kauf;BTC;-0.001;CHF;50;;;;;;;;;',
        'x2;2022-01-03T10:00:00Z;Crypto.com;auszahlung;BTC;0.1;;;;;;;;;;;',
        'x3;gestern;Crypto.com;einzahlung;BTC;0.1;;;;;;;;;;;',
        'x4;2022-01-03T10:00:00Z;Crypto.com;einzahlung;BTC;0,1;;;;;;;;;;;',
        'x5;2022-01-03T10:00:00Z;Crypto.com;schenkung;BTC;0.1;;;;;;;;;;;',
        'x6;2022-01-03T10:00:00Z;Crypto.com;einzahlung;BTC;0.1;;;;;;;;;;;',
        'x6;2022-01-04T10:00:00Z;Crypto.com;einzahlung;BTC;0.1;;;;;;;;;;;',
    ].join('\n'))
    const zeilen = schlecht.fehler.map((f) => f.zeile)
    check('Kauf mit negativer Menge abgelehnt (Zeile 2)', zeilen.includes(2))
    check('Auszahlung mit positiver Menge abgelehnt (Zeile 3)', zeilen.includes(3))
    check('unlesbares Datum abgelehnt (Zeile 4)', zeilen.includes(4))
    check('Komma als Dezimaltrenner abgelehnt (Zeile 5)', zeilen.includes(5))
    check('unbekannte Art abgelehnt (Zeile 6)', zeilen.includes(6))
    check('doppelte externe_id abgelehnt (Zeile 8)', zeilen.includes(8) && !zeilen.includes(7))
    check('Kopf ohne Pflichtspalten abgelehnt', leseImportCsv('a;b;c\n1;2;3').fehler[0].zeile === 1)
}

console.log('\nImport: datum_utc ohne Zone ist UTC (FUN-PRT-003)')
{
    // Die Prüfung muss in jeder Zeitzone des Prozesses gleich ausgehen — sie läuft
    // einmal hier und einmal in einem Kindprozess mit TZ=Europe/Zurich.
    const ziel = Date.parse('2024-12-31T23:30:00Z')
    check('„2024-12-31 23:30:00" = 23:30Z', leseDatumUtc('2024-12-31 23:30:00') === ziel, new Date(leseDatumUtc('2024-12-31 23:30:00')).toISOString())
    check('„2024-12-31T23:30:00" = 23:30Z', leseDatumUtc('2024-12-31T23:30:00') === ziel)
    check('mit Z unverändert', leseDatumUtc('2024-12-31T23:30:00Z') === ziel)
    check('mit Offset +01:00 = 22:30Z', leseDatumUtc('2024-12-31T23:30:00+01:00') === ziel - 3600e3)
    check('mit Offset +0100 = 22:30Z', leseDatumUtc('2024-12-31 23:30:00+0100') === ziel - 3600e3)
    check('nur Datum = 00:00Z', leseDatumUtc('2024-12-31') === Date.parse('2024-12-31T00:00:00Z'))
    check('Millisekunden', leseDatumUtc('2024-12-31 23:30:00.250') === ziel + 250)
    check('fremde Form ohne Zone abgelehnt', Number.isNaN(leseDatumUtc('12/31/2024 23:30')))
    check('fremde Form mit Zone gelesen', leseDatumUtc('Tue, 31 Dec 2024 23:30:00 GMT') === ziel)
    const r = leseImportCsv('externe_id;datum_utc;ort;art;asset;menge\nz1;2024-12-31 23:30:00;X;einzahlung;BTC;1')
    check('Import-Zeile landet im Jahr 2024 (nicht je nach Installation)', r.zeilen[0]?.zeit === ziel)
    if (!process.env.AT_TZ_KIND) {
        const { spawnSync } = await import('node:child_process')
        const kind = spawnSync(process.execPath, ['-e', `import('${new URL('./import.js', import.meta.url).href}').then((m) => process.stdout.write(String(m.leseDatumUtc('2024-12-31 23:30:00'))))`],
            { env: { ...process.env, TZ: 'Europe/Zurich', AT_TZ_KIND: '1' }, encoding: 'utf8' })
        check('auch mit TZ=Europe/Zurich 23:30Z', Number(kind.stdout) === ziel, kind.stdout + kind.stderr)
    }
}

console.log('\nStichtag')
{
    const b = [
        { quelle: 'i:A', asset: 'BTC', menge: 1, zeit: T('2023-06-01T00:00:00Z') },
        { quelle: 'i:A', asset: 'BTC', menge: -0.4, zeit: T('2023-12-31T22:59:59Z'), gebuehrAsset: 'BTC', gebuehrMenge: 0.001 },
        { quelle: 'i:A', asset: 'BTC', menge: -0.5, zeit: T('2024-01-01T00:00:01Z') },
        { quelle: 'i:B', asset: 'ETH', menge: 2, gegenAsset: 'CHF', gegenMenge: -3000, zeit: T('2023-03-01T00:00:00Z') },
        { quelle: 'i:B', asset: 'ETH', menge: 5, zeit: T('2023-04-01T00:00:00Z'), einordnung: 'ignorieren' },
    ]
    const m = bestandAm(b, T('2023-12-31T22:59:59Z'))
    check('BTC am 31.12. = 1 − 0.4 − Gebühr', nah(m.get('i:A\u0000BTC'), 0.599))
    check('Bewegung nach dem Stichtag zählt nicht', !nah(m.get('i:A\u0000BTC'), 0.099))
    check('Kaufseite und Gegenseite je Ort', m.get('i:B\u0000ETH') === 2 && m.get('i:B\u0000CHF') === -3000)
    check('ignorierte Zeile zählt nicht', m.get('i:B\u0000ETH') === 2)
}

console.log('\nEinkommen')
{
    const j = [T('2023-01-01T00:00:00Z'), T('2023-12-31T23:59:59Z')]
    const b = [
        { asset: 'ALGO', art: 'staking', menge: 1, chfWert: 0.2, zeit: T('2023-05-01T00:00:00Z') },
        { asset: 'SMR', art: 'airdrop', menge: 100, chfWert: null, zeit: T('2023-05-01T00:00:00Z') },
        { asset: 'ETH', art: 'einzahlung', menge: 0.1, chfWert: 150, einordnung: 'einkommen', zeit: T('2023-06-01T00:00:00Z') },
        { asset: 'ETH', art: 'einzahlung', menge: 1, chfWert: 1500, einordnung: 'transfer', zeit: T('2023-06-01T00:00:00Z') },
        { asset: 'ETH', art: 'staking', menge: 1, chfWert: 1500, einordnung: 'transfer', zeit: T('2023-06-01T00:00:00Z') },
        { asset: 'ALGO', art: 'staking', menge: 1, chfWert: 9, zeit: T('2024-01-01T00:00:00Z') },
    ]
    const e = einkommen(b, ...j)
    check('Staking + eingeordnetes Einkommen = 150.2', nah(e.summe, 150.2), String(e.summe))
    check('Zufluss ohne Wert wird gezählt, nicht als 0 summiert', e.ohneWert === 1)
    check('eigener Transfer ist kein Einkommen, auch als staking', e.zeilen.every((z) => z.einordnung !== 'transfer'))
    check('Folgejahr zählt nicht', e.zeilen.length === 3)
}

console.log('\nFIFO, Haltedauer, Transfers')
{
    const b = [
        { id: 1, quelle: 'i:CDC', asset: 'BTC', art: 'kauf', menge: 1, gegenAsset: 'CHF', gegenMenge: -10000, chfWert: 10000, zeit: T('2021-01-01T00:00:00Z') },
        { id: 2, quelle: 'i:CDC', asset: 'BTC', art: 'auszahlung', menge: -1, einordnung: 'transfer', gebuehrAsset: 'BTC', gebuehrMenge: 0.0005, zeit: T('2022-06-01T00:00:00Z') },
        { id: 3, quelle: 'i:Ledger', asset: 'BTC', art: 'einzahlung', menge: 1, einordnung: 'transfer', zeit: T('2022-06-01T01:00:00Z') },
        { id: 4, quelle: 'i:Ledger', asset: 'BTC', art: 'verkauf', menge: -0.5, gegenAsset: 'CHF', gegenMenge: 20000, chfWert: 20000, zeit: T('2023-03-01T00:00:00Z') },
        { id: 5, quelle: 'i:CDC', asset: 'ETH', art: 'kauf', menge: 1, gegenAsset: 'CHF', gegenMenge: -1500, chfWert: 1500, zeit: T('2023-01-01T00:00:00Z') },
        { id: 6, quelle: 'i:CDC', asset: 'ETH', art: 'verkauf', menge: -1, gegenAsset: 'CHF', gegenMenge: 1800, chfWert: 1800, zeit: T('2023-02-01T00:00:00Z') },
        { id: 7, quelle: 'i:CDC', asset: 'XRP', art: 'verkauf', menge: -100, gegenAsset: 'CHF', gegenMenge: 50, chfWert: 50, zeit: T('2023-05-01T00:00:00Z') },
    ]
    b.push({ id: 8, quelle: 'i:Verloren', asset: 'XRP', art: 'einzahlung', menge: 1000, einordnung: 'transfer', zeit: T('2023-06-01T00:00:00Z') })
    b.push({ id: 9, quelle: 'i:Verloren', asset: 'XRP', art: 'sonstiges', menge: -1000, chfWert: 729, zeit: T('2023-06-01T00:00:01Z') })
    const { abgaenge } = fifo(b, { von: T('2023-01-01T00:00:00Z'), bis: T('2023-12-31T23:59:59Z') })
    const verlust = abgaenge.find((a) => a.id === 9)
    check('Verlust (sonstiges) hat Erlös 0, nicht den CHF-Wert der Zeile', verlust && verlust.erloes === 0 && verlust.art === 'verlust', JSON.stringify(verlust))
    const btc = abgaenge.find((a) => a.id === 4)
    check('Transfer startet das Los nicht neu: BTC-Verkauf langfristig', btc.kurzfristigAnteil === 0, String(btc.kurzfristigAnteil))
    check('Einstand aus dem Kauf 2021: 0.5 × 10000 = 5000, Gewinn 15000', nah(btc.kosten, 5000) && nah(btc.gewinn, 15000))
    const eth = abgaenge.find((a) => a.id === 6)
    check('ETH nach 1 Monat verkauft = kurzfristig', eth.kurzfristigAnteil === 1)
    const xrp = abgaenge.find((a) => a.id === 7)
    check('XRP ohne Zugang: Einstand unbekannt, nicht 0', xrp.kosten === null && xrp.gewinn === null && xrp.ungedeckt === 100)
    const v = veraeusserungen(abgaenge)
    check('Summen: Erlös 21850, Gewinn 15300 (ohne XRP)', nah(v.erloes, 21850) && nah(v.gewinn, 15300) && v.ohneEinstand === 2, JSON.stringify(v))
    check('Netzgebühr des Transfers ist ein Abgang (nicht im Jahr gezählt)', !abgaenge.some((a) => a.art === 'gebuehr'))

    const k = gewerbsKriterien({ volumen: 21850 + 1500, vermoegenAnfang: 10000, kurzfristigErloes: v.kurzfristigErloes, erloes: v.erloes, futuresTrades: 12 })
    const kr = Object.fromEntries(k.map((x) => [x.id, x]))
    check('Haltedauer verletzt (ETH kurzfristig)', kr.haltedauer.erfuellt === false)
    check('Volumen 2.3× ≤ 5× erfüllt', kr.volumen.erfuellt === true && nah(kr.volumen.wert, 2.335))
    check('Futures-Handel: Derivate-Kriterium nicht erfüllt', kr.derivate.erfuellt === false)
    check('Einkommen/Fremdfinanzierung: nicht aus Daten entscheidbar', kr.einkommen.erfuellt === null && kr.fremdfinanzierung.erfuellt === null)
}

console.log('\nÜbergabe Import → Live')
{
    const bestaende = [
        { quelle: 'i:Ledger ETH', asset: 'ETH', menge: 1 }, { quelle: 'i:Ledger ETH', asset: 'USDC', menge: 0.23 },
        { quelle: 'i:Ledger BSC', asset: 'BNB', menge: 0.009 },
        { quelle: 'a7', asset: 'ETH', menge: 1.01 }, { quelle: 'a7', asset: 'BNB', menge: 0.009 },
        { quelle: 'i:Ledger BTC', asset: 'BTC', menge: 0.02 }, { quelle: 'a8', asset: 'BTC', menge: 0.021 },
        { quelle: 'i:Ledger XRP', asset: 'XRP', menge: 2277 },
    ]
    const adressen = [
        { id: 7, importOrte: '["Ledger ETH","Ledger BSC"]', liveAb: 1 },
        { id: 8, importOrte: ['Ledger BTC'], liveAb: 1 },
        { id: 9, importOrte: ['Ledger XRP'], liveAb: 1 },
    ]
    const stand = new Map([
        ['a7', { status: 'ok', stand: '{"vollstaendig":false}' }],
        ['a8', { status: 'ok', stand: '{"vollstaendig":true}' }],
        ['a9', { status: 'fehler', stand: '{}' }],
    ])
    const { ersetzt } = uebergaben(bestaende, adressen, stand)
    const rest = ohneUebernommene(bestaende, ersetzt)
    const hat = (q, a) => rest.some((b) => b.quelle === q && b.asset === a)
    check('Live meldet ETH/BNB → Import-ETH/BNB fallen weg', !hat('i:Ledger ETH', 'ETH') && !hat('i:Ledger BSC', 'BNB') && hat('a7', 'ETH'))
    check('Token, den live niemand liest (USDC ohne Schlüssel), bleibt aus dem Import', hat('i:Ledger ETH', 'USDC'))
    check('Vollständige Live-Quelle (xpub) ersetzt den Import ganz', !hat('i:Ledger BTC', 'BTC') && hat('a8', 'BTC'))
    check('Noch nie erfolgreich gelesen → Import bleibt stehen', hat('i:Ledger XRP', 'XRP'))
}

{
    // Umstellung CHSB → BORG 1:1 (18.10.2023): kein Verkauf, Lose wandern mit
    const b = [
        { id: 1, quelle: 'i:SwissBorg', zeit: T('2021-03-01'), art: 'kauf', asset: 'CHSB', menge: 1000, gegenAsset: 'CHF', gegenMenge: -500, chfWert: 500 },
        { id: 2, quelle: 'i:SwissBorg', zeit: T('2023-10-18'), art: 'tausch', asset: 'BORG', menge: 1000, gegenAsset: 'CHSB', gegenMenge: -1000, chfWert: 170 },
        { id: 3, quelle: 'i:SwissBorg', zeit: T('2024-02-01'), art: 'verkauf', asset: 'BORG', menge: -400, gegenAsset: 'CHF', gegenMenge: 120, chfWert: 120 },
    ]
    check('Umstellung erkannt', istMigration(b[1])?.nach === 'BORG' && istMigration(b[1])?.faktor === 1)
    check('normaler Tausch ist keine Umstellung', istMigration({ art: 'tausch', asset: 'ETH', menge: 1, gegenAsset: 'BTC', gegenMenge: -0.05 }) === null)
    check('falsches Verhältnis ist keine Umstellung', istMigration({ art: 'tausch', asset: 'BORG', menge: 500, gegenAsset: 'CHSB', gegenMenge: -1000 }) === null)
    check('einordnung migration gilt auch ohne bekanntes Paar', istMigration({ art: 'tausch', einordnung: 'migration', asset: 'NEU', menge: 10, gegenAsset: 'ALT', gegenMenge: -1000 })?.faktor === 0.01)
    const { abgaenge } = fifo(b)
    check('Umstellung erzeugt keinen Abgang', !abgaenge.some((a) => a.id === 2), JSON.stringify(abgaenge))
    const v = abgaenge.find((a) => a.id === 3)
    check('Verkauf BORG nimmt den CHSB-Einstand (0.50/Stk)', v && nah(v.kosten, 200), JSON.stringify(v))
    check('Haltedauer zählt ab CHSB-Kauf (> 6 Monate)', v && v.kurzfristigAnteil === 0)
    const bestand = bestandAm(b, T('2024-12-31'))
    check('Bestand nach Umstellung: 600 BORG, 0 CHSB', nah(bestand.get('i:SwissBorg\u0000BORG'), 600) && nah(bestand.get('i:SwissBorg\u0000CHSB') || 0, 0))
}

{
    // Einstand / Ø-Kaufkurs aus den FIFO-Losen
    const b = [
        { id: 1, quelle: 'i:X', zeit: T('2024-01-10'), art: 'kauf', asset: 'ETH', menge: 1, gegenAsset: 'CHF', gegenMenge: -2000, chfWert: 2000 },
        { id: 2, quelle: 'i:X', zeit: T('2024-06-10'), art: 'kauf', asset: 'ETH', menge: 1, gegenAsset: 'CHF', gegenMenge: -3000, chfWert: 3000 },
        { id: 3, quelle: 'i:X', zeit: T('2024-09-10'), art: 'verkauf', asset: 'ETH', menge: -0.5, gegenAsset: 'CHF', gegenMenge: 1500, chfWert: 1500 },
        { id: 4, quelle: 'i:X', zeit: T('2024-10-01'), art: 'bestand', asset: 'ETH', menge: 0.5, chfWert: null },
    ]
    const e = einstandJeAsset(fifo(b).lose).get('ETH')
    check('Einstand: Menge nach FIFO-Verkauf', nah(e.menge, 2), JSON.stringify(e))
    check('Einstand: Kosten der Restlose (0.5×2000 + 1×3000)', nah(e.kosten, 4000))
    check('Ø-Kaufkurs nur über bekannte Kosten (4000/1.5)', nah(e.schnitt, 4000 / 1.5))
    check('Menge ohne Kosten ausgewiesen', nah(e.ohneKostenMenge, 0.5))
    check('erster Kauf = ältestes Restlos', e.ersterKauf === T('2024-01-10'))
    check('Lose mit Kaufkurs', e.lose.length === 3 && nah(e.lose[1].kursChf, 3000))
    check('leere Lose fallen weg', !einstandJeAsset(new Map([['X', [{ menge: 0, kostenJe: 1, zeit: 0 }]]])).has('X'))

    // Haltedauer je Kanton: Verkauf nach 8 Monaten — kurzfristig im TG (12), nicht nach KS 36 (6)
    const h = [
        { id: 1, quelle: 'i:X', zeit: T('2024-01-01'), art: 'kauf', asset: 'BTC', menge: 1, gegenAsset: 'CHF', gegenMenge: -100, chfWert: 100 },
        { id: 2, quelle: 'i:X', zeit: T('2024-09-01'), art: 'verkauf', asset: 'BTC', menge: -1, gegenAsset: 'CHF', gegenMenge: 150, chfWert: 150 },
    ]
    check('KS 36: 8 Monate sind nicht kurzfristig', fifo(h).abgaenge[0].kurzfristigAnteil === 0)
    check('TG: 8 Monate sind kurzfristig', fifo(h, { halteMonate: 12 }).abgaenge[0].kurzfristigAnteil === 1)

    // Totalverlust-Statistik und Startjahr
    const st = totalverlustStatistik([
        { asset: 'MBTN', abJahr: 2025, einstandChf: 30 }, { asset: 'BLOK', abJahr: 2024, einstandChf: 70 }, { asset: 'X', abJahr: 2025, einstandChf: null },
    ], 900)
    check('Statistik: Summe ohne unbekannte', nah(st.verlorenChf, 100) && st.ohneEinstand === 1 && st.anzahl === 3)
    check('Statistik: je Jahr', nah(st.jeJahr[2025], 30) && nah(st.jeJahr[2024], 70))
    check('Statistik: grösster', st.groesster.asset === 'BLOK')
    check('Statistik: Anteil 100/(100+900)', nah(st.anteilAmEinstand, 0.1))
    check('Startjahr gesetzt', abJahrVon({ am: T('2026-10-25'), abJahr: 2024 }) === 2024)
    check('alte Markierung ohne Startjahr: Vorjahr der Markierung', abJahrVon({ am: T('2026-10-25') }) === 2025)
}

{
    const q = [{ quelle: 'i:Binance', genutztBis: T('2021-11-28T23:59:59+01:00') }, { quelle: 'i:KuCoin', genutztBis: null }, { quelle: 'i:Crypto.com', genutztBis: T('2026-01-07T23:59:59+01:00') }]
    const heute = beendeteQuellen(q, T('2026-10-27'))
    check('genutzt bis: vorbei → beendet', heute.has('i:Binance') && heute.has('i:Crypto.com'))
    check('genutzt bis: leer → aktiv', !heute.has('i:KuCoin'))
    check('genutzt bis: am Tag selbst noch aktiv', !beendeteQuellen(q, T('2026-01-07T12:00:00+01:00')).has('i:Crypto.com'))
}

console.log('\nAudit 26.10.2026')
{
    // B4: Toleranz relativ — 110 Mio. Token in zwei Käufen, die Börse meldet den
    // Verkauf als Dezimalzahl: Summe der Käufe liegt 1.5e-8 darunter (Fliesskomma).
    const teile = [30365682.4500147, 79568534.3309023]
    const summe = 109934216.780917
    const bew = teile.map((m, i) => ({ id: i + 1, quelle: 'b', art: 'kauf', asset: 'SHIB', menge: m, gegenAsset: 'CHF', gegenMenge: -m * 1e-5, chfWert: m * 1e-5, zeit: T('2024-01-01') + i }))
    bew.push({ id: 9, quelle: 'b', art: 'verkauf', asset: 'SHIB', menge: -summe, gegenAsset: 'CHF', gegenMenge: summe * 2e-5, chfWert: summe * 2e-5, zeit: T('2025-06-01') })
    const { abgaenge } = fifo(bew, { von: T('2025-01-01'), bis: T('2025-12-31') })
    check('FIFO: grosse Mengen ohne Rundungs-„ungedeckt"', abgaenge.length === 1 && abgaenge[0].ungedeckt === 0 && abgaenge[0].kosten != null, JSON.stringify(abgaenge[0]))

    // B7: Zugang und Abgang in derselben Millisekunde (Bitpanda-Tausch in zwei Zeilen).
    const z = T('2025-03-01T10:00:00Z')
    const b7 = [
        { id: 1, quelle: 'bp', art: 'auszahlung', asset: 'ETH', menge: -1, chfWert: 3000, zeit: z },
        { id: 2, quelle: 'bp', art: 'einzahlung', asset: 'ETH', menge: 1, chfWert: 2900, einordnung: 'kauf', zeit: z },
    ]
    const a7 = fifo(b7, { von: T('2025-01-01'), bis: T('2025-12-31') }).abgaenge
    check('FIFO: gleiche Zeit → Zugang zuerst', a7.length === 1 && a7[0].ungedeckt === 0 && nah(a7[0].kosten, 2900), JSON.stringify(a7))

    // B5: Verkauf ohne belegten Zugang → Haltedauer nicht entscheidbar (null), nicht „erfüllt".
    const b5 = [{ id: 1, quelle: 'b', art: 'verkauf', asset: 'BTC', menge: -1, gegenAsset: 'CHF', gegenMenge: 50000, chfWert: 50000, zeit: T('2025-05-01') }]
    const a5 = fifo(b5, { von: T('2025-01-01'), bis: T('2025-12-31') }).abgaenge
    const v5 = veraeusserungen(a5)
    const h5 = gewerbsKriterien({ volumen: 50000, vermoegenAnfang: 100000, kurzfristigErloes: v5.kurzfristigErloes, haltedauerUnbekanntErloes: v5.haltedauerUnbekanntErloes, erloes: v5.erloes, futuresTrades: 0 }).find((x) => x.id === 'haltedauer')
    check('Haltedauer: ungedeckter Verkauf → nicht entscheidbar', h5.erfuellt === null && nah(h5.unbekannt, 1), JSON.stringify(h5))
    const h5b = gewerbsKriterien({ volumen: 0, vermoegenAnfang: 1, kurzfristigErloes: 0, erloes: 100, futuresTrades: 0 }).find((x) => x.id === 'haltedauer')
    check('Haltedauer: alles lang gehalten → erfüllt', h5b.erfuellt === true)

    // B3: Token-Prüfung je Ort und Vertrag; ein echter (Herausgeber-Vertrag) und ein falscher USDT.
    // Seit FUN-PRT-001 steht der fremde Vertrag im Schlüssel, der echte zählt beim Kürzel.
    const orte = tokenOrteVon([
        { quelle: 'a1', asset: 'USDT', kontrakt: '0xdac17f958d2ee523a2206206994597c13d831ec7', kette: 'evm:1' },
        { quelle: 'a2', asset: 'USDT', kontrakt: '0xfalsch', kette: 'evm:56' },
        { quelle: 'bitget', asset: 'USDT' },
    ])
    const kurse = new Map([['USDT', { chf: 0.8 }], ['USDT' + TOKEN + '0xfalsch', { chf: null, token: true }]])
    check('Token je Vertrag: echter USDT ohne Token-Eintrag', !orte.has('a1\u0000USDT') && orte.size === 1)
    check('Token je Vertrag: echter USDT behält Kurs', kursAn(kurse, orte, 'a1\u0000USDT').chf === 0.8)
    check('Token je Vertrag: falscher USDT ohne Kurs', kursAn(kurse, orte, 'a2\u0000USDT\u00000xfalsch').chf === null)
    check('Token je Vertrag: Börse unberührt', kursAn(kurse, orte, 'bitget\u0000USDT').chf === 0.8)

    // B9: Hand-Spam nur für Tokens mit Vertrag.
    const ist = spamEntscheid({ AI: true }, new Set())
    check('Hand-Spam trifft den Token', ist('AI', '0x' + 'a'.repeat(40)) === 'hand')
    check('Hand-Spam lässt den Börsen-Coin', ist('AI', null) === null)
    // Presale: als Kauf eingeordnete Einzahlung ohne Wert ist eigene Herkunft.
    const hk = assetsMitHerkunft([{ asset: 'D2T', art: 'einzahlung', menge: 1000, chfWert: null, einordnung: 'kauf' }])
    check('Herkunft: Presale (Einzahlung als Kauf) zählt', hk.has('D2T'))

    // A2: Bitpanda-Swap in zwei Zeilen ohne Gegen-Asset — der Zugang ist ein Los.
    const sw = [
        { id: 1, quelle: 'bp', art: 'tausch', asset: 'BCI5', menge: 10, chfWert: 100, zeit: T('2021-01-05') },
        { id: 2, quelle: 'bp', art: 'tausch', asset: 'EUR', menge: -100, chfWert: 100, zeit: T('2021-01-05') },
        { id: 3, quelle: 'bp', art: 'tausch', asset: 'BCI5', menge: -10, chfWert: 150, zeit: T('2021-06-05') },
    ]
    const aSw = fifo(sw, { von: T('2021-01-01'), bis: T('2021-12-31') }).abgaenge.filter((x) => x.asset === 'BCI5')
    check('Swap-Hälfte ohne Gegen-Asset bildet ein Los', aSw.length === 1 && nah(aSw[0].kosten, 100) && nah(aSw[0].gewinn, 50), JSON.stringify(aSw))

    // Stichtag: die letzte Millisekunde des Jahres zählt mit.
    check('Stichtag bis 23:59:59.999', jahrGrenzen(2025).bis === Date.parse('2025-12-31T23:59:59.999+01:00'))

    // CSV: keine Exponenten, keine Formeln.
    const csv = steuerCsv({ jahr: 2025, vermoegen: [{ asset: '=HYPERLINK("x")', menge: 5e-7, kursChf: 1, chf: 5e-7, kursQuelle: 'x', orte: [] }], vermoegenSumme: 5e-7, kostenbasisSumme: 0,
        einkommen: { zeilen: [], summe: 0 }, veraeusserungen: { abgaenge: [], erloes: 0, kosten: 0, gewinn: 0 }, kriterien: [] })
    check('CSV: kein Exponent', csv.includes('0.0000005') && !/\de-\d/.test(csv))
    check('CSV: Formel entschärft', csv.includes(`"'=HYPERLINK(""x"")"`))
}

console.log('\nBestandesrechnung (27.10.2026)')
{
    const J = jahrGrenzen(2025)
    const bew = [
        { id: 1, quelle: 'bitpanda', zeit: T('2024-05-01'), art: 'kauf', asset: 'BTC', menge: 0.5, gegenAsset: 'EUR', gegenMenge: -20000 },
        { id: 2, quelle: 'bitpanda', zeit: T('2025-02-01'), art: 'kauf', asset: 'BTC', menge: 0.2, gegenAsset: 'EUR', gegenMenge: -15000, gebuehrAsset: 'BTC', gebuehrMenge: 0.001 },
        // eigener Transfer Bitpanda → Ledger, 0.0002 Netzgebühr bleibt hängen
        { id: 3, quelle: 'bitpanda', zeit: T('2025-03-01'), art: 'auszahlung', asset: 'BTC', menge: -0.3, transferMit: 4 },
        { id: 4, quelle: 'a1', zeit: T('2025-03-01'), art: 'einzahlung', asset: 'BTC', menge: 0.2998, transferMit: 3 },
        { id: 5, quelle: 'bitpanda', zeit: T('2025-06-01'), art: 'verkauf', asset: 'BTC', menge: -0.1, gegenAsset: 'CHF', gegenMenge: 9000 },
        { id: 6, quelle: 'bitpanda', zeit: T('2025-07-01'), art: 'staking', asset: 'ETH', menge: 0.01 },
        { id: 7, quelle: 'bitpanda', zeit: T('2025-08-01'), art: 'kauf', asset: 'XYZ', menge: 5, einordnung: 'ignorieren' },
        { id: 8, quelle: 'bitpanda', zeit: T('2026-01-02'), art: 'kauf', asset: 'BTC', menge: 9 },
    ]
    const proId = (m) => { const o = new Map(); for (const [k, v] of m) { if (!(v > 0)) continue; const [, a] = k.split('\u0000'); o.set(a, (o.get(a) || 0) + v) } return o }
    const anfang = proId(bestandAm(bew, J.von - 1)), ende = proId(bestandAm(bew, J.bis))
    const br = bestandesrechnung(bew, J.von, J.bis, anfang, ende)
    const btc = br.find((z) => z.asset === 'BTC')
    check('Anfang 0.5, Ende 0.5988', nah(btc.anfang, 0.5) && nah(btc.ende, 0.5988), JSON.stringify(btc))
    check('Zugang nur der Kauf (Transfer hebt sich auf)', nah(btc.zugang, 0.2), btc.zugang)
    check('Abgang = Gebühr + Verkauf + Netzgebühr', nah(btc.abgang, 0.001 + 0.1 + 0.0002), btc.abgang)
    check('geht auf: keine übrige Veränderung', btc.uebrige === 0, btc.uebrige)
    check('Bewegung nach dem Jahr zählt nicht', btc.zugang < 1)
    check('Ertrag ist Zugang', nah(br.find((z) => z.asset === 'ETH').zugang, 0.01))

    // Veränderungen fürs Steueramt: Käufe/Verkäufe, keine Transfers, Erträge, Ignoriertes, kein Folgejahr.
    const vg = veraenderungen(bew, J.von, J.bis)
    check('Veränderungen: nur Kauf (2) und Verkauf (5)', vg.map((v) => v.id).join(',') === '2,5', vg.map((v) => v.id).join(','))
    check('Kauf: Abgang EUR, Zugang BTC', vg[0].art === 'Kauf' && vg[0].ab?.asset === 'EUR' && nah(vg[0].ab.menge, 15000) && vg[0].zu?.asset === 'BTC' && nah(vg[0].zu.menge, 0.2))
    check('Verkauf: Abgang BTC, Zugang CHF', vg[1].art === 'Verkauf' && vg[1].ab?.asset === 'BTC' && vg[1].zu?.asset === 'CHF')
    const um = veraenderungen([{ id: 9, quelle: 'sb', zeit: T('2025-04-01'), art: 'tausch', asset: 'BORG', menge: 100, gegenAsset: 'CHSB', gegenMenge: -100 }], J.von, J.bis)
    check('Token-Umstellung heisst Umstellung', um[0]?.art === 'Umstellung')
    const csvV = steuerCsv({ jahr: 2025, vermoegen: [], vermoegenSumme: 0, einkommen: { zeilen: [], summe: 0 }, veraenderungen: vg })
    check('CSV: Veränderungen, ohne Gewinn/KS 36/Rechtshinweis', csvV.includes('VERÄNDERUNGEN') && !/Gewinn|Einstand|Kostenbasis|Steuerberatung|Gewerbs|Monate/.test(csvV))
    check('„ignorieren“ zählt nicht', !br.some((z) => z.asset === 'XYZ'))
    // Totalverlust: im ausgewiesenen Ende fehlt der Bestand → „übrige“
    const ohneBtc = new Map(ende); ohneBtc.delete('BTC')
    const br2 = bestandesrechnung(bew, J.von, J.bis, anfang, ohneBtc)
    check('ausgebuchter Bestand steht als übrige', nah(br2.find((z) => z.asset === 'BTC').uebrige, -0.5988))
    // Fremder Vertrag: eigene Zeile mit kontrakt
    const tok = [{ id: 9, quelle: 'a2', zeit: T('2025-04-01'), art: 'einzahlung', asset: 'USDT', menge: 50, kontrakt: '0xabc0000000000000000000000000000000000001', kette: 'bsc' }]
    const br3 = bestandesrechnung(tok, J.von, J.bis, new Map(), new Map())
    check('fremder Token: eigene Zeile mit Vertrag', br3.length === 1 && br3[0].kontrakt && br3[0].asset === 'USDT', JSON.stringify(br3))
    check('Coin-Name: ESTV vor Liste, Token ohne Namen', coinName('xrp', new Map([['XRP', 'Ripple']])) === 'Ripple' && coinName('VXV') === 'Vectorspace AI' && coinName('BTC', new Map(), true) === null && coinName('ZZZQ') === null)
    void ortSchluessel
}

// ── E1 / CL-16-1: Stablecoins sind Geld ──
{
    const T = (tag) => Date.parse(`2026-${tag}T12:00:00Z`)
    const bew = [
        { id: 1, quelle: 'b', zeit: T('02-01'), art: 'tausch', asset: 'USDT', menge: 1000, gegenAsset: 'CHF', gegenMenge: -900, chfWert: 900 },
        { id: 2, quelle: 'b', zeit: T('03-01'), art: 'kauf', asset: 'BTC', menge: 0.002, gegenAsset: 'USDT', gegenMenge: -150, chfWert: 135 },
        { id: 3, quelle: 'b', zeit: T('04-01'), art: 'kauf', asset: 'ETH', menge: 0.05, gegenAsset: 'USDT', gegenMenge: -150, chfWert: 135 },
        // fremder „USDT" (eigener Vertrag) ist ein Token, kein Geld
        { id: 4, quelle: 'w', kette: 'eth', zeit: T('02-02'), art: 'einzahlung', asset: 'USDT', kontrakt: '0xfalsch', menge: 10, chfWert: 0 },
        { id: 5, quelle: 'w', kette: 'eth', zeit: T('03-02'), art: 'verkauf', asset: 'USDT', kontrakt: '0xfalsch', menge: -10, gegenAsset: 'ETH', gegenMenge: 0.001, chfWert: 2 },
    ]
    const { abgaenge } = fifo(bew, { von: T('01-01'), bis: T('12-31') })
    const vs = veraeusserungen(abgaenge)
    check('E1: USDT-Ausgaben sind keine Veräusserungen', vs.stablecoin.anzahl === 2 && Math.abs(vs.stablecoin.betrag - 270) < 1e-9, JSON.stringify(vs.stablecoin))
    check('E1: Erlös enthält keine Kaufsummen', Math.abs(vs.erloes - 2) < 1e-9, String(vs.erloes))
    check('E1: fremder „USDT" bleibt ein Verkauf', vs.anzahl === 1)
    const nurEcht = veraeusserungen(fifo(bew.filter((b) => b.quelle === 'b'), { von: T('01-01'), bis: T('12-31') }).abgaenge)
    const k = gewerbsKriterien({ volumen: 270, vermoegenAnfang: 1000, kurzfristigErloes: nurEcht.kurzfristigErloes, haltedauerUnbekanntErloes: nurEcht.haltedauerUnbekanntErloes, erloes: nurEcht.erloes, ohneErloesKurzfristig: nurEcht.ohneErloesKurzfristig, futuresTrades: 0 })
    check('E1: Jahr nur mit USDT-finanzierten Käufen → Haltedauer erfüllt', k.find((x) => x.id === 'haltedauer').erfuellt === true)
}

console.log('\nTransfer mit Mengendifferenz (Gegenaudit 16.1)')
{
    const T = (d) => Date.parse(`2026-${d}T12:00:00Z`)
    const paar = (raus, rein, extra = {}) => [
        { id: 1, quelle: 'a', zeit: T('01-10'), art: 'kauf', asset: 'SOL', menge: 100, gegenAsset: 'CHF', gegenMenge: -1000, chfWert: 1000 },
        { id: 2, quelle: 'a', zeit: T('02-10'), art: 'auszahlung', asset: 'SOL', menge: raus, transferMit: 3, chfWert: 1000, ...extra },
        { id: 3, quelle: 'b', zeit: T('02-10') + 1000, art: 'einzahlung', asset: 'SOL', menge: rein, transferMit: 2, chfWert: 980 },
    ]
    const stand = (b) => { const f = fifo(b); const e = einstandJeAsset(f.lose).get('SOL'); return { menge: e?.menge ?? 0, kosten: e?.kosten ?? 0, abgaenge: f.abgaenge } }
    const solSaldo = (b) => b.filter((x) => x.asset === 'SOL').reduce((x, y) => x + y.menge, 0)
    const ohne = stand(paar(-100, 98))
    check('100 → 98 ohne Gebührenzeile: 98 Stück, Einstand 980, Abgang 2 als Gebühr', nah(ohne.menge, 98) && nah(ohne.kosten, 980) && ohne.abgaenge.length === 1 && ohne.abgaenge[0].art === 'gebuehr' && nah(ohne.abgaenge[0].menge, 2), JSON.stringify(ohne))
    check('FIFO-Menge = Bestand aus den Bewegungen', nah(ohne.menge, solSaldo(paar(-100, 98))))
    const mit = stand(paar(-100, 98, { gebuehrAsset: 'SOL', gebuehrMenge: 2 }))
    check('mit Gebührenzeile 2: nicht doppelt abgezogen', nah(mit.menge, 98) && mit.abgaenge.length === 1)
    check('gleiche Menge: kein Abgang', stand(paar(-100, 100)).abgaenge.length === 0)
    const alles = fifo([...paar(-100, 98), { id: 4, quelle: 'b', zeit: T('03-01'), art: 'verkauf', asset: 'SOL', menge: -98, gegenAsset: 'CHF', gegenMenge: 2000, chfWert: 2000 }])
    check('nach dem Totalverkauf bleibt kein Restlos', !einstandJeAsset(alles.lose).get('SOL'))
}

console.log(`\n${bestanden} bestanden, ${fehlgeschlagen} fehlgeschlagen`)
process.exit(fehlgeschlagen ? 1 : 0)
