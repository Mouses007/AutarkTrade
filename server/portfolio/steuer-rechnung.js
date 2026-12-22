/**
 * Spot-Portfolio: Steuer-Rechnung Schweiz (rein, selbstgetestet).
 *
 * KEINE Steuerberatung. Die Funktionen legen die Zahlen so bereit, wie die
 * Steuererklärung sie fragt:
 *
 *   Vermögen       Bestand je Coin am 31.12. (Wertschriftenverzeichnis);
 *                  bewertet wird ausserhalb (ESTV-Kurs, sonst Jahresschluss).
 *   Einkommen      Staking, Airdrops, Belohnungen und vom Nutzer als
 *                  „Einkommen" eingeordnete Zuflüsse — zum CHF-Wert beim
 *                  Zufluss (eingefroren in `chfWert`).
 *   Veräusserungen private Kapitalgewinne sind steuerfrei; die Summen dienen
 *                  der Prüfung auf Gewerbsmässigkeit (ESTV-Kreisschreiben 36,
 *                  analog für Krypto: Haltedauer ≥ 6 Monate, Volumen ≤ 5× des
 *                  Anfangsvermögens, Gewinne < 50 % des Reineinkommens,
 *                  keine Fremdfinanzierung, Derivate nur zur Absicherung).
 *
 * Einstand und Haltedauer über FIFO-Lose — über ALLE Orte gemeinsam, denn
 * ein eigener Transfer (Börse → Ledger) ist keine Veräusserung und darf das
 * Los nicht neu starten. Unbekannter Einstand bleibt unbekannt (nie 0).
 *
 * Identität eines Coins: `token-id.js` (seit Audit FUN-PRT-001). Bestand und
 * Lose zählen je `ASSET|kontrakt`, sobald ein Vertrag fremd ist — ein falscher
 * „USDT“ an derselben Adresse ist ein eigener Posten, kein Teil des echten.
 */
import { tokenIdentitaet } from './token-id.js'

/*
 * Stablecoins sind Geld (Entscheid E1 des Gegenaudits, 21.12.2026; CL-16-1). Wer
 * CHF → USDT tauscht und damit BTC kauft, hat nichts veräussert — bis hierher zählte
 * die USDT-Ausgabe als kurzfristiger Verkauf, und ein Jahr ohne einen einzigen
 * verkauften Coin hatte Haltedauer „nicht erfüllt". Die Lose bleiben (Einstand und
 * Bestand von USDT), ihre Abgänge tragen `geld: true` und stehen getrennt.
 * Nur die echte Identität (ohne `|kontrakt`): ein „USDT" mit fremdem Vertrag ist ein Token.
 */
export const GELD_STABIL = ['USDT', 'USDC', 'FDUSD', 'DAI', 'BUSD', 'TUSD', 'USDE', 'PYUSD']
export const istGeldId = (id) => typeof id === 'string' && !id.includes('|') && GELD_STABIL.includes(id.toUpperCase())


/** Welche Bewegungen sind Einkommen? */
export function istEinkommen(b) {
    if (b.einordnung === 'ignorieren' || b.einordnung === 'transfer') return false
    if (b.einordnung === 'einkommen') return true
    return ['staking', 'airdrop', 'belohnung'].includes(b.art)
}

/** Ist das ein eigener Transfer (zählt weder als Kauf noch als Abgang)? */
export function istTransfer(b) {
    return b.einordnung === 'transfer' || !!b.transferMit || b.art === 'umbuchung'
}

/**
 * Token-Umstellungen: der alte Coin wird vom Projekt in den neuen getauscht —
 * kein Verkauf, nur ein neuer Name (bzw. eine neue Stückelung). Einstand und
 * Kaufdatum gehen auf den neuen Coin über.
 * - CHSB → BORG 1:1, SwissBorg, Fenster bis 21.10.2023, in der App automatisch
 * - MATIC → POL 1:1, Polygon, ab 04.09.2024
 * `faktor` = neue Stück je altem Stück.
 */
export const MIGRATIONEN = {
    CHSB: { nach: 'BORG', faktor: 1 },
    MATIC: { nach: 'POL', faktor: 1 },
}

