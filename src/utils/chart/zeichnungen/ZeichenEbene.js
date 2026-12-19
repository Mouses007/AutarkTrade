/**
 * Zeichenebene eines Chart-Panels: zeichnet alle Zeichnungen und bedient sie.
 *
 * Technisch ein „Series Primitive" von Lightweight Charts, an der Kerzenserie
 * befestigt — so liegt es im Kerzen-Pane, bekommt Achsenbeschriftungen und
 * wird bei jedem Neuzeichnen der Bibliothek mitgezeichnet. Die Bedienung
 * (zeichnen, auswählen, ziehen) läuft über Zeigerereignisse auf dem
 * Chart-Behälter in der CAPTURE-Phase: nur dort lässt sich verhindern, dass
 * die Bibliothek denselben Mausdruck als Verschieben des Charts versteht.
 *
 * Indikator-Fenster (RSI, MACD …): dieselbe Ebene zeichnet dort mit. Je Fenster hängt
 * ein kleines Primitive an der ersten Serie des Indikators (`setzeFenster`); eine
 * Zeichnung dort trägt `stil.fenster` = Indikator-Typ, und ihr „Preis" ist der Wert
 * des Indikators. `this.fenster` ist das Fenster, in dem gerade umgerechnet wird
 * (null = Kerzen), `this.geste` das, in dem bedient wird.
 *
 * Gespeichert wird hier nichts. Alles, was bleibt, geht über Rückrufe an die
 * Vue-Seite (`neu`, `aendern`, `auswahl`, `werkzeugFertig`, `textBearbeiten`).
 */
import {
    zeitZuLogisch, logischZuZeit, logischZuX, abstandZuStrecke, verlaengere, preisAufGerade,
    fibPreise, positionWerte, magnet, imRechteck, messung, dauerText, fortlaufendePunkte,
    textInBox, textAnLinie, freieZeile, rechteckGezogen, kreuzVerschoben, istTipp,
    FIB_STUFEN, FIB_EXT_STUFEN, fibExtPreise, fibStufenAus, pfeilSpitze, ellipseLage, abstandZuZug, duenneStrich,
} from './geometrie.js'
import { werkzeug, stilFuer, mindestPunkte, PFAD_MAX } from './werkzeuge.js'
import { volumenprofil } from '../../../../shared/volumenprofil.js'
import { ankerVwap, ankerVwapSummen } from '../../../../shared/indicators.js'
import { rechnePosition } from '../../../../shared/tradeRechner.js'

const ANKER = 5
const TREFFER_MAUS = 6
// Am Finger grösser: eine 1-px-Linie mit ±6 px trifft man mit dem Daumen kaum
const TREFFER_FINGER = 12
// Erst ab dieser Bewegung wird aus Antippen ein Ziehen — sonst verschob jedes Fingerzittern die Zeichnung und speicherte das
const ZIEH_AB_MAUS = 3
const ZIEH_AB_FINGER = 8
// Zeichnungen mit eigener Beschriftung: Doppelklick oder Klick aufs Label öffnet den Textstil
const TEXT_TYPEN = ['text', 'horizontale', 'strahlH', 'rechteck', 'trendlinie', 'kanal', 'avwap', 'volprofil', 'pfeil']
/** Werkzeuge, die mit Kerzenpreisen rechnen — im Indikator-Fenster gesperrt. */
export const NUR_KURS = ['position', 'avwap', 'volprofil', 'alarm', 'messen']
const SCHRIFT = '11px -apple-system, "Segoe UI", Roboto, sans-serif'
/** Türkis der App (tokens.css `--accent`) — Vorgabe des Volumenprofils. */
const HAUSFARBE = '#1fd6c4'