/**
 * Ist diese Bewegung eine Umstellung? Ein Tausch zwischen einem bekannten Paar
 * im erwarteten Verhältnis (±1 %), oder ausdrücklich `einordnung: 'migration'`.
 * Bis 25.10.2026 zählte die CHSB→BORG-Umstellung als Verkauf: 728 CHF Erlös
 * und Handelsvolumen, die es nie gab.
 * @returns {{ von, nach, faktor }|null}
 */
export function istMigration(b) {
    if (b.art !== 'tausch' || !b.gegenAsset) return null
    const m = Number(b.menge) || 0, g = Number(b.gegenMenge) || 0
    const [alt, altMenge, neu, neuMenge] = m < 0 ? [b.asset, -m, b.gegenAsset, g] : [b.gegenAsset, -g, b.asset, m]
    if (!(altMenge > 0 && neuMenge > 0)) return null
    if (b.einordnung === 'migration') return { von: alt, nach: neu, faktor: neuMenge / altMenge }
    const regel = MIGRATIONEN[String(alt).toUpperCase()]
    if (!regel || regel.nach !== String(neu).toUpperCase()) return null
    return Math.abs(neuMenge / altMenge / regel.faktor - 1) <= 0.01 ? { von: alt, nach: neu, faktor: neuMenge / altMenge } : null
}

/**
 * Schlüssel eines Postens je Ort: `quelle\0ASSET`, bei fremdem Vertrag
 * `quelle\0ASSET\0kontrakt`. Teil [1] ist immer das Kürzel.
 */
export function ortSchluessel(quelle, asset, fremd = null) {
    return fremd ? `${quelle}\u0000${asset}\u0000${fremd}` : `${quelle}\u0000${asset}`
}

/**
 * Bestand je Ort und Asset bis einschliesslich `bis` (ms). Echte und falsche
 * Token gleichen Kürzels an derselben Adresse bleiben getrennt.
 * @param {ReturnType<typeof tokenIdentitaet>} [ident]  Vorgabe: aus `bewegungen`
 * @returns {Map<string, number>}  `ortSchluessel` → Menge
 */
export function bestandAm(bewegungen, bis, ident = tokenIdentitaet(bewegungen)) {
    const m = new Map()
    const add = (q, a, f, v) => {
        if (!a || !v) return
        const k = ortSchluessel(q, a, f)
        m.set(k, (m.get(k) || 0) + v)
    }
    for (const b of bewegungen) {
        if (Number(b.zeit) > bis || b.einordnung === 'ignorieren') continue
        for (const s of ident.seiten(b)) add(b.quelle, s.asset, s.fremd, s.menge)
        if (b.gebuehrAsset) add(b.quelle, b.gebuehrAsset, null, -(Number(b.gebuehrMenge) || 0))
    }
    return m
}

/** Einkommen in [von, bis]: Zeilen + Summen je Art und je Asset. */
export function einkommen(bewegungen, von, bis) {
    const zeilen = bewegungen.filter((b) => Number(b.zeit) >= von && Number(b.zeit) <= bis && istEinkommen(b) && Number(b.menge) > 0)
    let summe = 0, ohneWert = 0
    const jeArt = {}, jeAsset = {}
    for (const b of zeilen) {
        // Ist die Art selbst schon Einkommen, bleibt sie stehen; „eingeordnet" nur für Zuflüsse,
        // die erst die Einordnung des Nutzers zum Einkommen macht (z. B. eine Einzahlung).
        const art = ['staking', 'airdrop', 'belohnung'].includes(b.art) ? b.art : 'eingeordnet'
        if (b.chfWert == null) { ohneWert++; continue }
        summe += Number(b.chfWert)
        jeArt[art] = (jeArt[art] || 0) + Number(b.chfWert)
        jeAsset[b.asset] = (jeAsset[b.asset] || 0) + Number(b.chfWert)
    }
    return { zeilen, summe, ohneWert, jeArt, jeAsset }
}

/**
 * FIFO-Lose über die ganze Historie; liefert die Abgänge eines Jahres mit
 * Erlös, Einstand und Haltedauer.
 *
 * Zugänge:  kauf/tausch (empfangene Seite, auch Swap-Hälften ohne Gegen-Asset), Einkommen, nicht eingeordnete
 *           oder als „kauf" eingeordnete Einzahlungen, `bestand`.
 *           Einstand = chfWert der Zeile (bei Tausch/Kauf der Wert des
 *           Gekauften), sonst unbekannt.
 * Abgänge:  verkauf/tausch (abgegebene Seite), Gebühren in Coins,
 *           nicht als Transfer eingeordnete Auszahlungen (Bezahlung,
 *           Abgang an Unbekannt).
 * Fiat (CHF/EUR/USD) und Transfers bilden keine Lose.
 * Lose je Identität (`token-id.js`): `ASSET` bzw. `ASSET|kontrakt` für fremde Verträge.
 */
export function fifo(bewegungen, { fiat = ['CHF', 'EUR', 'USD'], von = -Infinity, bis = Infinity, halteMonate = 6, ident = tokenIdentitaet(bewegungen) } = {}) {
    // Haltedauer-Grenze des Kriterienkatalogs: KS 36 sechs Monate, Thurgau zwölf.
    const kurzGrenze = (halteMonate * 365 / 12) * 86400e3
    const istFiat = (a) => fiat.includes(a)
    const lose = new Map()           // Identität → [{ menge, kostenJe|null, zeit }]
    const abgaenge = []
    const zugang = (asset, menge, kosten, zeit) => {
        if (!asset || istFiat(asset) || !(menge > 0)) return
        const l = lose.get(asset) || []
        l.push({ menge, kostenJe: kosten != null ? kosten / menge : null, zeit })
        lose.set(asset, l)
    }
    const abgang = (asset, menge, erloes, zeit, b, art) => {
        if (!asset || istFiat(asset) || !(menge > 0)) return
        const trenn = asset.indexOf('|')
        const l = lose.get(asset) || []
        let rest = menge, kosten = 0, kostenBekannt = true, kurzMenge = 0, gedeckt = 0
        // Toleranz relativ zur Menge: bei Mengen in Millionen (SHIB, PEPE) liegt der
        // Rundungsrest von Fliesskommazahlen über einer festen Grenze von 1e-9.
        const tol = Math.max(1e-12, menge * 1e-10)
        while (rest > tol && l.length) {
            const los = l[0]
            const nimm = Math.min(los.menge, rest)
            if (los.kostenJe == null) kostenBekannt = false; else kosten += nimm * los.kostenJe
            if (zeit - los.zeit < kurzGrenze) kurzMenge += nimm
            gedeckt += nimm
            los.menge -= nimm
            rest -= nimm
            if (los.menge <= tol) l.shift()
        }
        const ungedeckt = rest > tol ? rest : 0
        if (ungedeckt) kostenBekannt = false     // mehr abgegeben als je zugegangen → Historie lückenhaft
        if (zeit >= von && zeit <= bis) {
            abgaenge.push({
                id: b.id, zeit, quelle: b.quelle, asset: trenn < 0 ? asset : asset.slice(0, trenn), menge, art,
                ...(istGeldId(asset) ? { geld: true } : {}),
                ...(trenn < 0 ? {} : { kontrakt: asset.slice(trenn + 1) }),
                erloes: erloes ?? null,
                kosten: kostenBekannt ? kosten : null,
                gewinn: kostenBekannt && erloes != null ? erloes - kosten : null,
                // Ungedeckter Teil: Kaufdatum unbekannt → Haltedauer nicht entscheidbar.
                kurzfristigAnteil: menge > 0 ? kurzMenge / menge : 0,
                unbekanntAnteil: menge > 0 ? ungedeckt / menge : 0,
                ungedeckt,
            })
        }
    }

    const zeileNachId = new Map(bewegungen.map((b) => [Number(b.id), b]))

    // Gleiche Zeit: Zugänge vor Abgängen — Kauf und sofortiger Verkauf in derselben
    // Sekunde (Bitpanda-Tausch in zwei Zeilen) sonst „ungedeckt".
    const zuerst = (b) => (Number(b.menge) > 0 && !b.gegenAsset ? 0 : 1)
    const sortiert = [...bewegungen].filter((b) => b.einordnung !== 'ignorieren')
        .sort((a, b) => Number(a.zeit) - Number(b.zeit) || zuerst(a) - zuerst(b) || (a.id || 0) - (b.id || 0))
    for (const b of sortiert) {
        const zeit = Number(b.zeit)
        const m = Number(b.menge) || 0
        const g = Number(b.gegenMenge) || 0
        const wert = b.chfWert != null ? Number(b.chfWert) : null
        const gebuehrId = b.gebuehrAsset ? ident.id(b.gebuehrAsset) : null
        if (istTransfer(b)) {
            if (b.gebuehrAsset && Number(b.gebuehrMenge) > 0) abgang(gebuehrId, Number(b.gebuehrMenge), 0, zeit, b, 'gebuehr')
            // Was zwischen Abgang und Eingang fehlt, ist Netzgebühr (Gegenaudit 16.1). Ohne sie
            // blieben Stücke im FIFO, die es nicht mehr gibt, samt ihrem Einstand. Einmal je Paar,
            // am Abgang, und nur der Rest über einer schon ausgewiesenen Gebühr.
            const partner = m < 0 && b.transferMit ? zeileNachId.get(Number(b.transferMit)) : null
            if (partner && Number(partner.menge) > 0) {
                const [von] = ident.seiten(b), [nach] = ident.seiten(partner)
                if (von && nach && von.id === nach.id) {
                    const ausgewiesen = [b, partner].reduce((s, x) => s + (x.gebuehrAsset && ident.id(x.gebuehrAsset) === von.id ? Number(x.gebuehrMenge) || 0 : 0), 0)
                    const rest = -m - Number(partner.menge) - ausgewiesen
                    if (rest > Math.max(1e-12, -m * 1e-10)) abgang(von.id, rest, 0, zeit, b, 'gebuehr')
                }
            }
            continue
        }
        const [seiteA, seiteG] = ident.seiten(b)
        const idA = seiteA?.id, idG = seiteG?.id
        const mig = istMigration(b)
        if (mig) {
            // Lose umhängen: gleiche Kosten, gleiches Kaufdatum, Menge × Faktor.
            const vonA = m < 0      // wie in istMigration: die abgegebene Seite ist die alte
            const [vonId, nachId] = vonA ? [idA, idG] : [idG, idA]
            const alt = lose.get(vonId) || []
            let rest = Math.abs(vonA ? m : g)
            const tol = Math.max(1e-12, rest * 1e-10)
            const neu = lose.get(nachId) || []
            while (rest > tol && alt.length) {
                const los = alt[0]
                const nimm = Math.min(los.menge, rest)
                neu.push({ menge: nimm * mig.faktor, kostenJe: los.kostenJe != null ? los.kostenJe / mig.faktor : null, zeit: los.zeit })
                los.menge -= nimm
                rest -= nimm
                if (los.menge <= tol) alt.shift()
            }
            // Mehr umgestellt als je zugegangen: der Rest kommt ohne bekannten Einstand.
            if (rest > tol) neu.push({ menge: rest * mig.faktor, kostenJe: null, zeit })
            neu.sort((x, y) => x.zeit - y.zeit)
            lose.set(nachId, neu)
        } else if (['kauf', 'verkauf', 'tausch'].includes(b.art) && b.gegenAsset) {
            // Je Seite: was reinkommt, wird Los; was rausgeht, wird Abgang.
            for (const [asset, menge] of [[idA, m], [idG, g]]) {
                if (menge > 0) zugang(asset, menge, wert, zeit)
                else if (menge < 0) abgang(asset, -menge, wert, zeit, b, b.art)
            }
        } else if (m > 0 && (istEinkommen(b) || ['einzahlung', 'bestand', 'kauf', 'tausch', 'sonstiges'].includes(b.art))) {
            // `tausch` ohne Gegen-Asset: Bitpanda bucht einen Swap (Crypto-Index,
            // VSN) als zwei Zeilen. Bis 26.10.2026 wurde nur der Abgang gebucht,
            // der Zugang bildete kein Los → 2021: 222 Verkäufe „ohne Einstand".
            zugang(idA, m, wert, zeit)
        } else if (m < 0) {
            // Auszahlung ohne Transfer-Einordnung (Bezahlung, Kartenaufladung, Abgang an
            // Unbekannt): Abgang zum Wert der Zeile. `sonstiges` ist ein Verlust ohne
            // Erlös (falsch adressiert, Projekt eingestellt) — der CHF-Wert der Zeile
            // nennt dann, was verloren ging, nicht was hereinkam.
            abgang(idA, -m, b.art === 'sonstiges' ? 0 : wert, zeit, b, b.art === 'sonstiges' ? 'verlust' : b.art)
        }
        if (b.gebuehrAsset && Number(b.gebuehrMenge) > 0) abgang(gebuehrId, Number(b.gebuehrMenge), 0, zeit, b, 'gebuehr')
    }
    return { abgaenge, lose }
}