function mitAlpha(farbe, a) {
    const m = /^#([0-9a-f]{6})$/i.exec(farbe || '')
    if (!m) return farbe
    const n = parseInt(m[1], 16)
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`
}

function strichMuster(strich, breite) {
    if (strich === 'gestrichelt') return [6 * breite, 4 * breite]
    if (strich === 'gepunktet') return [breite, 3 * breite]
    return []
}

export class ZeichenEbene {
    /**
     * @param {object} o
     * @param {HTMLElement} o.huelle   Behälter des Charts (für Zeigerereignisse)
     * @param {object} o.chart         Lightweight-Charts-Instanz
     * @param {object} o.serie         Kerzenserie (Primitive hängt daran)
     * @param {object} o.rueckruf      { neu, aendern, auswahl, werkzeugFertig, textBearbeiten, kiKlick }
     * @param {function} o.formatPreis
     */
    constructor({ huelle, chart, serie, rueckruf, formatPreis, texte }) {
        this.huelle = huelle
        this.texte = texte || {}
        this.chart = chart
        this.serie = serie
        this.rueckruf = rueckruf
        this._formatKurs = formatPreis || ((p) => String(p))
        this.formatPreis = (p) => {
            if (this.fenster == null) return this._formatKurs(p)
            try { return this.aktSerie()?.priceFormatter().format(p) ?? String(p) } catch { return String(p) }
        }
        this.fenster = null           // Fenster der Umrechnung (null = Kerzen-Pane, sonst Indikator-Typ)
        this.geste = null             // Fenster, in dem gerade bedient wird
        this.fensterListe = new Map() // Typ → { serie, prim }
        this._req = new Map()         // Fenster → requestUpdate seines Primitives
        this._schilderJe = new Map()
        this.mmr = 0.004
        this.konto = 0
        this.zeiten = []
        this.kerzen = []
        this.iv = 3_600_000
        this.zeichnungen = []
        this.auswahlId = null
        this.hoverId = null
        this.werkzeugTyp = null
        this.entwurf = null           // { typ, punkte }
        this.messErgebnis = null      // [a, b] nach einer Messung
        this.magnetAn = false
        this.fadenkreuzAn = true      // Touch: Finger schiebt ein Fadenkreuz, Tippen setzt den Punkt
        this.touchGeraet = false      // Hauptzeiger ist ein Finger → Fadenkreuz schon beim Wählen des Werkzeugs
        this.kreuz = null             // { x, y } Fadenkreuz in Pixeln, solange per Fadenkreuz gezeichnet wird
        this.finger = null            // { id, cx0, cy0, start (Seiten-y), seit } laufende Berührung im Fadenkreuz-Modus
        this.alarme = []              // Preis-Alarme als Linien: [{ id, preis, gesperrt }] — ziehbar, Tipp öffnet ihr Menü
        this.alarmZug = null          // { id, pointerId, y0, preis, gesperrt, bewegt }
        this.ziehen = null            // { id, anker, x0, y0, L0, p0, orig }
        this.strich = null            // Pinsel: { id, px: [{x, y}], punkte: [{t, p}] } solange gemalt wird
        this.vorschau = new Map()     // id → punkte während des Ziehens
        this.temporaer = []           // Vorschau (KI-Analyse): gezeichnet, nur anklickbar (rueckruf.kiKlick), nicht verschiebbar
        this.verschlucke = false
        this.preisAchsen = []
        this.requestUpdate = () => { for (const f of this._req.values()) f() }

        const ansicht = {
            zOrder: () => 'top',
            renderer: () => ({
                draw: (ziel) => ziel.useMediaCoordinateSpace(({ context, mediaSize }) => this.imFenster(null, () => this.zeichne(context, mediaSize))),
            }),
        }
        this._ansichten = [ansicht]

        this._unten = (e) => this.zeigerUnten(e)
        this._bewegt = (e) => this.zeigerBewegt(e)
        this._oben = (e) => this.zeigerOben(e)
        this._schlucken = (e) => { if (this.verschlucke) { e.stopPropagation(); e.preventDefault() } }
        this._doppel = (e) => this.doppelklick(e)
        this._taste = (e) => this.taste(e)
        this._raus = () => { this.letzterZeiger = null; if (this.fang) { this.fang = null; this.requestUpdate() } }
        this.fang = null
        this.letzterZeiger = null
        window.addEventListener('keydown', this._taste)
        window.addEventListener('keyup', this._taste)
        huelle.addEventListener('pointerleave', this._raus)
        huelle.addEventListener('pointerdown', this._unten, true)
        huelle.addEventListener('pointermove', this._bewegt, true)
        huelle.addEventListener('pointerup', this._oben, true)
        huelle.addEventListener('pointercancel', this._oben, true)
        huelle.addEventListener('mousedown', this._schlucken, true)
        huelle.addEventListener('touchstart', this._schlucken, { capture: true, passive: false })
        huelle.addEventListener('dblclick', this._doppel, true)
        serie.attachPrimitive(this)
    }

    // ── Primitive-Schnittstelle ──────────────────────────────────────────
    attached({ requestUpdate }) { this._req.set(null, requestUpdate) }
    detached() { this._req.delete(null) }
    paneViews() { return this._ansichten }
    updateAllViews() { this.preisAchsen = this.imFenster(null, () => this.baueAchsen()) }
    priceAxisViews() { return this.preisAchsen }

    /** `fn` mit Umrechnung im Fenster `key` (null = Kerzen) — für Zeichnen und Achsen der Fenster-Primitives. */
    imFenster(key, fn) {
        const alt = this.fenster
        this.fenster = key
        try { return fn() } finally { this.fenster = alt }
    }

    /** Serie, an der im aktuellen Fenster umgerechnet wird — null, wenn das Fenster weg ist. */
    aktSerie() { return this.fenster == null ? this.serie : this.fensterListe?.get(this.fenster)?.serie ?? null }

    /** Gehört die Zeichnung ins aktuelle Fenster? */
    meins(z) { return (z?.stil?.fenster ?? null) === (this.fenster ?? null) }

    /** Höhe des Panes, in dem umgerechnet wird. */
    paneHoehe() {
        if (this.fenster == null) return this.chart.panes()[0]?.getHeight() ?? 0
        try { return this.aktSerie()?.getPane().getHeight() ?? 0 } catch { return 0 }
    }

    /**
     * Indikator-Fenster, in denen gezeichnet werden kann: [{ key, serie }] (key = Indikator-Typ).
     * Neue bekommen ein Primitive, verschwundene (oder neu aufgebaute Serien) verlieren es.
     */
    setzeFenster(liste) {
        const neu = new Map((liste || []).filter((f) => f?.key && f.serie).map((f) => [f.key, f.serie]))
        for (const [key, f] of [...this.fensterListe]) {
            if (neu.get(key) === f.serie) continue
            try { f.serie.detachPrimitive(f.prim) } catch { /* Serie schon weg */ }
            this._req.delete(key)
            this.fensterListe.delete(key)
        }
        for (const [key, serie] of neu) {
            if (this.fensterListe.has(key)) continue
            const prim = this.fensterPrimitive(key)
            this.fensterListe.set(key, { serie, prim })
            try { serie.attachPrimitive(prim) } catch { this.fensterListe.delete(key) }
        }
        if (this.geste != null && !this.fensterListe.has(this.geste)) { this.geste = this.fenster = null; this.entwurf = null; this.ziehen = null }
        this.requestUpdate()
    }

    fensterPrimitive(key) {
        let achsen = []
        const ansicht = {
            zOrder: () => 'top',
            renderer: () => ({
                draw: (ziel) => ziel.useMediaCoordinateSpace(({ context, mediaSize }) => this.imFenster(key, () => this.zeichne(context, mediaSize))),
            }),
        }
        return {
            attached: ({ requestUpdate }) => { this._req.set(key, requestUpdate) },
            detached: () => { this._req.delete(key) },
            paneViews: () => [ansicht],
            updateAllViews: () => { achsen = this.imFenster(key, () => this.baueAchsen()) },
            priceAxisViews: () => achsen,
            hitTest: (x, y) => this.imFenster(key, () => this.hitTest(x, y)),
        }
    }

    /** Zeiger-Symbol: die Bibliothek setzt es, wenn hier etwas getroffen wird. */
    hitTest(x, y) {
        if (this.werkzeugTyp) return { cursorStyle: 'crosshair', externalId: 'zeichnen', zOrder: 'top' }
        const t = this.trefferTest(x, y)
        if (!t) {
            const al = this.alarmTreffer(y)
            if (al) return { cursorStyle: al.gesperrt ? 'pointer' : 'ns-resize', externalId: 'alarm' + al.id, zOrder: 'top' }
        }
        if (!t) return this.kiTreffer(x, y) ? { cursorStyle: 'pointer', externalId: 'ki', zOrder: 'top' } : null
        const z = t.z
        return { cursorStyle: z.gesperrt ? 'default' : t.anker != null ? 'grab' : 'move', externalId: String(z.id), zOrder: 'top' }
    }

    abbauen() {
        const h = this.huelle
        h.removeEventListener('pointerdown', this._unten, true)
        h.removeEventListener('pointermove', this._bewegt, true)
        h.removeEventListener('pointerup', this._oben, true)
        h.removeEventListener('pointercancel', this._oben, true)
        h.removeEventListener('mousedown', this._schlucken, true)
        h.removeEventListener('touchstart', this._schlucken, true)
        h.removeEventListener('dblclick', this._doppel, true)
        h.removeEventListener('pointerleave', this._raus)
        window.removeEventListener('keydown', this._taste)
        window.removeEventListener('keyup', this._taste)
        try { this.serie.detachPrimitive(this) } catch { /* Chart schon weg */ }
        for (const f of this.fensterListe.values()) { try { f.serie.detachPrimitive(f.prim) } catch { /* Chart schon weg */ } }
        this.fensterListe.clear()
    }

    // ── Zustand von aussen ───────────────────────────────────────────────
    setzeKerzen(kerzen, iv) {
        this.kerzen = kerzen
        this.zeiten = kerzen.map((k) => k.t)
        this.iv = iv
        this.requestUpdate()
    }

    /**
     * Kerzen für ein Volumenprofil, dessen Bereich vor den geladenen Kerzen
     * beginnt (auf 1h gezeichnet, auf 15m angesehen: 1000 Viertelstunden
     * reichen zehn Tage zurück). Die Chart-Historie bleibt unberührt.
     */
    setzeProfilKerzen(von, bis, kerzen) {
        this._profilKerzen ??= new Map()
        if (this._profilKerzen.size > 20) this._profilKerzen.clear()
        this._profilKerzen.set(`${von}|${bis}`, kerzen || [])
        this.requestUpdate()
    }

    /** Wartet das Profil mit diesen Punkten noch auf nachgeladene Kerzen? */
    profilLaedt(pk) {
        const von = Math.min(pk[0].t, pk[1].t), bis = Math.max(pk[0].t, pk[1].t)
        const k = `${von}|${bis}`
        return !!this._profilAngefragt?.has(k) && !this._profilKerzen?.has(k) && !this._profilFehler?.has(k)
    }

    /** Nachladen scheiterte (Netz): Hinweis „keine Kerzen", nach 30 s darf es neu fragen. */
    profilKerzenFehler(von, bis) {
        const k = `${von}|${bis}`
        this._profilFehler ??= new Set()
        this._profilFehler.add(k)
        this.requestUpdate()
        setTimeout(() => { this._profilFehler?.delete(k); this._profilAngefragt?.delete(k); this.requestUpdate() }, 30000)
    }

    leereProfilKerzen() {
        this._profilFehler?.clear()
        this._avVorlauf?.clear()
        this._avAngefragt?.clear()
        this._avCache?.clear()
        this._avFehler?.clear()
        this._profilKerzen?.clear()
        this._profilAngefragt?.clear()
        this._vpCache?.clear()
    }

    setzeZeichnungen(liste) {
        this.zeichnungen = liste
        // Eine Vorschau gilt nur, bis der gespeicherte Stand zurückkommt.
        for (const id of [...this.vorschau.keys()]) {
            if (!this.ziehen || this.ziehen.id !== id) this.vorschau.delete(id)
        }
        if (this.auswahlId != null && !liste.some((z) => z.id === this.auswahlId)) this.auswahlId = null
        this.requestUpdate()
    }

    setzeWerkzeug(typ) {
        this.werkzeugTyp = typ || null
        this.entwurf = null
        this.finger = null
        // Auf dem Handy steht das Fadenkreuz sofort in der Mitte — man sieht, wo der erste Punkt landet.
        this.strich = null
        const kreuzAn = typ && !werkzeug(typ)?.frei && this.fadenkreuzAn && this.touchGeraet
        // Ein neues Werkzeug beginnt im Kerzenbereich — sonst blieb das Fadenkreuz im Indikator-Fenster
        // der letzten Bedienung hängen, und auf dem Handy liess sich keine Linie mehr in den Chart setzen.
        if (kreuzAn) this.setzeGeste(null)
        this.kreuz = kreuzAn ? this.mitte() : null
        if (!typ) this.fang = null
        if (typ) this.auswahlId = null
        this.requestUpdate()
    }

    setzeAuswahl(id) {
        this.auswahlId = id
        this.requestUpdate()
    }

    /** Skala des Panels ('normal' | 'log' | 'prozent') — neue Linien merken sie sich (siehe fertig). */
    setzeSkala(skala) { this.skala = skala || 'normal' }

    setzeMagnet(an) {
        this.magnetAn = !!an
        if (!this.magnetAn) this.fang = null
        this.requestUpdate()
    }

    setzeTemporaer(liste) {
        this.temporaer = liste || []
        this.requestUpdate()
    }

    abbrechen() {
        // Ein Pfad mit schon zwei festen Punkten wird mit Esc fertig, nicht verworfen
        if (this.pfadFertig()) return true
        const etwas = !!(this.entwurf || this.messErgebnis || this.werkzeugTyp)
        this.entwurf = null
        this.finger = null
        this.strich = null
        if (this.kreuz) this.kreuz = this.werkzeugTyp && this.touchGeraet ? this.kreuz : null
        this.messErgebnis = null
        this.requestUpdate()
        return etwas
    }

    // ── Koordinaten ──────────────────────────────────────────────────────
    zuL(t) { return zeitZuLogisch(t, this.zeiten, this.iv) }
    zuX(t) { return logischZuX(this.chart.timeScale(), this.zuL(t)) }
    zuY(p) { const s = this.aktSerie(); return s ? s.priceToCoordinate(p) : null }
    vonX(x) {
        const L = this.chart.timeScale().coordinateToLogical(x)
        return L == null ? null : logischZuZeit(L, this.zeiten, this.iv)
    }
    vonY(y) { const s = this.aktSerie(); return s ? s.coordinateToPrice(y) : null }

    /**
     * Magnet für dieses Ereignis: Strg (Mac: ⌘) kehrt den Schalter um, solange
     * die Taste gehalten wird — wie bei TradingView.
     */
    magnetFuer(e) {
        // Der Magnet rastet auf Kerzenpreise — in einem Indikator-Fenster gibt es keine
        if (this.fenster != null) return false
        const strg = !!(e && (e.ctrlKey || e.metaKey))
        return this.magnetAn !== strg
    }

    /**
     * Punkt aus Bildschirmkoordinaten; Zeit rastet auf Kerzen, Preis per Magnet
     * auf O/H/L/C der Kerze unter dem Zeiger. Der Magnet ist „stark": er rastet
     * immer auf den nächsten der vier Werte — mit 14 px Fangweite rastete er
     * praktisch nie und sah aus, als wäre er aus.
     */
    punktAus(x, y, magnetAn = this.magnetAn) {
        let L = this.chart.timeScale().coordinateToLogical(x)
        if (L == null) return null
        L = Math.round(L)
        const t = logischZuZeit(L, this.zeiten, this.iv)
        let p = this.vonY(y)
        if (p == null) return null
        if (magnetAn && this.fenster == null && this.aufKerze(L)) p = magnet(p, this.kerzen[L], Infinity)
        return { t, p }
    }

    aufKerze(L) { return L >= 0 && L < this.kerzen.length }

    /** Punkt ohne Einrasten (Pinsel): die Zeit folgt dem Zeiger auch zwischen zwei Kerzen. */
    freierPunkt(x, y) {
        const L = this.chart.timeScale().coordinateToLogical(x)
        const p = this.vonY(y)
        if (L == null || p == null) return null
        const t = logischZuZeit(L, this.zeiten, this.iv)
        return t == null ? null : { t: Math.round(t), p }
    }

    /**
     * Waagrechte Ausdehnung der Fib-Extension in Pixeln: vom Rücksetzer so weit
     * nach rechts, wie der Impuls breit ist (mindestens 40 px), oder mit
     * „verlängern" bis zum Rand.
     */
    fibExtSpanne(pz, s, breite) {
        const links = pz[2].x
        const rechts = s.rechts ? breite : links + Math.max(40, Math.abs(pz[1].x - pz[0].x))
        return [Math.min(links, rechts), Math.max(links, rechts)]
    }

    /** Fangpunkt unter dem Zeiger zeigen, solange gezeichnet wird und der Magnet wirkt. */
    merkeFang(x, y, e) {
        this.letzterZeiger = { x, y }
        const zeichnet = !!(this.werkzeugTyp || this.entwurf || (this.ziehen && this.ziehen.anker != null))
        const L = this.chart.timeScale().coordinateToLogical(x)
        const neu = zeichnet && this.magnetFuer(e) && L != null && this.aufKerze(Math.round(L)) ? this.punktAus(x, y, true) : null
        if ((neu?.t !== this.fang?.t) || (neu?.p !== this.fang?.p)) {
            this.fang = neu
            this.requestUpdate()
        }
    }

    /** Strg gedrückt/losgelassen ohne Mausbewegung: Fangpunkt und Entwurf nachziehen. */
    taste(e) {
        if (e.key !== 'Control' && e.key !== 'Meta') return
        const z = this.letzterZeiger
        if (!z) return
        this.merkeFang(z.x, z.y, e)
        if (this.entwurf) {
            const pt = this.punktAus(z.x, z.y, this.magnetFuer(e))
            if (pt) { this.entwurf.punkte[this.entwurf.punkte.length - 1] = pt; this.requestUpdate() }
        }
    }

    /**
     * Zeigerposition relativ zum Pane, in dem bedient wird. Läuft eine Geste (ziehen,
     * Entwurf, Pinsel, Finger, Alarm), bleibt ihr Pane — sonst das Pane unter dem Zeiger.
     * `key` ist dessen Fenster (null = Kerzen, undefined = ein Pane ohne Zeichnen).
     */
    lokal(e) {
        const r = this.huelle.getBoundingClientRect()
        const x = e.clientX - r.left
        const yGes = e.clientY - r.top
        const breite = this.chart.timeScale().width()
        const laeuft = !!(this.ziehen || this.entwurf || this.strich || this.finger || this.alarmZug)
        const pane = laeuft ? this.paneVon(this.geste) : this.paneBei(yGes)
        if (!pane) return { x, y: yGes, innen: false, key: undefined }
        const y = yGes - pane.oben
        return { x, y, innen: x >= 0 && x < breite && y >= 0 && y < pane.hoehe, key: pane.key }
    }

    /** Oberkante und Höhe der Panes (1 px Trennlinie dazwischen). */
    paneRahmen() {
        const aus = []
        let oben = 0
        for (const p of this.chart.panes()) { const h = p.getHeight(); aus.push({ oben, hoehe: h }); oben += h + 1 }
        return aus
    }

    paneIndexVon(key) {
        if (key == null) return 0
        try { return this.fensterListe?.get(key)?.serie.getPane().paneIndex() ?? -1 } catch { return -1 }
    }

    paneVon(key) {
        const r = this.paneRahmen()[this.paneIndexVon(key)]
        return r ? { ...r, key: key ?? null } : null
    }

    /** Pane unter y — mit Fenster-Schlüssel, oder `key: undefined`, wenn dort nicht gezeichnet wird. */
    paneBei(yGes) {
        const rahmen = this.paneRahmen()
        const i = rahmen.findIndex((r, j) => yGes < r.oben + r.hoehe + (j < rahmen.length - 1 ? 1 : 0))
        if (i <= 0) return { ...(rahmen[0] || { oben: 0, hoehe: 0 }), key: null }
        for (const key of this.fensterListe?.keys() || []) if (this.paneIndexVon(key) === i) return { ...rahmen[i], key }
        return null
    }

    /** Fenster des Panes mit Index i (0 = Kerzen → null), undefined = dort wird nicht gezeichnet. */
    fensterBeiIndex(i) {
        if (!i) return null
        for (const key of this.fensterListe?.keys() || []) if (this.paneIndexVon(key) === i) return key
        return undefined
    }

    /** Pane für eine neue Geste festlegen (aus `lokal`). */
    setzeGeste(key) {
        if (key === undefined || key === (this.geste ?? null)) return
        this.geste = this.fenster = key
        this.fang = null
        this.requestUpdate()
    }

    punkteVon(z) { return this.vorschau.get(z.id) || z.punkte }

    /*
     * Hat die Zeichnung genug Punkte für ihren Typ? Eine Ellipse mit einem
     * Punkt (direkter API-Aufruf, veränderte Sicherung) warf in jedem Frame —
     * danach fehlten alle späteren Zeichnungen, Entwurf und Fadenkreuz, und
     * ältere waren nicht mehr anklickbar. Unvollständige werden übersprungen
     * (in der Objektliste bleiben sie und lassen sich dort löschen).
     */
    vollstaendig(z) {
        const pk = this.punkteVon(z)
        return Array.isArray(pk) && pk.length >= mindestPunkte(z.typ) && pk.every((q) => q && Number.isFinite(q.t) && Number.isFinite(q.p))
    }

    /** Punkte, wie sie gezeichnet und getroffen werden: „fortlaufend" bis zur aktuellen Kerze verlängert. */
    bildPunkte(z, pk) {
        const s = z.stil || {}
        if (!s.fortlaufend || s.rechts || !this.zeiten.length) return pk
        return fortlaufendePunkte(z.typ, pk, this.zeiten[this.zeiten.length - 1], (t) => this.zuL(t), this.fenster == null && this.skala === 'log')
    }

    // ── Anker und Treffer ────────────────────────────────────────────────
    /** Anfasspunkte einer Zeichnung in Pixeln. */
    ankerVon(z, breite) {
        const pk = this.punkteVon(z)
        const X = (t) => this.zuX(t)
        const Y = (p) => this.zuY(p)
        const mitte = (x) => (x == null || x < 0 || x > breite ? breite / 2 : x)
        switch (z.typ) {
            case 'horizontale': return [{ x: mitte(X(pk[0].t)), y: Y(pk[0].p) }]
            case 'strahlH': return [{ x: X(pk[0].t), y: Y(pk[0].p) }]
            case 'vertikale': return [{ x: X(pk[0].t), y: 40 }]
            case 'avwap': {
                const av = this.avwapFuer(pk, stilFuer(z))
                return [{ x: X(pk[0].t), y: av?.ab != null ? Y(av.vwap[av.ab]) : Y(pk[0].p) }]
            }
            case 'position': {
                const x0 = X(pk[0].t)
                const x1 = X(pk[1].t)
                return [
                    { x: x0, y: Y(pk[0].p) },
                    { x: x0, y: Y(pk[1].p) },
                    { x: x0, y: Y(pk[2].p) },
                    { x: x1, y: Y(pk[0].p) },
                ]
            }
            case 'rechteck': {
                // Vier Ecken und vier Kantenmitten (Reihenfolge wie `rechteckGezogen`):
                // an einer Kantenmitte verschiebt man nur diese Kante.
                const xa = X(pk[0].t), xb = stilFuer(z).rechts ? breite : X(pk[1].t), ya = Y(pk[0].p), yb = Y(pk[1].p)
                const xm = xa != null && xb != null ? (xa + xb) / 2 : null
                const ym = ya != null && yb != null ? (ya + yb) / 2 : null
                return [
                    { x: xa, y: ya }, { x: xb, y: yb }, { x: xa, y: yb }, { x: xb, y: ya },
                    { x: xa, y: ym }, { x: xb, y: ym }, { x: xm, y: ya }, { x: xm, y: yb },
                ]
            }
            case 'volprofil': {
                // Übernommene KI-Profile tragen Preis 0 (nur ihr Zeitbereich zählt): Griffe dann auf
                // Höhe der Profilmitte statt weit unter dem Bild (auf Log-Skala gar nicht definiert)
                const vp = pk.some((q) => !(q.p > 0)) ? this.profilFuer(pk, stilFuer(z)) : null
                const ym = vp ? Y((vp.oben + vp.unten) / 2) : 40
                return pk.map((q) => ({ x: X(q.t), y: q.p > 0 ? Y(q.p) : ym }))
            }
            // Pinsel: keine Anfasspunkte (bis zu 200 Punkte) — er wird nur als Ganzes verschoben
            case 'pinsel': return []
            // Smiley: kein Anker (er verdeckte das Gesicht) — gezogen wird es als Ganzes
            case 'emoji': return []
            case 'kanal': {
                // Ecken der Grundlinie, dazu je Kante ein Mittelpunkt: daran verschiebt man
                // die Kante parallel. Der dritte Punkt bleibt unsichtbar, er trägt nur den Abstand.
                const g = this.kanalGeraden(pk)
                if (!g) return pk.slice(0, 2).map((q) => ({ x: X(q.t), y: Y(q.p) }))
                const [[a1, b1], [a2, b2]] = g
                return [a1, b1, { x: (a1.x + b1.x) / 2, y: (a1.y + b1.y) / 2 }, { x: (a2.x + b2.x) / 2, y: (a2.y + b2.y) / 2 }]
            }
            default: return pk.map((q) => ({ x: X(q.t), y: Y(q.p) }))
        }
    }

    /** Abstand der zweiten Kante zur Grundlinie (Preis), aus dem dritten Punkt. */
    kanalVersatz(pk) {
        const [a, b, c] = pk
        if (!c) return 0
        return c.p - preisAufGerade(this.zuL(c.t), this.zuL(a.t), a.p, this.zuL(b.t), b.p)
    }

    /** Was liegt unter (x, y)? Anker der Auswahl zuerst, dann jüngste Zeichnung zuerst. */
    trefferTest(x, y) {
        const breite = this.chart.timeScale().width()
        // Gesperrte liegen hinten: erst alle offenen (jüngste zuerst), dann die gesperrten —
        // ein gesperrter grosser Kanal mit Füllung schluckte sonst jeden Klick auf die Zeichnungen in ihm.
        const offen = this.zeichnungen.filter((z) => this.meins(z)).reverse()
        const reihe = [...offen.filter((z) => !z.gesperrt), ...offen.filter((z) => z.gesperrt)]
        const ausgewaehlt = reihe.find((z) => z.id === this.auswahlId)
        if (ausgewaehlt && !ausgewaehlt.gesperrt && this.vollstaendig(ausgewaehlt)) {
            const a = this.ankerVon(ausgewaehlt, breite).findIndex((q) => q.x != null && q.y != null && Math.hypot(q.x - x, q.y - y) <= ANKER + ((this._treffer || TREFFER_MAUS) > TREFFER_MAUS ? 9 : 3))
            if (a >= 0) return { z: ausgewaehlt, anker: a }
        }
        for (const z of reihe) if (this.trifft(z, x, y, breite)) return { z, anker: null }
        return null
    }

    /** KI-Vorschlag (gestrichelt, mit `ki`-Schlüssel) unter (x, y) — der zuletzt gezeichnete zuerst. */
    kiTreffer(x, y) {
        if (!this.temporaer.length || this.fenster != null) return null
        const breite = this.chart.timeScale().width()
        for (const z of [...this.temporaer].reverse()) if (z.ki && this.trifft(z, x, y, breite)) return z
        return null
    }

    trifft(z, x, y, breite) {
        // Eine kaputte Zeichnung darf den Treffertest der übrigen nicht abbrechen
        if (!this.vollstaendig(z)) return false
        try { return this.trifftRoh(z, x, y, breite) } catch { return false }
    }

    trifftRoh(z, x, y, breite) {
        const TREFFER = this._treffer || TREFFER_MAUS
        const pk = this.bildPunkte(z, this.punkteVon(z))
        const s = stilFuer(z)
        const X = (t) => this.zuX(t)
        const Y = (p) => this.zuY(p)
        switch (z.typ) {
            case 'horizontale': { const yy = Y(pk[0].p); return yy != null && Math.abs(y - yy) <= TREFFER }
            case 'strahlH': { const yy = Y(pk[0].p); const xx = X(pk[0].t); return yy != null && xx != null && x >= xx - TREFFER && Math.abs(y - yy) <= TREFFER }
            case 'vertikale': { const xx = X(pk[0].t); return xx != null && Math.abs(x - xx) <= TREFFER }
            case 'avwap': {
                const av = this.avwapFuer(pk, s)
                if (!av || av.ab == null) return false
                let vx = null, vy = null
                for (let i = av.ab; i < this.kerzen.length; i++) {
                    const kx = X(this.kerzen[i].t), ky = Y(av.vwap[i])
                    if (kx == null || ky == null) continue
                    if (vx != null && abstandZuStrecke(x, y, vx, vy, kx, ky) <= TREFFER) return true
                    vx = kx; vy = ky
                }
                return vx != null && Math.hypot(x - vx, y - vy) <= TREFFER
            }
            case 'trendlinie':
            case 'strahl': {
                const [a, b] = pk.map((q) => ({ x: X(q.t), y: Y(q.p) }))
                if ([a.x, a.y, b.x, b.y].some((v) => v == null)) return false
                return abstandZuStrecke(x, y, a.x, a.y, b.x, b.y, { links: !!s.links, rechts: z.typ === 'strahl' || !!s.rechts }) <= TREFFER
            }
            case 'kanal': {
                const g = this.kanalGeraden(pk)
                if (!g) return false
                return g.some(([a, b]) => abstandZuStrecke(x, y, a.x, a.y, b.x, b.y) <= TREFFER) ||
                    (s.fuellung && this.imKanal(x, y, g))
            }
            case 'rechteck': {
                const x1 = X(pk[0].t), y1 = Y(pk[0].p), y2 = Y(pk[1].p)
                const x2 = s.rechts ? breite : X(pk[1].t)
                return [x1, y1, x2, y2].every((v) => v != null) && imRechteck(x, y, x1, y1, x2, y2, TREFFER)
            }
            case 'volprofil': {
                const x1 = X(Math.min(pk[0].t, pk[1].t)), x2 = X(Math.max(pk[0].t, pk[1].t))
                const vp = this.profilFuer(pk, s)
                if (x1 == null || x2 == null) return false
                // Ohne Profil: der gestrichelte Rahmen (die beiden Senkrechten) ist die Klickfläche
                if (!vp) return Math.abs(x - x1) <= TREFFER || Math.abs(x - x2) <= TREFFER
                return imRechteck(x, y, x1, this.zuY(vp.oben), x2, this.zuY(vp.unten), TREFFER)
            }
            case 'fib': {
                const x1 = X(pk[0].t), x2 = s.rechts ? breite : X(pk[1].t)
                if (x1 == null || x2 == null) return false
                if (x < Math.min(x1, x2) - TREFFER || x > Math.max(x1, x2) + TREFFER) return false
                return fibPreise(pk[0].p, pk[1].p, fibStufenAus(s.stufen, FIB_STUFEN).map((f) => f.w)).some((f) => Math.abs(Y(f.preis) - y) <= TREFFER)
            }
            case 'fibExt': {
                if (pk.length < 3) return false
                const pz = pk.map((q) => ({ x: X(q.t), y: Y(q.p) }))
                if (pz.some((q) => q.x == null || q.y == null)) return false
                if (abstandZuZug(x, y, pz) <= TREFFER) return true
                const [links, rechts] = this.fibExtSpanne(pz, s, breite)
                if (x < links - TREFFER || x > rechts + TREFFER) return false
                return fibExtPreise(pk[0].p, pk[1].p, pk[2].p, fibStufenAus(s.stufen, FIB_EXT_STUFEN).map((f) => f.w))
                    .some((f) => Math.abs(Y(f.preis) - y) <= TREFFER)
            }
            case 'pfeil': {
                const ax = X(pk[0].t), ay = Y(pk[0].p), bx = X(pk[1].t), by = Y(pk[1].p)
                if ([ax, ay, bx, by].some((v) => v == null)) return false
                return abstandZuStrecke(x, y, ax, ay, bx, by) <= TREFFER + (s.breite || 1) / 2
            }
            case 'ellipse': {
                const x1 = X(pk[0].t), y1 = Y(pk[0].p), x2 = X(pk[1].t), y2 = Y(pk[1].p)
                if ([x1, y1, x2, y2].some((v) => v == null)) return false
                const l = ellipseLage(x, y, x1, y1, x2, y2)
                return l.abstand <= TREFFER || (s.fuellung && l.innen)
            }
            case 'pinsel':
            case 'pfad': {
                const zug = pk.map((q) => ({ x: X(q.t), y: Y(q.p) })).filter((q) => q.x != null && q.y != null)
                return abstandZuZug(x, y, zug) <= TREFFER + (s.breite || 2) / 2
            }
            case 'emoji': {
                const xx = X(pk[0].t), yy = Y(pk[0].p)
                if (xx == null || yy == null) return false
                const h = (s.groesse || 28) / 2 + 2
                return Math.abs(x - xx) <= h && Math.abs(y - yy) <= h
            }
            case 'position': {
                const x1 = X(pk[0].t), x2 = X(pk[1].t)
                const ys = [Y(pk[0].p), Y(pk[1].p), Y(pk[2].p)]
                if ([x1, x2, ...ys].some((v) => v == null)) return false
                return imRechteck(x, y, x1, Math.min(...ys), x2, Math.max(...ys), 2)
            }
            case 'text': {
                const xx = X(pk[0].t), yy = Y(pk[0].p)
                if (xx == null || yy == null) return false
                const breiteText = Math.max(30, (s.text || '').length * (s.groesse || 13) * 0.6)
                return imRechteck(x, y, xx - 4, yy - (s.groesse || 13), xx + breiteText, yy + 6)
            }
            default: return false
        }
    }

    kanalGeraden(pk) {
        const [a, b, c] = pk
        const La = this.zuL(a.t), Lb = this.zuL(b.t), Lc = this.zuL(c?.t ?? b.t)
        if (La == null || Lb == null) return null
        const versatz = c ? c.p - preisAufGerade(Lc, La, a.p, Lb, b.p) : 0
        const P = (t, p) => ({ x: this.zuX(t), y: this.zuY(p) })
        const g1 = [P(a.t, a.p), P(b.t, b.p)]
        const g2 = [P(a.t, a.p + versatz), P(b.t, b.p + versatz)]
        if ([...g1, ...g2].some((q) => q.x == null || q.y == null)) return null
        return [g1, g2]
    }

    imKanal(x, y, [g1, g2]) {
        const [a, b] = g1
        if (x < Math.min(a.x, b.x) || x > Math.max(a.x, b.x) || b.x === a.x) return false
        const u = (x - a.x) / (b.x - a.x)
        const y1 = a.y + u * (b.y - a.y)
        const y2 = g2[0].y + u * (g2[1].y - g2[0].y)
        return y >= Math.min(y1, y2) && y <= Math.max(y1, y2)
    }

    /** Preis-Alarme dieses Panels (die Linien zeichnet das Panel als Preislinien, hier nur greifen). */
    setzeAlarme(liste) {
        this.alarme = (liste || []).filter((a) => Number.isFinite(a?.preis))
        if (this.alarmZug && !this.alarme.some((a) => a.id === this.alarmZug.id)) this.alarmZug = null
    }

    /** Alarmlinie auf Höhe y (Maus ±6 px, Finger ±14 px) — die nächste. */
    alarmTreffer(y, toleranz = 6) {
        if (this.fenster != null) return null
        let best = null
        for (const a of this.alarme) {
            const ay = this.zuY(a.preis)
            if (ay == null) continue
            const d = Math.abs(ay - y)
            if (d <= toleranz && (!best || d < best.d)) best = { ...a, d }
        }
        return best
    }

    setzeFadenkreuz(an, touchGeraet = this.touchGeraet) {
        this.fadenkreuzAn = !!an
        this.touchGeraet = !!touchGeraet
        if (!this.fadenkreuzAn) { this.kreuz = null; this.finger = null }
        else if (this.werkzeugTyp && !werkzeug(this.werkzeugTyp)?.frei && this.touchGeraet && !this.kreuz) { this.setzeGeste(null); this.kreuz = this.mitte() }
        this.requestUpdate()
    }

    mitte() {
        const breite = this.chart.timeScale().width()
        const hoehe = this.paneHoehe()
        return breite > 0 && hoehe > 0 ? { x: Math.round(breite / 2), y: Math.round(hoehe / 2) } : null
    }

    /**
     * Fadenkreuz um (dx, dy) vom Start der Berührung verschieben. Ohne laufenden Entwurf wandert es über
     * die Fenstergrenze in ein anderes Fenster, in dem gezeichnet werden kann (Kerzen ↔ Indikator);
     * Werkzeuge, die mit Kerzenpreisen rechnen, bleiben im Kerzenbereich.
     */
    schiebeKreuz(dx, dy) {
        const breite = this.chart.timeScale().width()
        const ziel = { x: this.finger.start.x + dx, y: this.finger.start.y + dy }
        if (!this.entwurf) {
            const rahmen = this.paneRahmen()
            const letzte = rahmen[rahmen.length - 1]
            const yGes = Math.min(Math.max(ziel.y, 0), letzte ? letzte.oben + letzte.hoehe - 1 : 0)
            const p = this.paneBei(yGes)
            const erlaubt = p && p.key !== undefined && !(p.key != null && NUR_KURS.includes(this.werkzeugTyp))
            if (erlaubt && p.key !== (this.geste ?? null)) this.setzeGeste(p.key)
        }
        const oben = this.paneVon(this.geste)?.oben ?? 0
        this.kreuz = kreuzVerschoben({ x: ziel.x, y: ziel.y - oben }, 0, 0, breite, this.paneHoehe())
    }

    /** Fadenkreuz steht an (x, y): Fangpunkt und der wandernde Punkt des Entwurfs folgen ihm. */
    folgeKreuz(e) {
        const { x, y } = this.kreuz
        this.merkeFang(x, y, e)
        if (this.entwurf) {
            const pt = this.punktAus(x, y, this.magnetFuer(e))
            if (pt) this.entwurf.punkte[this.entwurf.punkte.length - 1] = pt
        }
        this.requestUpdate()
    }

    // ── Bedienung ────────────────────────────────────────────────────────
    zeigerUnten(e) {
        if (e.button !== undefined && e.button !== 0) return
        this._treffer = e.pointerType === 'touch' ? TREFFER_FINGER : TREFFER_MAUS
        const { x, y, innen, key } = this.lokal(e)
        // Fadenkreuz-Modus mit stehendem Kreuz: wo der Finger liegt, ist egal (auch auf einem Fenster ohne
        // Zeichnen) — das Kreuz bleibt, wo es steht, und wechselt das Fenster nur durch Schieben (schiebeKreuz)
        const kreuzModus = this.werkzeugTyp && this.fadenkreuzAn && e.pointerType === 'touch' && !werkzeug(this.werkzeugTyp)?.frei
        if (key === undefined && !(kreuzModus && this.kreuz)) return
        if (!(kreuzModus && this.kreuz)) this.setzeGeste(key)
        // Werkzeuge, die mit Kerzenpreisen rechnen, gibt es im Indikator-Fenster nicht
        if (this.werkzeugTyp && this.fenster != null && NUR_KURS.includes(this.werkzeugTyp)) return
        if (this.werkzeugTyp && werkzeug(this.werkzeugTyp)?.frei) {
            // Pinsel: Maus und Finger malen direkt, auch im Fadenkreuz-Modus. Ein Strich lebt vom
            // Ziehen; ein Fadenkreuz, das man erst schiebt und dann antippt, setzt nur Einzelpunkte.
            if (!innen) return
            this.verschlucke = true
            e.stopPropagation()
            e.preventDefault()
            const pt = this.freierPunkt(x, y)
            if (!pt) return
            this.strich = { id: e.pointerId, px: [{ x, y }], punkte: [pt] }
            this.entwurf = { typ: this.werkzeugTyp, punkte: this.strich.punkte }
            try { this.huelle.setPointerCapture(e.pointerId) } catch { /* egal */ }
            this.requestUpdate()
            return
        }
        if (this.werkzeugTyp && this.fadenkreuzAn && e.pointerType === 'touch') {
            // Fadenkreuz-Modus: die Berührung setzt nichts, erst das Loslassen entscheidet (Tippen oder Schieben).
            // Wo der Finger liegt, ist egal (auch auf der Preisachse) — gezeichnet wird am Fadenkreuz.
            this.verschlucke = true
            e.stopPropagation()
            e.preventDefault()
            if (!this.kreuz) {
                this.kreuz = kreuzVerschoben({ x, y }, 0, 0, this.chart.timeScale().width(), this.paneHoehe())
                this.folgeKreuz(e)
            }
            // Start in Seitenkoordinaten: das Kreuz darf beim Schieben das Fenster wechseln
            const oben = this.paneVon(this.geste)?.oben ?? 0
            this.finger = { id: e.pointerId, cx0: e.clientX, cy0: e.clientY, start: { x: this.kreuz.x, y: this.kreuz.y + oben }, seit: performance.now() }
            try { this.huelle.setPointerCapture(e.pointerId) } catch { /* egal */ }
            return
        }
        // Preis-Alarmlinie greifen — im Kerzenbereich (wenn dort keine Zeichnung liegt) und auf der Preisskala
        if (!this.werkzeugTyp && this.alarme.length) {
            const hoehe = this.paneHoehe()
            const al = y >= 0 && y < hoehe && x >= 0 && !(innen && this.trefferTest(x, y)) ? this.alarmTreffer(y, e.pointerType === 'touch' ? 14 : 6) : null
            if (al) {
                this.verschlucke = true
                e.stopPropagation()
                e.preventDefault()
                try { this.huelle.setPointerCapture(e.pointerId) } catch { /* egal */ }
                this.alarmZug = { id: al.id, pointerId: e.pointerId, y0: y, preis: al.preis, gesperrt: !!al.gesperrt, bewegt: false, x, y }
                return
            }
        }
        if (!innen) return
        if (this.werkzeugTyp) {
            this.verschlucke = true
            e.stopPropagation()
            e.preventDefault()
            this.klick(x, y, this.magnetFuer(e))
            return
        }
        if (this.messErgebnis) { this.messErgebnis = null; this.requestUpdate() }
        let t = this.trefferTest(x, y)
        // Klick auf eine Beschriftung: dieselbe Zeichnung, beim Loslassen ohne Ziehen öffnen sich ihre Einstellungen
        if (!t || t.anker == null) {
            const sz = this.schildTreffer(x, y)
            if (sz && this.zeichnungen.includes(sz)) t = { z: sz, anker: null, schild: true }
        }
        if (!t) {
            if (this.auswahlId != null) { this.auswahlId = null; this.rueckruf.auswahl?.(null); this.requestUpdate() }
            // Gestrichelter KI-Vorschlag (Linie oder Beschriftung): anklicken öffnet Übernehmen/Verwerfen, verschieben lässt er sich nicht.
            const sk = this.schildTreffer(x, y)
            const ki = this.kiTreffer(x, y) || (sk?.ki ? sk : null)
            this.rueckruf.kiKlick?.(ki ? ki.ki : null, x, y)
            if (ki) { this.verschlucke = true; e.stopPropagation(); e.preventDefault() }
            return
        }
        this.rueckruf.kiKlick?.(null)
        if (this.auswahlId !== t.z.id) { this.auswahlId = t.z.id; this.rueckruf.auswahl?.(t.z.id); this.requestUpdate() }
        // Gesperrt: nur auswählen (die Stil-Leiste mit dem Schloss erscheint). Ein Klick auf Linie oder
        // Beschriftung öffnet die Einstellungen NICHT — sonst gingen sie bei jedem versehentlichen
        // Klick auf (Wunsch 25.11.2026); über „T" in der Stil-Leiste bleiben sie erreichbar.
        if (t.z.gesperrt) return
        this.verschlucke = true
        e.stopPropagation()
        e.preventDefault()
        try { this.huelle.setPointerCapture(e.pointerId) } catch { /* egal */ }
        this.ziehen = {
            id: t.z.id, anker: t.anker, typ: t.z.typ,
            L0: this.chart.timeScale().coordinateToLogical(x), p0: this.vonY(y),
            orig: this.punkteVon(t.z).map((q) => ({ ...q })), bewegt: false, schild: !!t.schild, x0: x, y0: y,
            schwelle: e.pointerType === 'touch' ? ZIEH_AB_FINGER : ZIEH_AB_MAUS,
        }
    }

    zeigerBewegt(e) {
        if (!this.ziehen) this._treffer = e.pointerType === 'touch' ? TREFFER_FINGER : TREFFER_MAUS
        const { x, y, innen, key } = this.lokal(e)
        if (!this.strich && !this.alarmZug && !this.finger && !this.ziehen && !this.entwurf) {
            if (key === undefined) { if (this.fang) { this.fang = null; this.requestUpdate() } return }
            this.setzeGeste(key)
        }
        if (this.strich) {
            if (e.pointerId !== this.strich.id) return
            e.stopPropagation()
            const letzter = this.strich.px[this.strich.px.length - 1]
            // Erst ab 2 px Abstand ein neuer Punkt — gedünnt wird beim Loslassen
            if (Math.hypot(x - letzter.x, y - letzter.y) < 2) return
            const pt = this.freierPunkt(x, y)
            if (!pt) return
            this.strich.px.push({ x, y })
            this.strich.punkte.push(pt)
            this.requestUpdate()
            return
        }
        if (this.alarmZug) {
            const z = this.alarmZug
            if (e.pointerId !== z.pointerId) return
            e.stopPropagation()
            if (z.gesperrt) return
            if (!z.bewegt && Math.abs(y - z.y0) < 4) return
            const p = this.vonY(y)
            if (p == null || !(p > 0)) return
            z.bewegt = true
            z.preis = p
            this.rueckruf.alarmZiehen?.(z.id, p)
            return
        }
        if (this.finger) {
            if (e.pointerId !== this.finger.id) return
            e.stopPropagation()
            this.schiebeKreuz(e.clientX - this.finger.cx0, e.clientY - this.finger.cy0)
            this.folgeKreuz(e)
            return
        }
        if (innen || this.ziehen) this.merkeFang(x, y, e)
        else if (this.fang) { this.fang = null; this.requestUpdate() }
        if (this.ziehen) {
            e.stopPropagation()
            if (!this.ziehen.bewegt && Math.hypot(x - this.ziehen.x0, y - this.ziehen.y0) < this.ziehen.schwelle) return
            const neu = this.gezogen(x, y, e.shiftKey, this.magnetFuer(e))
            if (neu) {
                this.ziehen.bewegt = true
                this.vorschau.set(this.ziehen.id, neu)
                // Wer mitrechnet (Positionsrechner), bekommt die Punkte schon während des Ziehens
                this.rueckruf.ziehen?.(this.ziehen.id, neu)
                this.requestUpdate()
            }
            return
        }
        if (this.entwurf) {
            const pt = this.punktAus(x, y, this.magnetFuer(e))
            if (!pt) return
            const pk = this.entwurf.punkte
            if (e.shiftKey && pk.length > 1) pt.p = pk[pk.length - 2].p
            pk[pk.length - 1] = pt
            this.requestUpdate()
        }
    }

    zeigerOben(e) {
        this.verschlucke = false
        if (this.strich) {
            const st = this.strich
            if (e.pointerId !== st.id) return
            this.strich = null
            try { this.huelle.releasePointerCapture(e.pointerId) } catch { /* egal */ }
            // Abbruch oder nur getippt: kein Strich. Sonst ausdünnen (Pixel) und die Zeit/Preis-Punkte speichern.
            if (e.type === 'pointercancel' || st.punkte.length < 2) { this.entwurf = null; this.requestUpdate(); return }
            this.fertig(duenneStrich(st.px).map((i) => st.punkte[i]))
            return
        }
        if (this.alarmZug) {
            const z = this.alarmZug
            if (e.pointerId !== z.pointerId) return
            this.alarmZug = null
            try { this.huelle.releasePointerCapture(e.pointerId) } catch { /* egal */ }
            if (e.type === 'pointercancel') { this.rueckruf.alarmZiehen?.(z.id, null); return }
            if (z.bewegt) this.rueckruf.alarmVerschoben?.(z.id, z.preis)
            else this.rueckruf.alarmKlick?.(z.id, z.x, z.y)
            return
        }
        if (this.finger) {
            const f = this.finger
            if (e.pointerId !== f.id) return
            this.finger = null
            try { this.huelle.releasePointerCapture(e.pointerId) } catch { /* egal */ }
            if (e.type !== 'pointercancel' && this.kreuz && istTipp(e.clientX - f.cx0, e.clientY - f.cy0, performance.now() - f.seit)) {
                const { x: kx, y: ky } = this.kreuz
                this.klick(kx, ky, this.magnetFuer(e))
            }
            return
        }
        if (!this.ziehen) return
        const z = this.ziehen
        this.ziehen = null
        try { this.huelle.releasePointerCapture(e.pointerId) } catch { /* egal */ }
        const neu = this.vorschau.get(z.id)
        // pointercancel (Touch-Geste vom Browser übernommen, Fenster verliert den Fokus)
        // ist ein Abbruch, kein Loslassen — die halbe Ziehvorschau wurde sonst gespeichert.
        // Ein Klick aufs Label (kaum bewegt) ist kein Verschieben — sonst schöbe ein Zittern die Zeichnung
        // Antippen (unter der Zieh-Schwelle) setzt `bewegt` gar nicht erst
        const nurGeklickt = z.schild && !z.bewegt
        if (z.bewegt && neu && e.type !== 'pointercancel' && !nurGeklickt) this.rueckruf.aendern?.(z.id, { punkte: neu })
        else {
            this.vorschau.delete(z.id)
            if (nurGeklickt && e.type !== 'pointercancel') {
                const zz = this.zeichnungen.find((q) => q.id === z.id)
                if (zz) this.oeffneEinstellungen(zz)
            }
        }
        this.rueckruf.ziehen?.(z.id, null)
        this.requestUpdate()
    }

    doppelklick(e) {
        const { x, y, innen, key } = this.lokal(e)
        if (key === undefined) return
        this.setzeGeste(key)
        // Der Doppelklick, der einen Pfad beendet hat, gehört dem Zeichnen — nicht dem Vollbild des Charts
        if (innen && Date.now() - (this._fertigZeit || 0) < 700) { e.stopPropagation(); return }
        if (!innen || this.werkzeugTyp) return
        const t = this.trefferTest(x, y)
        if (t && TEXT_TYPEN.includes(t.z.typ)) {
            e.stopPropagation()
            this.rueckruf.textBearbeiten?.(t.z.id)
        } else if (t?.z.typ === 'position') {
            // Doppelklick auf eine Long/Short-Position öffnet den Positionsrechner
            e.stopPropagation()
            this.rueckruf.positionOeffnen?.(t.z.id)
        }
    }

    /** Neue Punkte beim Ziehen: ganzer Körper oder ein Anker. */
    gezogen(x, y, shift, magnetAn = this.magnetAn) {
        const z = this.ziehen
        const orig = z.orig
        if (z.anker == null) {
            const L = this.chart.timeScale().coordinateToLogical(x)
            const p = this.vonY(y)
            if (L == null || p == null || z.L0 == null || z.p0 == null) return null
            const dL = Math.round(L - z.L0)
            const dp = p - z.p0
            return orig.map((q) => ({
                t: z.typ === 'horizontale' ? q.t : logischZuZeit(this.zuL(q.t) + dL, this.zeiten, this.iv),
                p: z.typ === 'vertikale' ? q.p : q.p + dp,
            }))
        }
        const pt = this.punktAus(x, y, magnetAn)
        if (!pt) return null
        const neu = orig.map((q) => ({ ...q }))
        if (z.typ === 'position') {
            if (z.anker === 0) { neu[0] = pt }
            else if (z.anker === 1) neu[1] = { t: orig[1].t, p: pt.p }
            else if (z.anker === 2) neu[2] = { t: orig[2].t, p: pt.p }
            else if (pt.t > orig[0].t) { neu[1] = { t: pt.t, p: orig[1].p }; neu[2] = { t: pt.t, p: orig[2].p } }
            return neu
        }
        if (z.typ === 'kanal') {
            // Anker 0/1: Ecken der Grundlinie; 2: Grundlinie parallel verschieben; 3: zweite Kante
            // parallel verschieben. Der dritte Punkt sitzt danach immer über dem ersten Eckpunkt,
            // im Abstand der zweiten Kante — so bleibt sie parallel, egal welche Ecke man zieht.
            let versatz = this.kanalVersatz(orig)
            const [a, b] = orig
            let na = { ...a }, nb = { ...b }
            if (z.anker === 0) na = pt
            else if (z.anker === 1) nb = pt
            else if (z.anker === 2) {
                const dp = Number.isFinite(z.p0) ? pt.p - z.p0 : 0
                na = { ...a, p: a.p + dp }; nb = { ...b, p: b.p + dp }
                versatz -= dp
            } else if (z.anker === 3) {
                versatz = pt.p - preisAufGerade(this.zuL(pt.t), this.zuL(a.t), a.p, this.zuL(b.t), b.p)
            }
            return [na, nb, { t: na.t, p: na.p + versatz }]
        }
        if (z.typ === 'rechteck') return rechteckGezogen(orig, z.anker, pt)
        if (z.typ === 'horizontale') return [{ t: orig[0].t, p: pt.p }]
        if (z.typ === 'vertikale') return [{ t: pt.t, p: orig[0].p }]
        if (shift && (z.typ === 'trendlinie' || z.typ === 'strahl')) pt.p = orig[1 - z.anker].p
        neu[z.anker] = pt
        return neu
    }

    /** Pfad im Entwurf mit mindestens zwei festen Punkten abschliessen (Enter, Esc). */
    pfadFertig() {
        if (!this.entwurf || !werkzeug(this.entwurf.typ)?.mehr) return false
        const fest = this.entwurf.punkte.slice(0, -1)
        if (fest.length < 2) return false
        this.fertig(fest)
        return true
    }

    klick(x, y, magnetAn = this.magnetAn) {
        const pt = this.punktAus(x, y, magnetAn)
        if (!pt) return
        const def = werkzeug(this.werkzeugTyp)
        if (!def) return
        if (!this.entwurf) {
            if (def.klicks === 1) { this.fertig([pt]); return }
            this.entwurf = { typ: def.typ, punkte: [pt, { ...pt }] }
            this.requestUpdate()
            return
        }
        const pk = this.entwurf.punkte
        pk[pk.length - 1] = pt
        if (def.mehr) {
            // Klick auf den letzten festen Punkt (auch der zweite Klick eines Doppelklicks) beendet
            const fest = pk.slice(0, -1)
            const letzter = fest[fest.length - 1]
            const lx = this.zuX(letzter.t), ly = this.zuY(letzter.p)
            const aufLetztem = lx != null && ly != null && Math.hypot(x - lx, y - ly) <= 8
            if (aufLetztem && fest.length >= def.klicks) { this.fertig(fest); return }
            if (aufLetztem) return
            pk.push({ ...pt })
            if (pk.length > PFAD_MAX) { this.fertig(pk.slice(0, PFAD_MAX)); return }
            this.requestUpdate()
            return
        }
        if (pk.length < def.klicks) { pk.push({ ...pt }); this.requestUpdate(); return }
        this.fertig(pk)
    }

    fertig(punkte) {
        const typ = this.werkzeugTyp
        this._fertigZeit = Date.now()
        this.entwurf = null
        this.kreuz = null
        if (typ === 'alarm') {
            // Werkzeug „Preis-Alarm": der Punkt (am Fadenkreuz, mit Magnet) ist der Preis — der Dialog übernimmt
            this.rueckruf.alarmPreis?.(punkte[0].p)
        } else if (typ === 'messen') {
            this.messErgebnis = punkte
        } else {
            let pk = punkte
            if (typ === 'position') {
                const [e, z] = pk
                const ende = z.t > e.t ? z.t : e.t + 20 * this.iv
                // Ziel = zweiter Klick; Stop gespiegelt bei 1R — wird danach gezogen.
                pk = [e, { t: ende, p: z.p }, { t: ende, p: e.p - (z.p - e.p) }]
            }
            if (typ === 'rechteck' || typ === 'fib' || typ === 'trendlinie' || typ === 'strahl' || typ === 'pfeil' || typ === 'ellipse') {
                if (pk[0].t === pk[1].t && pk[0].p === pk[1].p) { this.rueckruf.werkzeugFertig?.(); this.requestUpdate(); return }
            }
            // Auf einer Log-Skala gezeichnet: der Alarm rechnet die Linie dann ebenfalls im
            // Logarithmus, so wie sie im Bild gerade ist (chart-alarm-regeln.js geradePreis).
            // Im Indikator-Fenster: der „Preis" ist der Wert des Indikators — die Zeichnung merkt sich ihr Fenster
            const stil = this.fenster != null ? { fenster: this.fenster } : this.skala === 'log' ? { skala: 'log' } : null
            this.rueckruf.neu?.({ typ, punkte: pk, ...(stil ? { stil } : {}) })
        }
        this.rueckruf.werkzeugFertig?.()
        this.requestUpdate()
    }

    // ── Zeichnen ─────────────────────────────────────────────────────────
    zeichne(ctx, groesse) {
        const breite = groesse.width
        const hoehe = groesse.height
        ctx.save()
        ctx.font = SCHRIFT
        // KI-Vorschau: alle Beschriftungen stehen am Kursende — sie weichen einander
        // senkrecht aus (HBAR 4h, 29.10.2026: fünf Labels übereinander, keines lesbar).
        this._belegt = []
        this._hoehe = hoehe
        // Beschriftungen merken, damit ein Klick darauf die Einstellungen der Zeichnung öffnet
        this._schilder = []
        ;(this._schilderJe ||= new Map()).set(this.fenster ?? null, this._schilder)
        // Was zur Geste gehört (Entwurf, Messung, Fangpunkt, Fadenkreuz), steht nur in deren Pane
        const geste = (this.fenster ?? null) === (this.geste ?? null)
        if (this.fenster == null) for (const z of this.temporaer) { this._schildVon = z; this.zeichneEine(ctx, z, z.punkte, breite, hoehe, false) }
        this._belegt = null
        const hier = this.zeichnungen.filter((z) => this.meins(z))
        // Gesperrte zuerst — sie liegen im Hintergrund, die offenen darüber
        for (const z of [...hier.filter((x) => x.gesperrt), ...hier.filter((x) => !x.gesperrt)]) {
            if (!this.vollstaendig(z)) continue
            this._schildVon = z
            this.zeichneEine(ctx, z, this.punkteVon(z), breite, hoehe, z.id === this.auswahlId)
        }
        this._schildVon = null
        if (geste && this.entwurf) this.zeichneEine(ctx, { id: -1, typ: this.entwurf.typ, stil: {} }, this.entwurfPunkte(), breite, hoehe, true)
        if (geste && this.messErgebnis) this.zeichneEine(ctx, { id: -2, typ: 'messen', stil: {} }, this.messErgebnis, breite, hoehe, false)
        if (geste && this.fang) {
            // Fangpunkt: hier landet der nächste Klick, wenn der Magnet wirkt.
            const x = this.zuX(this.fang.t), y = this.zuY(this.fang.p)
            if (x != null && y != null) {
                ctx.beginPath()
                ctx.arc(x, y, 4.5, 0, Math.PI * 2)
                ctx.fillStyle = 'rgba(1,180,255,0.25)'
                ctx.fill()
                ctx.lineWidth = 1.5
                ctx.strokeStyle = '#1fd6c4'
                ctx.stroke()
            }
        }
        if (geste && this.kreuz && this.werkzeugTyp) this.zeichneKreuz(ctx, breite, hoehe)
        ctx.restore()
    }

    /** Fadenkreuz des Touch-Zeichnens: über die ganze Fläche, Mitte als Ring (der Finger liegt woanders). */
    zeichneKreuz(ctx, breite, hoehe) {
        const { x, y } = this.kreuz
        ctx.save()
        ctx.strokeStyle = 'rgba(31,214,196,0.75)'
        ctx.lineWidth = 1
        ctx.setLineDash([5, 4])
        ctx.beginPath()
        ctx.moveTo(0, y + 0.5); ctx.lineTo(breite, y + 0.5)
        ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, hoehe)
        ctx.stroke()
        ctx.setLineDash([])
        ctx.beginPath()
        ctx.arc(x, y, 9, 0, Math.PI * 2)
        ctx.lineWidth = 1.5
        ctx.strokeStyle = '#1fd6c4'
        ctx.stroke()
        ctx.restore()
    }

    entwurfPunkte() {
        const pk = this.entwurf.punkte
        if (this.entwurf.typ === 'position' && pk.length === 2) {
            const [e, z] = pk
            const ende = z.t > e.t ? z.t : e.t + 20 * this.iv
            return [e, { t: ende, p: z.p }, { t: ende, p: e.p - (z.p - e.p) }]
        }
        if (this.entwurf.typ === 'kanal' && pk.length === 2) return [...pk, pk[1]]
        return pk
    }

    linie(ctx, ax, ay, bx, by, s) {
        ctx.beginPath()
        ctx.strokeStyle = s.farbe
        ctx.lineWidth = s.breite || 1
        ctx.setLineDash(strichMuster(s.strich, s.breite || 1))
        ctx.moveTo(ax, ay)
        ctx.lineTo(bx, by)
        ctx.stroke()
        ctx.setLineDash([])
    }

    beschriftung(ctx, text, x, y, farbe, { hinten = null, rechtsbuendig = false, groesse = 11 } = {}) {
        if (!text) return
        const b = ctx.measureText(text).width
        const xx = rechtsbuendig ? x - b - 6 : x
        if (this._belegt) {
            const box = { x: xx - 3, y: y - groesse, w: b + 6, h: groesse + 4 }
            y += freieZeile(box, this._belegt, { oben: 0, unten: this._hoehe })
            this._belegt.push({ ...box, y: y - groesse })
        }
        if (hinten) {
            ctx.fillStyle = hinten
            ctx.fillRect(xx - 3, y - groesse, b + 6, groesse + 4)
        }
        ctx.fillStyle = farbe
        ctx.fillText(text, xx, y)
        if (this._schildVon && this._schilder) this._schilder.push({ z: this._schildVon, x: xx - 3, y: y - groesse, w: b + 6, h: groesse + 4 })
    }

    /** Zeichnung, deren Beschriftung unter (x, y) liegt — die zuletzt gezeichnete zuerst. */
    schildTreffer(x, y) {
        const l = this._schilderJe?.get(this.fenster ?? null) || this._schilder || []
        for (let i = l.length - 1; i >= 0; i--) {
            const b = l[i]
            if (x >= b.x - 2 && x <= b.x + b.w + 2 && y >= b.y - 2 && y <= b.y + b.h + 2) return b.z
        }
        return null
    }

    /** Einstellungen einer Zeichnung öffnen: Textstil, Positionsrechner — sonst reicht die Auswahl (Stilleiste). */
    oeffneEinstellungen(z) {
        if (z.typ === 'position') this.rueckruf.positionOeffnen?.(z.id)
        else if (TEXT_TYPEN.includes(z.typ)) this.rueckruf.textBearbeiten?.(z.id)
    }

    /**
     * Beschriftung einer Zeichnung mit ihrer eigenen Grösse (`stil.groesse`) und Lage
     * (`stil.textH`/`stil.textV`). `lage(w, g)` liefert die Grundlinie aus Breite und Grösse.
     */
    eigenerText(ctx, s, lage, hinten = 'rgba(0,0,0,0.45)') {
        if (!s.text) return
        const g = Number(s.groesse) > 0 ? Number(s.groesse) : 11
        ctx.font = `${g}px -apple-system, "Segoe UI", Roboto, sans-serif`
        const { x, y } = lage(ctx.measureText(s.text).width, g)
        this.beschriftung(ctx, s.text, x, y, s.farbe, { hinten, groesse: g })
        ctx.font = SCHRIFT
    }

    /** Fibonacci-Stufen (Retracement und Extension): Linie, Fläche zur Nachbarstufe, „Stufe (Preis)". */
    zeichneFibStufen(ctx, stufen, links, rechts) {
        let yv = null
        for (const f of stufen) {
            const y = this.zuY(f.preis)
            if (y == null || !Number.isFinite(y)) { yv = null; continue }
            if (yv != null) { ctx.fillStyle = mitAlpha(f.farbe, 0.08); ctx.fillRect(links, Math.min(y, yv), rechts - links, Math.abs(y - yv)) }
            this.linie(ctx, links, y, rechts, y, { farbe: f.farbe, breite: 1, strich: 'voll' })
            this.beschriftung(ctx, `${f.stufe} (${this.formatPreis(f.preis)})`, links + 4, y - 3, f.farbe)
            yv = y
        }
    }

    /** Volumenprofil der geladenen Kerzen zwischen den beiden Zeitpunkten (zwischengespeichert). */
    profilFuer(pk, s) {
        const von = Math.min(pk[0].t, pk[1].t), bis = Math.max(pk[0].t, pk[1].t)
        // Beginnt der Bereich vor den geladenen Kerzen, rechnet ein Teil davon
        // ein falsches Profil — dann eigene Kerzen für genau diesen Bereich.
        let quelle = this.kerzen
        if (!this.kerzen.length || this.kerzen[0].t > von) {
            const extra = this._profilKerzen?.get(`${von}|${bis}`)
            if (!extra) {
                this._profilAngefragt ??= new Set()
                const k = `${von}|${bis}`
                if (!this._profilAngefragt.has(k)) { this._profilAngefragt.add(k); this.rueckruf.profilKerzen?.(von, bis) }
                return null
            }
            quelle = extra
        }
        const letzte = quelle[quelle.length - 1]
        const schluessel = `${quelle === this.kerzen ? 'c' : 'x'}|${von}|${bis}|${s.zeilen}|${quelle.length}|${letzte?.t}|${letzte?.v}`
        this._vpCache ??= new Map()
        if (this._vpCache.has(schluessel)) return this._vpCache.get(schluessel)
        const vp = volumenprofil(quelle.filter((k) => k.t >= von && k.t <= bis), { zeilen: s.zeilen || 24 })
        if (this._vpCache.size > 50) this._vpCache.clear()
        this._vpCache.set(schluessel, vp)
        return vp
    }

    /**
     * Anchored VWAP ab dem Anker (zwischengespeichert). `ab` = Index der Kerze, ab der
     * die Linie gezeichnet wird.
     *
     * Liegt der Anker vor den geladenen Kerzen (im 5m reichen 1000 Kerzen nur
     * 3,5 Tage zurück), holt der Chart die Kerzen vom Anker bis zur ersten
     * geladenen nach (`rueckruf.avwapVorlauf`). Ihre Summen gehen als Startwert
     * in die Rechnung, die Linie beginnt dann an der ersten geladenen Kerze —
     * mit dem richtigen Wert, nicht neu ab dort. Bis dahin `{ ab: null, laedt: true }`;
     * reicht die Börse nicht bis zum Anker zurück, `{ ab: null, vor: true }`.
     */
    avwapFuer(pk, s) {
        const k = this.kerzen
        if (!k.length) return null
        const t0 = pk[0].t
        const k0 = k[0].t
        const letzte = k[k.length - 1]
        const vorlauf = this._avVorlauf?.get(t0)
        const schluessel = `av|${t0}|${s.baender || 0}|${k.length}|${k0}|${letzte.t}|${letzte.c}|${letzte.v}|${vorlauf ? vorlauf.bis + ':' + vorlauf.kerzen.length : '-'}`
        this._avCache ??= new Map()
        if (this._avCache.has(schluessel)) return this._avCache.get(schluessel)
        // Anker nach dem Ende der laufenden Kerze (Klick rechts der Daten): es gibt noch nichts zu
        // rechnen — sonst begänne die Linie mit jeder neuen Kerze von vorn bei der neuesten
        const iv = k.length > 1 ? letzte.t - k[k.length - 2].t : 0
        if (iv > 0 && t0 >= letzte.t + iv) return { ab: null, zukunft: true }
        let ab = null
        for (let i = k.length - 1; i >= 0; i--) if (k[i].t <= t0) { ab = i; break }
        let av
        if (ab != null) av = { ab, ...ankerVwap(k, ab, { baender: Number(s.baender) || 0 }) }
        else if (!vorlauf || vorlauf.bis < k0) {
            this._avAngefragt ??= new Set()
            const anfrage = `${t0}|${k0}`
            // Netzfehler: Hinweis, nach 30 s ein neuer Versuch (nicht erst nach Symbol-/Zeiteinheit-Wechsel)
            const fehler = this._avFehler?.get(anfrage)
            if (fehler) {
                if (Date.now() - fehler < 30000) return { ab: null, fehler: true }
                this._avFehler.delete(anfrage)
                this._avAngefragt.delete(anfrage)
            }
            // Nicht beim Ziehen des Ankers: sonst eine Anfrage je Mausbewegung — nach dem Loslassen
            if (!this.ziehen && !this._avAngefragt.has(anfrage)) { this._avAngefragt.add(anfrage); this.rueckruf.avwapVorlauf?.(t0, k0) }
            return { ab: null, laedt: true }
        } else {
            const vk = vorlauf.kerzen
            let i0 = -1
            for (let i = vk.length - 1; i >= 0; i--) if (vk[i].t <= t0) { i0 = i; break }
            if (i0 < 0) av = { ab: null, vor: true }
            else {
                // Nur Kerzen, die ganz vor der ersten geladenen enden — gröbere
                // Vorlauf-Kerzen sonst doppelt gezählt (nach Zurückscrollen).
                const teil = vk.slice(i0).filter((x) => x.t + vorlauf.iv <= k0)
                av = { ab: 0, ...ankerVwap(k, 0, { baender: Number(s.baender) || 0, start: ankerVwapSummen(teil) }) }
            }
        }
        if (this._avCache.size > 50) this._avCache.clear()
        this._avCache.set(schluessel, av)
        return av
    }

    /** Vorlauf eines AVWAP-Ankers liess sich nicht laden (Netz) — `avwapFuer` meldet es und fragt später neu. */
    avwapVorlaufFehler(anker, bis) {
        this._avFehler ??= new Map()
        this._avFehler.set(`${anker}|${bis}`, Date.now())
        this.requestUpdate()
        setTimeout(() => this.requestUpdate(), 30500)
    }

    /** Vorlauf-Kerzen eines AVWAP-Ankers (`ChartPanel.ladeAvwapVorlauf`). */
    setzeAvwapVorlauf(anker, vorlauf) {
        this._avVorlauf ??= new Map()
        if (this._avVorlauf.size > 20) this._avVorlauf.clear()
        this._avVorlauf.set(anker, vorlauf)
        this.requestUpdate()
    }

    /** Polylinie über die Kerzen ab `ab` (Werte je Kerze, `null` = Lücke). */
    kurve(ctx, werte, ab, s) {
        ctx.beginPath()
        ctx.strokeStyle = s.farbe
        ctx.lineWidth = s.breite || 1
        ctx.setLineDash(strichMuster(s.strich, s.breite || 1))
        let offen = false
        for (let i = ab; i < this.kerzen.length; i++) {
            const x = this.zuX(this.kerzen[i].t), y = werte[i] == null ? null : this.zuY(werte[i])
            if (x == null || y == null) { offen = false; continue }
            if (offen) ctx.lineTo(x, y); else { ctx.moveTo(x, y); offen = true }
        }
        ctx.stroke()
        ctx.setLineDash([])
    }

    /**
     * Eine Zeichnung mit ihrer Deckkraft (`stil.deckkraft`, 0,1–1; ohne = voll).
     * Gilt für alles der Zeichnung — Linien, Flächen, Beschriftungen —, nicht für
     * die Anker der Auswahl: die bleiben voll sichtbar, sonst fände man sie nicht.
     */
    zeichneEine(ctx, z, pk, breite, hoehe, ausgewaehlt) {
        const d = z.stil?.deckkraft == null || z.stil.deckkraft === '' ? NaN : Number(z.stil.deckkraft)
        ctx.save()
        // Nie unter 10 % — auch nicht 0 aus einer alten Sicherung oder einem API-Aufruf: unsichtbar fände man sie nicht wieder
        if (Number.isFinite(d) && d < 1) ctx.globalAlpha *= Math.max(0.1, d)
        // Je Zeichnung abgefangen: ein Fehler in einer soll die übrigen, den Entwurf und das Fadenkreuz nicht mitnehmen
        try { this.zeichneInhalt(ctx, z, pk, breite, hoehe, ausgewaehlt) } catch { /* diese eine fehlt im Bild */ } finally { ctx.restore() }
        if (ausgewaehlt) { try { this.zeichneAnker(ctx, z, breite) } catch { /* ohne Anker */ } }
    }

    zeichneInhalt(ctx, z, pk, breite, hoehe, ausgewaehlt) {
        pk = this.bildPunkte(z, pk)
        const s = stilFuer(z)
        const X = (t) => this.zuX(t)
        const Y = (p) => this.zuY(p)
        const fehlt = (...v) => v.some((w) => w == null || !Number.isFinite(w))
        switch (z.typ) {
            case 'horizontale': {
                const y = Y(pk[0].p)
                if (fehlt(y)) return
                this.linie(ctx, 0, y, breite, y, s)
                this.eigenerText(ctx, s, (w, g) => textAnLinie(2, breite, y, s, w, g), null)
                break
            }
            case 'strahlH': {
                const x = X(pk[0].t), y = Y(pk[0].p)
                if (fehlt(x, y)) return
                this.linie(ctx, x, y, breite, y, s)
                // `textPos: 'rechts'` (KI-Vorschläge): am rechten Rand neben der Preisachse, nicht über den Kerzen
                if (s.text && s.textPos === 'rechts' && !s.textH) this.beschriftung(ctx, s.text, breite - 4, y - 4, s.farbe, { rechtsbuendig: true, hinten: 'rgba(0,0,0,0.45)' })
                else this.eigenerText(ctx, s, (w, g) => textAnLinie(x, breite, y, s, w, g), null)
                break
            }
            case 'vertikale': {
                const x = X(pk[0].t)
                if (fehlt(x)) return
                this.linie(ctx, x, 0, x, hoehe, s)
                break
            }
            case 'avwap': {
                const av = this.avwapFuer(pk, s)
                if (!av) return
                if (av.ab == null) {
                    // Anker vor den geladenen Kerzen: Vorlauf lädt noch, oder die Börse reicht nicht so weit — lieber sagen als falsch zeichnen
                    const text = av.laedt ? this.texte.avwapLaedt : av.fehler ? this.texte.avwapFehler : av.zukunft ? this.texte.avwapZukunft : this.texte.avwapVor
                    // Unten links neben dem Logo, nicht oben: dort liegt die Legende (Symbol, OHLC) und überdeckte den Text
                    if (text) this.beschriftung(ctx, text, 56, hoehe - 14, s.farbe, { hinten: 'rgba(0,0,0,0.55)' })
                    return
                }
                const band = { ...s, breite: 1, strich: 'gestrichelt' }
                if (s.baender > 0) {
                    ctx.save(); ctx.globalAlpha *= 0.7
                    this.kurve(ctx, av.oben1, av.ab, band); this.kurve(ctx, av.unten1, av.ab, band)
                    if (s.baender > 1) { ctx.globalAlpha *= 0.7; this.kurve(ctx, av.oben2, av.ab, band); this.kurve(ctx, av.unten2, av.ab, band) }
                    ctx.restore()
                }
                this.kurve(ctx, av.vwap, av.ab, s)
                // Beschriftung am rechten Ende: wo der Einstand der Käufer seit dem Anker jetzt liegt
                const i = this.kerzen.length - 1, ex = X(this.kerzen[i].t), ey = Y(av.vwap[i])
                if (!fehlt(ex, ey)) {
                    // Eigener Text (Stil-Leiste „T" oder Doppelklick) ersetzt „AVWAP", der Preis bleibt dahinter
                    const text = `${s.text || 'AVWAP'} ${this.formatPreis(av.vwap[i])}`
                    const g = Number(s.groesse) > 0 ? Number(s.groesse) : 11
                    ctx.font = `${g}px -apple-system, "Segoe UI", Roboto, sans-serif`
                    const w = ctx.measureText(text).width
                    this.beschriftung(ctx, text, ex + 6 + w <= breite - 4 ? ex + 6 : Math.max(4, ex - w - 6), ey - 5, s.farbe, { hinten: 'rgba(0,0,0,0.45)', groesse: g })
                    ctx.font = SCHRIFT
                }
                break
            }
            case 'trendlinie':
            case 'strahl': {
                const ax = X(pk[0].t), ay = Y(pk[0].p), bx = X(pk[1].t), by = Y(pk[1].p)
                if (fehlt(ax, ay, bx, by)) return
                const v = verlaengere(ax, ay, bx, by, breite, { links: !!s.links, rechts: z.typ === 'strahl' || !!s.rechts })
                this.linie(ctx, v.ax, v.ay, v.bx, v.by, s)
                if (s.text && s.textPos === 'ende') {
                    // KI-Trendlinie: am Ende der Strecke (rechts der letzten Kerze), nicht am zweiten Anker
                    // mitten im Kurs. Reicht der Platz rechts nicht, rechtsbündig VOR dem Ende — immer auf
                    // der Höhe des Endes (früher wurde die Gerade nach links verlängert, und auf einer
                    // kurzen Linie im herausgezoomten Chart stand das Label weit unter ihr).
                    const w = ctx.measureText(s.text).width
                    const ex = Math.min(v.bx, breite), ey = v.bx !== v.ax ? v.ay + (v.by - v.ay) * (ex - v.ax) / (v.bx - v.ax) : v.by
                    const x = ex + 6 + w <= breite - 4 ? ex + 6 : Math.max(4, ex - w - 6)
                    this.beschriftung(ctx, s.text, x, Math.max(14, Math.min(hoehe - 4, ey - 6)), s.farbe, { hinten: 'rgba(0,0,0,0.45)' })
                } else this.eigenerText(ctx, s, () => ({ x: bx + 6, y: by - 4 }))
                break
            }
            case 'kanal': {
                const g = this.kanalGeraden(pk)
                if (!g) return
                const [[a1, b1], [a2, b2]] = g
                if (s.fuellung) {
                    ctx.fillStyle = mitAlpha(s.farbe, 0.12)
                    ctx.beginPath()
                    ctx.moveTo(a1.x, a1.y); ctx.lineTo(b1.x, b1.y); ctx.lineTo(b2.x, b2.y); ctx.lineTo(a2.x, a2.y)
                    ctx.closePath(); ctx.fill()
                }
                this.linie(ctx, a1.x, a1.y, b1.x, b1.y, s)
                this.linie(ctx, a2.x, a2.y, b2.x, b2.y, s)
                this.linie(ctx, a1.x, (a1.y + a2.y) / 2, b1.x, (b1.y + b2.y) / 2, { ...s, strich: 'gestrichelt', breite: 1 })
                // Name (z. B. „Bull-Flagge" der KI-Analyse) über der oberen Kante, an ihrem Anfang
                if (s.text) {
                    const oben = a2.y < a1.y ? a2 : a1
                    this.eigenerText(ctx, s, () => ({ x: oben.x + 4, y: oben.y - 5 }), 'rgba(0,0,0,0.55)')
                }
                break
            }
            case 'rechteck': {
                const x1 = X(pk[0].t), y1 = Y(pk[0].p), y2 = Y(pk[1].p)
                const x2 = s.rechts ? breite : X(pk[1].t)
                if (fehlt(x1, y1, x2, y2)) return
                if (s.fuellung) {
                    ctx.fillStyle = mitAlpha(s.farbe, 0.15)
                    ctx.fillRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1))
                }
                ctx.strokeStyle = s.farbe
                ctx.lineWidth = s.breite || 1
                ctx.setLineDash(strichMuster(s.strich, s.breite || 1))
                ctx.strokeRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1))
                ctx.setLineDash([])
                this.eigenerText(ctx, s, (w, g) => textInBox({ links: Math.min(x1, x2), oben: Math.min(y1, y2), rechts: Math.max(x1, x2), unten: Math.max(y1, y2) }, s, w, g), null)
                break
            }
            case 'volprofil': {
                const x1 = X(Math.min(pk[0].t, pk[1].t)), x2 = X(Math.max(pk[0].t, pk[1].t))
                const vp = this.profilFuer(pk, s)
                if (fehlt(x1, x2)) return
                if (!vp) {
                    // Keine Kerzen (noch nicht geladen, Netzfehler, Bereich hinter der letzten Kerze):
                    // Rahmen und Hinweis statt nichts — sonst liesse sich die Zeichnung nur noch über die Liste finden
                    const farbe = !s.farbe || s.farbe.toLowerCase() === '#26a69a' ? HAUSFARBE : s.farbe
                    this.linie(ctx, x1, 0, x1, hoehe, { farbe: mitAlpha(farbe, 0.5), breite: 1, strich: 'gestrichelt' })
                    this.linie(ctx, x2, 0, x2, hoehe, { farbe: mitAlpha(farbe, 0.5), breite: 1, strich: 'gestrichelt' })
                    const text = this.profilLaedt(pk) ? this.texte.profilLaedt : this.texte.profilLeer
                    if (text) this.beschriftung(ctx, text, Math.min(x1, x2) + 4, 30, farbe, { hinten: 'rgba(0,0,0,0.45)' })
                    return
                }
                const yo = Y(vp.oben), yu = Y(vp.unten)
                if (fehlt(yo, yu)) return
                // Kein Hintergrund und einfarbige Balken (Nutzerwunsch 22.10.2026): ein
                // Profil zeigt, WO gehandelt wurde, nicht Kauf gegen Verkauf. Die alte
                // Vorgabe-Farbe (Grün) gilt als Hausfarbe, gewählte Farben bleiben.
                const farbe = !s.farbe || s.farbe.toLowerCase() === '#26a69a' ? HAUSFARBE : s.farbe
                // Balken von links, längster = 40 % der Bereichsbreite (mindestens 60 px)
                const max = Math.max(...vp.zeilen.map((r) => r.summe))
                const lang = Math.max(60, (x2 - x1) * 0.4)
                // Eigene Deckkraft nur der Balken (Stil-Leiste, unter den Farben); Linien und Schilder bleiben
                const bd = s.balkenDeckkraft == null || s.balkenDeckkraft === '' ? NaN : Number(s.balkenDeckkraft)
                const balken = Number.isFinite(bd) && bd < 1 ? Math.max(0.1, bd) : 1
                for (let i = 0; i < vp.zeilen.length; i++) {
                    const r = vp.zeilen[i]
                    const ya = Y(r.bis), yb = Y(r.von)
                    if (fehlt(ya, yb) || !r.summe) continue
                    const h = Math.max(1, Math.abs(yb - ya) - 1)
                    const inVa = i >= vp.vaVon && i <= vp.vaBis
                    ctx.fillStyle = mitAlpha(farbe, (inVa ? 0.55 : 0.22) * balken)
                    ctx.fillRect(x1, Math.min(ya, yb), lang * r.summe / max, h)
                }
                const ende = s.rechts ? breite : x2
                const marke = (p, farbe, text, strich) => {
                    const y = Y(p)
                    if (fehlt(y)) return
                    this.linie(ctx, x1, y, ende, y, { farbe, breite: 1, strich })
                    // Die Linie selbst ist auch Klickfläche: ein Klick ohne Ziehen öffnet die Einstellungen wie ihre Beschriftung
                    if (this._schildVon && this._schilder) this._schilder.push({ z: this._schildVon, x: Math.min(x1, ende), y: y - TREFFER_MAUS, w: Math.abs(ende - x1), h: 2 * TREFFER_MAUS })
                    this.beschriftung(ctx, `${text} ${this.formatPreis(p)}`, Math.min(ende, breite) - 4, y - 3, farbe, { rechtsbuendig: true, hinten: 'rgba(0,0,0,0.45)' })
                }
                if (s.marken !== false) {
                    marke(vp.poc, '#f5c542', 'POC', 'voll')
                    marke(vp.vah, '#8a9199', 'VAH', 'gestrichelt')
                    marke(vp.val, '#8a9199', 'VAL', 'gestrichelt')
                }
                // Eigene Beschriftung (Stil-Leiste „T" oder Doppelklick) über der linken oberen Ecke des Profils
                if (s.text) {
                    const g = Number(s.groesse) > 0 ? Number(s.groesse) : 11
                    ctx.font = `${g}px -apple-system, "Segoe UI", Roboto, sans-serif`
                    this.beschriftung(ctx, s.text, x1 + 2, Math.max(g + 2, Math.min(yo, yu) - 5), farbe, { hinten: 'rgba(0,0,0,0.45)', groesse: g })
                    ctx.font = SCHRIFT
                }
                break
            }
            case 'fib': {
                const x1 = X(pk[0].t), x2 = s.rechts ? breite : X(pk[1].t)
                if (fehlt(x1, x2)) return
                const links = Math.min(x1, x2), rechts = Math.max(x1, x2)
                const st = fibStufenAus(s.stufen, FIB_STUFEN)
                const preise = fibPreise(pk[0].p, pk[1].p, st.map((f) => f.w))
                this.zeichneFibStufen(ctx, preise.map((f, i) => ({ ...f, farbe: st[i].farbe })), links, rechts)
                const ay = Y(pk[0].p), by = Y(pk[1].p)
                if (!fehlt(ay, by)) this.linie(ctx, X(pk[0].t), ay, X(pk[1].t), by, { farbe: 'rgba(255,255,255,0.3)', breite: 1, strich: 'gestrichelt' })
                break
            }
            case 'fibExt': {
                const pz = pk.map((q) => ({ x: X(q.t), y: Y(q.p) }))
                if (pz.some((q) => fehlt(q.x, q.y))) return
                // Hilfslinien Impuls → Rücksetzer (beim Zeichnen mit zwei Punkten nur der Impuls)
                ctx.save()
                ctx.globalAlpha *= 0.6
                for (let i = 1; i < pz.length; i++) this.linie(ctx, pz[i - 1].x, pz[i - 1].y, pz[i].x, pz[i].y, { farbe: s.farbe, breite: 1, strich: 'gestrichelt' })
                ctx.restore()
                if (pk.length < 3) break
                const [links, rechts] = this.fibExtSpanne(pz, s, breite)
                const st = fibStufenAus(s.stufen, FIB_EXT_STUFEN)
                const preise = fibExtPreise(pk[0].p, pk[1].p, pk[2].p, st.map((f) => f.w))
                this.zeichneFibStufen(ctx, preise.map((f, i) => ({ ...f, farbe: st[i].farbe })), links, rechts)
                break
            }
            case 'pfeil': {
                const ax = X(pk[0].t), ay = Y(pk[0].p), bx = X(pk[1].t), by = Y(pk[1].p)
                if (fehlt(ax, ay, bx, by)) return
                const b = s.breite || 2
                const [f1, f2] = pfeilSpitze(ax, ay, bx, by, b)
                // Schaft endet an der Spitzenbasis — sonst ragt ein dicker Strich vorne heraus
                const mx = (f1.x + f2.x) / 2, my = (f1.y + f2.y) / 2
                const kurz = Math.hypot(bx - ax, by - ay) > Math.hypot(bx - mx, by - my)
                this.linie(ctx, ax, ay, kurz ? mx : bx, kurz ? my : by, s)
                ctx.beginPath()
                ctx.moveTo(bx, by); ctx.lineTo(f1.x, f1.y); ctx.lineTo(f2.x, f2.y); ctx.closePath()
                ctx.fillStyle = s.farbe
                ctx.fill()
                this.eigenerText(ctx, s, (w, g) => ({ x: bx + 6, y: by + (by >= ay ? g + 2 : -4) }))
                break
            }
            case 'ellipse': {
                const x1 = X(pk[0].t), y1 = Y(pk[0].p), x2 = X(pk[1].t), y2 = Y(pk[1].p)
                if (fehlt(x1, y1, x2, y2)) return
                ctx.beginPath()
                ctx.ellipse((x1 + x2) / 2, (y1 + y2) / 2, Math.abs(x2 - x1) / 2, Math.abs(y2 - y1) / 2, 0, 0, Math.PI * 2)
                if (s.fuellung) { ctx.fillStyle = mitAlpha(s.farbe, 0.15); ctx.fill() }
                ctx.strokeStyle = s.farbe
                ctx.lineWidth = s.breite || 1
                ctx.setLineDash(strichMuster(s.strich, s.breite || 1))
                ctx.stroke()
                ctx.setLineDash([])
                break
            }
            case 'pinsel': {
                const zug = pk.map((q) => ({ x: X(q.t), y: Y(q.p) })).filter((q) => !fehlt(q.x, q.y))
                if (zug.length < 2) return
                ctx.beginPath()
                ctx.strokeStyle = s.farbe
                ctx.lineWidth = s.breite || 2
                ctx.lineCap = 'round'
                ctx.lineJoin = 'round'
                ctx.setLineDash(strichMuster(s.strich, s.breite || 2))
                ctx.moveTo(zug[0].x, zug[0].y)
                for (let i = 1; i < zug.length; i++) ctx.lineTo(zug[i].x, zug[i].y)
                ctx.stroke()
                ctx.setLineDash([])
                break
            }
            case 'position': {
                const x1 = X(pk[0].t), x2 = X(pk[1].t)
                const ye = Y(pk[0].p), yz = Y(pk[1].p), ys = Y(pk[2].p)
                if (fehlt(x1, x2, ye, yz, ys)) return
                const w = positionWerte(pk[0].p, pk[1].p, pk[2].p)
                const l = Math.min(x1, x2), b = Math.abs(x2 - x1)
                ctx.fillStyle = 'rgba(38,166,154,0.22)'
                ctx.fillRect(l, Math.min(ye, yz), b, Math.abs(yz - ye))
                ctx.fillStyle = 'rgba(255,105,96,0.22)'
                ctx.fillRect(l, Math.min(ye, ys), b, Math.abs(ys - ye))
                this.linie(ctx, l, ye, l + b, ye, { farbe: '#e0e0e0', breite: 1, strich: 'voll' })
                const pct = (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)} %`
                this.beschriftung(ctx, `${w.long ? 'Long' : 'Short'} · ${w.rr != null ? w.rr.toFixed(2) : '—'} R${w.stimmig ? '' : ' ⚠'}`, l + 4, ye - 4, '#e0e0e0', { hinten: 'rgba(0,0,0,0.55)' })
                this.beschriftung(ctx, `Ziel ${this.formatPreis(pk[1].p)} (${pct(w.zielPct)})`, l + 4, yz + (yz < ye ? 13 : -4), '#26a69a', { hinten: 'rgba(0,0,0,0.55)' })
                this.beschriftung(ctx, `Stop ${this.formatPreis(pk[2].p)} (${pct(w.stopPct)})`, l + 4, ys + (ys < ye ? 13 : -4), '#ff6960', { hinten: 'rgba(0,0,0,0.55)' })
                if (s.rechner) this.zeichneRechner(ctx, pk, s.rechner, l, b, ye, ys, hoehe, ausgewaehlt)
                break
            }
            case 'pfad': {
                const zug = pk.map((q) => ({ x: X(q.t), y: Y(q.p) })).filter((q) => !fehlt(q.x, q.y))
                if (zug.length < 2) return
                const b = s.breite || 2
                const n = zug.length
                const a = zug[n - 2], e = zug[n - 1]
                const spitze = s.spitze !== false && Math.hypot(e.x - a.x, e.y - a.y) > 4
                const [f1, f2] = spitze ? pfeilSpitze(a.x, a.y, e.x, e.y, b) : [null, null]
                ctx.beginPath()
                ctx.strokeStyle = s.farbe
                ctx.lineWidth = b
                ctx.lineCap = 'round'
                ctx.lineJoin = 'round'
                ctx.setLineDash(strichMuster(s.strich, b))
                ctx.moveTo(zug[0].x, zug[0].y)
                for (let i = 1; i < n - 1; i++) ctx.lineTo(zug[i].x, zug[i].y)
                // letztes Stück endet an der Spitzenbasis — sonst ragt ein dicker Strich vorne heraus
                if (spitze) ctx.lineTo((f1.x + f2.x) / 2, (f1.y + f2.y) / 2); else ctx.lineTo(e.x, e.y)
                ctx.stroke()
                ctx.setLineDash([])
                if (spitze) {
                    ctx.beginPath()
                    ctx.moveTo(e.x, e.y); ctx.lineTo(f1.x, f1.y); ctx.lineTo(f2.x, f2.y); ctx.closePath()
                    ctx.fillStyle = s.farbe
                    ctx.fill()
                }
                break
            }
            case 'emoji': {
                const x = X(pk[0].t), y = Y(pk[0].p)
                if (fehlt(x, y)) return
                ctx.font = `${s.groesse || 28}px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif`
                ctx.textAlign = 'center'
                ctx.textBaseline = 'middle'
                ctx.fillText(s.zeichen || '🙂', x, y)
                ctx.textAlign = 'left'
                ctx.textBaseline = 'alphabetic'
                ctx.font = SCHRIFT
                break
            }
            case 'text': {
                const x = X(pk[0].t), y = Y(pk[0].p)
                if (fehlt(x, y)) return
                ctx.font = `${s.groesse || 13}px -apple-system, "Segoe UI", Roboto, sans-serif`
                this.beschriftung(ctx, s.text || '…', x, y, s.farbe, { hinten: 'rgba(0,0,0,0.45)' })
                ctx.font = SCHRIFT
                break
            }
            case 'messen': {
                const [a, b] = pk
                const x1 = X(a.t), y1 = Y(a.p), x2 = X(b.t), y2 = Y(b.p)
                if (fehlt(x1, y1, x2, y2)) return
                const m = messung(a, b, this.iv)
                const farbe = m.dp >= 0 ? '#26a69a' : '#ff6960'
                ctx.fillStyle = mitAlpha(farbe, 0.15)
                ctx.fillRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1))
                this.linie(ctx, x1, y1, x2, y2, { farbe, breite: 1, strich: 'gestrichelt' })
                const text = `${m.dp >= 0 ? '+' : ''}${this.formatPreis(m.dp)} (${m.pct >= 0 ? '+' : ''}${m.pct.toFixed(2)} %) · ${m.kerzen} Kerzen · ${dauerText(m.dauerMs)}`
                this.beschriftung(ctx, text, (x1 + x2) / 2 - ctx.measureText(text).width / 2, Math.max(y1, y2) + 16, '#fff', { hinten: mitAlpha(farbe, 0.85) })
                break
            }
        }
    }

    /** Wartungsmarge des Symbols (Bruch) für den Positionsrechner. */
    setzeMmr(mmr) {
        this.mmr = mmr > 0 ? mmr : 0.004
        this.requestUpdate()
    }

    /** Kontostand der Börse: gilt, wo die Position selbst keinen hat (`stores/boersenKonto.js`). */
    setzeKonto(wert) {
        this.konto = wert > 0 ? wert : 0
        this.requestUpdate()
    }

    /** Foto für die KI (`ChartPanel.bildschirmfoto({ ohneKontowerte })`): Rechner ohne Beträge und Kontoanteile. */
    setzeFoto(an) {
        this.foto = !!an
        this.requestUpdate()
    }

    /**
     * Positionsrechner (`shared/tradeRechner.js`): Liq-Linie gestrichelt über die
     * Box, daneben Menge, Nominal, Marge, Verlust/Gewinn — unter der Stop-Seite.
     * Ausgewählt steht das alles im Rechner-Feld (`PositionsRechner.vue`), im
     * Chart dann nur die Liq-Linie und eine Warnung. Ebenso im Foto für die KI
     * (`foto`) — dort auch die Warnung ohne Betrag: aus Einsatz und Verlust in
     * % vom Konto liess sich der Kontostand der Börse zurückrechnen.
     */
    zeichneRechner(ctx, pk, eingabe, l, b, ye, ys, hoehe, ausgewaehlt = false) {
        const mitKonto = eingabe.konto > 0 || !this.konto ? eingabe : { ...eingabe, konto: this.konto }
        const r = rechnePosition({ einstieg: pk[0].p, ziel: pk[1].p, stop: pk[2].p, eingabe: mitKonto, mmr: this.mmr })
        if (!r) return
        const orange = '#ff9800'
        const yl = this.zuY(r.liq)
        if (yl != null && r.haltbar) {
            this.linie(ctx, l, yl, l + b, yl, { farbe: orange, breite: 1, strich: 'gestrichelt' })
            this.beschriftung(ctx, `Liq ${this.formatPreis(r.liq)} (${r.liqPct >= 0 ? '+' : ''}${r.liqPct.toFixed(2)} %)`, l + b - 4 - ctx.measureText(`Liq ${this.formatPreis(r.liq)} (+00.00 %)`).width, yl - 4, orange, { hinten: 'rgba(0,0,0,0.55)' })
        }
        const zahl = (v, st = 2) => (v == null || !Number.isFinite(v) ? '—' : v.toLocaleString('de-CH', { maximumFractionDigits: st, minimumFractionDigits: st }))
        const vz = (v) => (v == null ? '—' : `${v >= 0 ? '+' : ''}${zahl(v)}`)
        const menge = r.menge >= 100 ? zahl(r.menge, 0) : r.menge >= 1 ? zahl(r.menge, 3) : zahl(r.menge, 6)
        const zeilen = [
            `Menge ${menge} · Nominal ${zahl(r.nominal)} USDT`,
            `Marge ${zahl(r.marge)} USDT · ${r.hebel}×${r.margeKontoPct != null ? ` (Einsatz ${zahl(r.margeKontoPct, 1)} % vom Konto)` : ''}`,
            `Stop ${vz(r.verlustStop)} USDT${r.kontoRisikoPct != null ? ` (${zahl(r.kontoRisikoPct, 2)} % Konto)` : ''} · Ziel ${vz(r.gewinnZiel)} USDT`,
        ]
        if (ausgewaehlt || this.foto) zeilen.length = 0
        if (r.liqVorStop) zeilen.push(r.haltbar ? `⚠ Liq vor dem Stop${this.foto ? '' : ` — Verlust ${vz(r.verlustLiq)} USDT`}` : '⚠ Hebel nicht haltbar (Wartungsmarge)')
        // Unter die Stop-Seite der Box; reicht der Platz nicht, darüber.
        const zh = 15
        const unten = ys > ye
        let y0 = unten ? ys + 18 : ys - 6 - (zeilen.length - 1) * zh
        if (unten && y0 + zeilen.length * zh > hoehe) y0 = ys - 6 - (zeilen.length - 1) * zh - 14
        zeilen.forEach((text, i) => {
            const warn = text.startsWith('⚠')
            this.beschriftung(ctx, text, l + 4, y0 + i * zh, warn ? orange : '#e0e0e0', { hinten: warn ? 'rgba(80,40,0,0.85)' : 'rgba(0,0,0,0.65)' })
        })
    }

    zeichneAnker(ctx, z, breite) {
        if (z.typ === 'pinsel') return
        if (z.typ === 'emoji') {
            // Ausgewählt: gestrichelter Rahmen statt Anker
            const q = this.punkteVon(z)[0]
            const x = q && this.zuX(q.t), y = q && this.zuY(q.p)
            if (x == null || y == null) return
            const h = (stilFuer(z).groesse || 28) / 2 + 4
            ctx.save()
            ctx.setLineDash([3, 3])
            ctx.strokeStyle = '#29b6f6'
            ctx.lineWidth = 1
            ctx.strokeRect(Math.round(x - h) + 0.5, Math.round(y - h) + 0.5, Math.round(2 * h), Math.round(2 * h))
            ctx.restore()
            return
        }
        const anker = z.id === -1 ? (this.entwurf?.punkte || []).map((q) => ({ x: this.zuX(q.t), y: this.zuY(q.p) })) : this.ankerVon(z, breite)
        for (const a of anker) {
            if (a.x == null || a.y == null) continue
            ctx.beginPath()
            ctx.arc(a.x, a.y, ANKER, 0, Math.PI * 2)
            ctx.fillStyle = '#131722'
            ctx.fill()
            ctx.lineWidth = 1.5
            ctx.strokeStyle = '#29b6f6'
            ctx.stroke()
        }
    }

    /** Preisbeschriftung an der Achse: Horizontalen immer, Auswahl an ihren Punkten. */
    baueAchsen() {
        const aus = []
        const serie = this.aktSerie()
        const etikett = (p, farbe) => ({
            coordinate: () => serie?.priceToCoordinate(p) ?? -100,
            text: ((tx) => () => tx)(this.formatPreis(p)),
            textColor: () => '#ffffff',
            backColor: () => farbe,
            visible: () => true,
            tickVisible: () => true,
        })
        for (const z of this.zeichnungen) {
            if (!this.meins(z) || !this.vollstaendig(z)) continue
            const s = stilFuer(z)
            const pk = this.punkteVon(z)
            if (z.typ === 'horizontale' || z.typ === 'strahlH') aus.push(etikett(pk[0].p, s.farbe))
            else if (z.id === this.auswahlId) {
                if (z.typ === 'position') { aus.push(etikett(pk[1].p, '#26a69a')); aus.push(etikett(pk[2].p, '#ff6960')); aus.push(etikett(pk[0].p, '#787b86')) }
                else if (z.typ === 'avwap') {
                    // Beim AVWAP zählt nur die Zeit; der Klickpreis ist zufällig — an der Achse steht sein Wert am Anker
                    const av = this.avwapFuer(pk, s)
                    if (av?.ab != null && Number.isFinite(av.vwap?.[av.ab])) aus.push(etikett(av.vwap[av.ab], '#29b6f6'))
                } else if (z.typ !== 'vertikale' && z.typ !== 'pinsel' && z.typ !== 'emoji') {
                    // Übernommene KI-Profile tragen Preis 0 (nur ihr Zeitbereich zählt)
                    for (const q of pk) if (!(z.typ === 'volprofil' && !(q.p > 0))) aus.push(etikett(q.p, '#29b6f6'))
                }
            }
        }
        // Fadenkreuz (Touch): sein Preis an der Achse — mit Magnet der Fangpreis, an dem der Punkt landet
        if (this.kreuz && this.werkzeugTyp && (this.fenster ?? null) === (this.geste ?? null)) {
            const p = this.fang?.p ?? this.vonY(this.kreuz.y)
            if (p != null) aus.push(etikett(p, '#1fd6c4'))
        }
        return aus
    }
}