/**
 * Einstand je Asset aus den noch gehaltenen FIFO-Losen: Ø-Kaufkurs, Kostenbasis,
 * erster Kauf. Lose ohne bekannte Kosten (Import ohne CHF-Wert, Quelle ohne volle
 * Historie) zählen in `ohneKostenMenge` und NICHT in den Durchschnitt — ein
 * Durchschnitt über „0 CHF“ würde den Kaufkurs schönrechnen.
 * @param {Map<string, {menge, kostenJe, zeit}[]>} lose  aus `fifo()`
 * @returns {Map<string, { menge, kosten, mitKostenMenge, ohneKostenMenge, schnitt, ersterKauf, letzterKauf, lose }>}
 */
export function einstandJeAsset(lose) {
    const aus = new Map()
    for (const [asset, liste] of lose) {
        const l = liste.filter((x) => x.menge > 1e-12)
        if (!l.length) continue
        let menge = 0, kosten = 0, mitKosten = 0
        for (const x of l) {
            menge += x.menge
            if (x.kostenJe != null) { kosten += x.menge * x.kostenJe; mitKosten += x.menge }
        }
        aus.set(asset, {
            menge, kosten: mitKosten > 0 ? kosten : null, mitKostenMenge: mitKosten, ohneKostenMenge: menge - mitKosten,
            schnitt: mitKosten > 0 ? kosten / mitKosten : null,
            ersterKauf: Math.min(...l.map((x) => x.zeit)), letzterKauf: Math.max(...l.map((x) => x.zeit)),
            lose: l.map((x) => ({ zeit: x.zeit, menge: x.menge, kursChf: x.kostenJe })),
        })
    }
    return aus
}

/**
 * Einstand mehrerer Identitäten zusammen (eine Zeile im Vermögen kann den
 * Börsen-Coin und einen gleich bewerteten Token desselben Kürzels tragen).
 * @returns {object|undefined}  dieselbe Form wie ein Eintrag von `einstandJeAsset`
 */
export function einstandZusammen(einstand, ids) {
    const teile = [...new Set(ids)].map((i) => einstand.get(i)).filter(Boolean)
    if (teile.length <= 1) return teile[0]
    const menge = teile.reduce((s, e) => s + e.menge, 0)
    const mitKosten = teile.reduce((s, e) => s + e.mitKostenMenge, 0)
    const kosten = teile.reduce((s, e) => s + (e.kosten || 0), 0)
    const lose = teile.flatMap((e) => e.lose).sort((x, y) => x.zeit - y.zeit)
    return {
        menge, kosten: mitKosten > 0 ? kosten : null, mitKostenMenge: mitKosten, ohneKostenMenge: menge - mitKosten,
        schnitt: mitKosten > 0 ? kosten / mitKosten : null,
        ersterKauf: Math.min(...teile.map((e) => e.ersterKauf)), letzterKauf: Math.max(...teile.map((e) => e.letzterKauf)), lose,
    }
}

/** Summen der Abgänge eines Jahres. */
export function veraeusserungen(abgaenge) {
    const ohneGebuehr = abgaenge.filter((a) => a.art !== 'gebuehr')
    const handel = ohneGebuehr.filter((a) => !a.geld)
    // Stablecoin-Ausgaben (E1): getrennt ausgewiesen, nicht in Erlös, Haltedauer, Gewinn
    const geld = ohneGebuehr.filter((a) => a.geld)
    const stablecoin = { anzahl: geld.length, betrag: geld.reduce((x, a) => x + (a.erloes || 0), 0), gewinn: geld.reduce((x, a) => x + (a.gewinn || 0), 0) }
    const s = { stablecoin, anzahl: handel.length, erloes: 0, kosten: 0, gewinn: 0, ohneEinstand: 0, ohneErloes: 0, ohneErloesKurzfristig: 0, kurzfristigErloes: 0, haltedauerUnbekanntErloes: 0 }
    for (const a of handel) {
        if (a.erloes == null) {
            s.ohneErloes++
            // Kurzfristig, aber ohne Erlös: er fehlt im Anteil — die Haltedauer ist nicht entscheidbar (Gegenaudit B4)
            if (a.kurzfristigAnteil > 0 || a.unbekanntAnteil > 0) s.ohneErloesKurzfristig++
        } else s.erloes += a.erloes
        if (a.kosten == null) s.ohneEinstand++; else s.kosten += a.kosten
        if (a.gewinn != null) s.gewinn += a.gewinn
        if (a.erloes != null) s.kurzfristigErloes += a.erloes * a.kurzfristigAnteil
        if (a.erloes != null) s.haltedauerUnbekanntErloes += a.erloes * (a.unbekanntAnteil || 0)
    }
    return s
}

/**
 * Die fünf Kriterien (ESTV KS 36, analog Krypto) als Ampel. `null` = nicht
 * aus den Daten entscheidbar — die Oberfläche sagt dann, was zu prüfen ist.
 *
 * `ohneErloesKurzfristig` (kurzfristige Abgänge ohne CHF-Erlös) und `volumenLuecken`
 * (Handelszeilen ohne CHF-Wert, Futures-Tage ohne Kurs, ausgefallenes Journal)
 * machen ein „erfüllt" unentscheidbar (Gegenaudit B4) — ein „nicht erfüllt" bleibt,
 * denn das Fehlende kann es nur verstärken.
 *
 * @param {{ volumen:number, vermoegenAnfang:number|null, kurzfristigErloes:number, haltedauerUnbekanntErloes?:number, erloes:number,
 *           futuresTrades:number, ohneErloesKurzfristig?:number, volumenLuecken?:number }} m
 */
export function gewerbsKriterien(m) {
    const haltedauer = m.erloes > 0 ? m.kurzfristigErloes / m.erloes : 0
    const haltedauerOffen = m.haltedauerUnbekanntErloes > 0.0001 * m.erloes || (m.ohneErloesKurzfristig || 0) > 0
    const volumenErfuellt = m.vermoegenAnfang > 0 ? m.volumen <= 5 * m.vermoegenAnfang : (m.volumen > 0 ? null : true)
    return [
        // Kurzfristig verkauft → nicht erfüllt. Sonst: Erlös aus Losen mit unbekanntem
        // Kaufdatum (mehr verkauft als belegt zugegangen) oder ein kurzfristiger Abgang
        // ohne Erlös → nicht entscheidbar.
        { id: 'haltedauer', erfuellt: haltedauer >= 0.0001 ? false : (haltedauerOffen ? null : true), wert: haltedauer, unbekannt: m.erloes > 0 ? (m.haltedauerUnbekanntErloes || 0) / m.erloes : 0, ohneErloes: m.ohneErloesKurzfristig || 0 },
        { id: 'volumen', erfuellt: volumenErfuellt === true && (m.volumenLuecken || 0) > 0 ? null : volumenErfuellt, wert: m.vermoegenAnfang > 0 ? m.volumen / m.vermoegenAnfang : null, luecken: m.volumenLuecken || 0 },
        { id: 'einkommen', erfuellt: null, wert: null },
        { id: 'fremdfinanzierung', erfuellt: null, wert: null },
        { id: 'derivate', erfuellt: m.futuresTrades > 0 ? false : true, wert: m.futuresTrades },
    ]
}

/**
 * Bestandesrechnung eines Jahres je Coin über alle Orte: Anfang + Zugänge −
 * Abgänge = Ende. Eigene Umbuchungen heben sich über die Orte auf; was dabei
 * hängen bleibt (Netzgebühr), zählt netto als Zu- oder Abgang. Eine Gebühr in
 * Coins ist ein Abgang.
 *
 * `anfang`/`ende` sind die Bestände, die der Bericht tatsächlich ausweist
 * (`identität` → Menge, nach Totalverlust, beendeten Orten, Live-Beständen).
 * Was zwischen dieser Rechnung aus Bewegungen und dem ausgewiesenen Ende
 * fehlt, steht als `uebrige` da — so geht jede Zeile auf.
 *
 * @param {Map<string, number>} anfang  Identität (`ASSET` / `ASSET|kontrakt`) → Menge 1.1.
 * @param {Map<string, number>} ende    dasselbe am 31.12.
 * @returns {{ id, asset, kontrakt, anfang, zugang, abgang, uebrige, ende }[]}
 */
export function bestandesrechnung(bewegungen, von, bis, anfang, ende, ident = tokenIdentitaet(bewegungen)) {
    const z = new Map()
    const zeile = (id) => {
        if (!z.has(id)) z.set(id, { zugang: 0, abgang: 0, umbuchung: 0 })
        return z.get(id)
    }
    for (const b of bewegungen) {
        const t = Number(b.zeit)
        if (t < von || t > bis || b.einordnung === 'ignorieren') continue
        const eigen = istTransfer(b)
        for (const s of ident.seiten(b)) {
            if (!s.asset || !s.menge) continue
            const r = zeile(s.id)
            if (eigen) r.umbuchung += s.menge
            else if (s.menge > 0) r.zugang += s.menge
            else r.abgang -= s.menge
        }
        const g = Number(b.gebuehrMenge) || 0
        if (b.gebuehrAsset && g) zeile(String(b.gebuehrAsset).toUpperCase()).abgang += g
    }
    const ids = new Set([...z.keys(), ...anfang.keys(), ...ende.keys()])
    const aus = []
    for (const id of ids) {
        const r = z.get(id) || { zugang: 0, abgang: 0, umbuchung: 0 }
        let zugang = r.zugang, abgang = r.abgang
        if (r.umbuchung > 0) zugang += r.umbuchung
        else abgang -= r.umbuchung
        const a = anfang.get(id) || 0, e = ende.get(id) || 0
        const uebrige = e - (a + zugang - abgang)
        const winzig = (v) => Math.abs(v) < Math.max(1e-8, Math.abs(e) * 1e-9, Math.abs(a) * 1e-9)
        if (winzig(a) && winzig(e) && winzig(zugang) && winzig(abgang)) continue
        const [asset, kontrakt = null] = id.split('|')
        aus.push({ id, asset, kontrakt, anfang: a, zugang, abgang, uebrige: winzig(uebrige) ? 0 : uebrige, ende: e })
    }
    return aus.sort((x, y) => x.asset.localeCompare(y.asset) || String(x.kontrakt).localeCompare(String(y.kontrakt)))
}

/** Arten, die als Veränderung im Bericht stehen (Erträge haben ihren eigenen Abschnitt). */
export const VERAENDERUNG_ART = { kauf: 'Kauf', verkauf: 'Verkauf', tausch: 'Tausch', einzahlung: 'Einzahlung', auszahlung: 'Auszahlung', sonstiges: 'Sonstiges' }

/**
 * Käufe, Verkäufe, Tausche und Ein-/Auszahlungen von aussen im Steuerjahr —
 * die „Veränderungen samt Herkunft“, die die Belege zeigen sollen (LU SteuerPraxis
 * 4/2024 Ziff. 3). Nur Fakten: Datum, Ort, was ab- und was zuging, Wert in CHF.
 * Eigene Transfers, Erträge, Gebühren und Ignoriertes fehlen bewusst.
 * @returns {Array<{ id, zeit, quelle, art, ab: {asset, menge, token}|null, zu: {asset, menge, token}|null, chfWert: number|null }>}
 */
export function veraenderungen(bewegungen, von, bis, ident = tokenIdentitaet(bewegungen)) {
    const aus = []
    for (const b of bewegungen) {
        const t = Number(b.zeit)
        if (t < von || t > bis || b.einordnung === 'ignorieren' || istTransfer(b) || istEinkommen(b)) continue
        const art = istMigration(b) ? 'Umstellung' : VERAENDERUNG_ART[b.art]
        if (!art) continue
        let ab = null, zu = null
        for (const s of ident.seiten(b)) {
            if (!s.asset || !s.menge) continue
            const seite = { asset: s.asset, menge: Math.abs(s.menge), token: !!s.fremd }
            if (s.menge < 0) ab = seite
            else zu = seite
        }
        if (!ab && !zu) continue
        aus.push({ id: b.id, zeit: t, quelle: b.quelle, art, ab, zu, chfWert: b.chfWert != null ? Math.abs(Number(b.chfWert)) : null })
    }
    return aus.sort((x, y) => x.zeit - y.zeit || (x.id ?? 0) - (y.id ?? 0))
}
