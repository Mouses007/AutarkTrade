/**
 * Bringt Indikator-Instanzen eines Panels in den Chart.
 *
 * Die Rechnung kommt aus `indikatorRegister.js`; hier geht es nur um Serien,
 * Panes und das Nachführen bei der laufenden Kerze.
 *
 * Panes: Indikatoren mit `ort: 'eigen'` bekommen je ein Pane unter den
 * Kerzen, in der Reihenfolge der Instanzen. Ändert sich die Zusammensetzung
 * (hinzu, weg, Parameter, Farbe), wird alles abgebaut und neu aufgebaut —
 * leere Panes räumt die Bibliothek selbst ab. Das ist bei einem Dutzend Serien
 * billiger und vor allem einfacher als jede Umsortierung von Pane-Indizes.
 *
 * Bei der laufenden Kerze wird neu gerechnet (ein paar tausend Werte, im
 * Millisekundenbereich) und nur der letzte Punkt jeder Serie aktualisiert.
 */
import { LineSeries, HistogramSeries, AreaSeries, CandlestickSeries, LineStyle } from 'lightweight-charts'
import { INDIKATOREN, rechneIndikator, ausgabenVon, saubereParams, UNSICHTBAR } from './indikatorRegister.js'
import { MomentumZeichnung } from './momentumZeichnung.js'
import { VwapVectorZeichnung, vektorFarben } from './vwapVectorZeichnung.js'
import { SignalZeichnung } from './signalZeichnung.js'
import { CvZeichnung } from './cvZeichnung.js'
import { VrvpZeichnung } from './vrvpZeichnung.js'
import { SessionVpZeichnung } from './sessionVpZeichnung.js'
import { FootprintZeichnung } from './footprintZeichnung.js'
import { logischZuX } from './zeichnungen/geometrie.js'

const GRUEN = 'rgba(38,166,154,0.7)'
const ROT = 'rgba(255,105,96,0.7)'

/*
 * MACD-Histogramm in vier Stufen wie bei TradingView: über null kräftig grün,
 * solange es wächst, blass, wenn es schrumpft; unter null kräftig rot, solange
 * es fällt, blass, wenn es sich null nähert. So sieht man das Nachlassen des
 * Schwungs, bevor das Histogramm die Seite wechselt.
 */
const HIST4 = { hochSteigt: '#26a69a', hochFaellt: '#b2dfdb', tiefSteigt: '#ffcdd2', tiefFaellt: '#ff5252' }
function vierFarben(w, vorher) {
    const steigt = vorher == null || w >= vorher
    if (w >= 0) return steigt ? HIST4.hochSteigt : HIST4.hochFaellt
    return steigt ? HIST4.tiefSteigt : HIST4.tiefFaellt
}

/**
 * Band eines Oszillators (RSI 30–70, Stochastik 20–80) wie bei TradingView:
 * getönter Streifen zwischen den Marken, Ausschläge darüber grün, darunter rot
 * gefüllt — bis zur Marke, nicht bis zum Rand.
 */
class BandZeichnung {
    constructor({ chart, serie, band }) {
        this.chart = chart
        this.serie = serie
        this.band = band
        this.werte = []
        this.requestUpdate = () => {}
        this._ansichten = [{
            zOrder: () => 'bottom',
            renderer: () => ({ draw: (ziel) => ziel.useMediaCoordinateSpace(({ context, mediaSize }) => this.zeichne(context, mediaSize)) }),
        }]
        serie.attachPrimitive(this)
    }
    attached({ requestUpdate }) { this.requestUpdate = requestUpdate }
    detached() { this.requestUpdate = () => {} }
    paneViews() { return this._ansichten }
    updateAllViews() {}
    abbauen() { try { this.serie.detachPrimitive(this) } catch { /* weg */ } }
    setze(werte) { this.werte = werte || []; this.requestUpdate() }

    zeichne(ctx, g) {
        const yO = this.serie.priceToCoordinate(this.band.oben)
        const yU = this.serie.priceToCoordinate(this.band.unten)
        if (yO == null || yU == null) return
        ctx.fillStyle = 'rgba(126,87,194,0.10)'
        ctx.fillRect(0, Math.min(yO, yU), g.width, Math.abs(yU - yO))
        const ts = this.chart.timeScale()
        const fuelle = (grenze, yGrenze, ueber, farbe) => {
            ctx.fillStyle = farbe
            let stueck = []
            const zu = () => {
                if (stueck.length > 1) {
                    ctx.beginPath()
                    ctx.moveTo(stueck[0][0], yGrenze)
                    for (const [x, y] of stueck) ctx.lineTo(x, y)
                    ctx.lineTo(stueck[stueck.length - 1][0], yGrenze)
                    ctx.closePath()
                    ctx.fill()
                }
                stueck = []
            }
            for (let i = 0; i < this.werte.length; i++) {
                const w = this.werte[i]
                const x = logischZuX(ts, i)
                if (w == null || x == null) { zu(); continue }
                const drin = ueber ? w > grenze : w < grenze
                const y = this.serie.priceToCoordinate(drin ? w : grenze)
                if (y == null) { zu(); continue }
                // An der Marke abgeschnitten: wo die Linie innerhalb liegt, hat die Fläche die Höhe null.
                stueck.push([x, y])
            }
            zu()
        }
        fuelle(this.band.oben, yO, true, 'rgba(38,166,154,0.28)')
        fuelle(this.band.unten, yU, false, 'rgba(255,82,82,0.28)')
    }
}

/**
 * Trendwächter: Leuchtband von der Linie zum Kurs (an der Linie kräftig, nach ~45 px
 * durchsichtig — eine Fläche bis zur Kerzenmitte hatte einen zackigen Rand),
 * am Trendwechsel eine feine gepunktete Brücke von der alten zur neuen Linie und ein Punkt
 * auf der neuen Linie. Ohne das lasen sich die Linien wie lose Striche. Daten aus `_tw`.
 */
class TrendFlaeche {
    constructor({ chart, serie }) {
        this.chart = chart
        this.serie = serie
        this.tw = null
        this.stil = {}
        this.requestUpdate = () => {}
        const ansicht = (ebene, fn) => ({
            zOrder: () => ebene,
            renderer: () => ({ draw: (ziel) => ziel.useMediaCoordinateSpace(({ context }) => fn(context)) }),
        })
        // Fläche und Brücke unter den Kerzen, die Punkte über der Linie
        this._ansichten = [ansicht('bottom', (c) => this.zeichneFlaeche(c)), ansicht('top', (c) => this.zeichnePunkte(c))]
        serie.attachPrimitive(this)
    }
    attached({ requestUpdate }) { this.requestUpdate = requestUpdate }
    detached() { this.requestUpdate = () => {} }
    paneViews() { return this._ansichten }
    updateAllViews() {}
    abbauen() { try { this.serie.detachPrimitive(this) } catch { /* weg */ } }
    setze(tw, stil) { this.tw = tw || null; this.stil = stil || {}; this.requestUpdate() }

    bereich() {
        const ts = this.chart.timeScale()
        const sicht = ts.getVisibleLogicalRange()
        const n = this.tw.linie.length
        return { ts, von: Math.max(1, Math.floor(sicht?.from ?? 0) - 1), bis: Math.min(n - 1, Math.ceil(sicht?.to ?? n) + 1) }
    }

    /** Kerzen, an denen der Trend gekippt ist (die erste Kerze der neuen Richtung). */
    istWechsel(i) {
        const r = this.tw.richtung
        return (r[i] === 1 || r[i] === -1) && (r[i - 1] === 1 || r[i - 1] === -1) && r[i] !== r[i - 1]
    }

    zeichneFlaeche(ctx) {
        const tw = this.tw
        if (!tw) return
        const { ts, von, bis } = this.bereich()
        const y = (p) => (p == null ? null : this.serie.priceToCoordinate(p))
        const farbe = (r) => (r === 1 ? this.stil.auf : this.stil.ab)
        // Läufe gleicher Richtung sammeln: [x, yLinie, yMitte]
        const laeufe = []
        let lauf = null
        for (let i = von - 1; i <= bis; i++) {
            const r = tw.richtung[i]
            const x = logischZuX(ts, i), yl = y(tw.linie[i]), ym = y(tw.mitte[i])
            if ((r !== 1 && r !== -1) || x == null || yl == null || ym == null) { lauf = null; continue }
            if (!lauf || lauf.r !== r) { lauf = { r, p: [] }; laeufe.push(lauf) }
            lauf.p.push([x, yl, ym])
        }
        if (this.stil.flaeche) {
            // Leuchtband: die Linie mehrfach breit und blass nachgezogen, beschnitten auf die
            // Kursseite (Polygon Linie → Kerzenmitte). Ein Verlauf in Streifen je Kerze zeigte
            // senkrechte Nähte; so bleibt das Band nahtlos und läuft zum Kurs hin aus.
            for (const { r, p } of laeufe) {
                if (p.length < 2) continue
                ctx.save()
                ctx.beginPath()
                p.forEach(([x, yl], j) => (j ? ctx.lineTo(x, yl) : ctx.moveTo(x, yl)))
                for (let j = p.length - 1; j >= 0; j--) ctx.lineTo(p[j][0], p[j][2])
                ctx.closePath()
                ctx.clip()
                ctx.strokeStyle = mitAlpha(farbe(r), 0.055)
                ctx.lineJoin = 'round'
                ctx.beginPath()
                p.forEach(([x, yl], j) => (j ? ctx.lineTo(x, yl) : ctx.moveTo(x, yl)))
                for (const w of [90, 64, 44, 28, 16, 8]) { ctx.lineWidth = w; ctx.stroke() }
                ctx.restore()
            }
        }
        // Brücke am Trendwechsel: der Sprung von der alten zur neuen Linie, fein und gepunktet
        for (let k = 1; k < laeufe.length; k++) {
            const alt = laeufe[k - 1].p, neu = laeufe[k].p
            const [x0, y0] = alt[alt.length - 1], [x1, y1] = neu[0]
            ctx.save()
            ctx.strokeStyle = mitAlpha(farbe(laeufe[k].r), 0.55)
            ctx.lineWidth = 1
            ctx.setLineDash([2, 3])
            ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke()
            ctx.restore()
        }
    }

    zeichnePunkte(ctx) {
        const tw = this.tw
        if (!tw || !this.stil.signale) return
        const { ts, von, bis } = this.bereich()
        for (let i = von; i <= bis; i++) {
            if (!this.istWechsel(i)) continue
            const x = logischZuX(ts, i)
            const yl = tw.linie[i] == null ? null : this.serie.priceToCoordinate(tw.linie[i])
            if (x == null || yl == null) continue
            const f = tw.richtung[i] === 1 ? this.stil.auf : this.stil.ab
            ctx.beginPath(); ctx.arc(x, yl, 6, 0, Math.PI * 2); ctx.fillStyle = mitAlpha(f, 0.25); ctx.fill()
            ctx.beginPath(); ctx.arc(x, yl, 3.5, 0, Math.PI * 2); ctx.fillStyle = f; ctx.fill()
        }
    }
}

/** '#26a69a' / 'rgb(…)' / 'rgba(…)' → dieselbe Farbe mit Deckkraft a. */
function mitAlpha(farbe, a) {
    const f = String(farbe || '').trim()
    const h = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(f)
    if (h) {
        const s = h[1].length === 3 ? h[1].split('').map((c) => c + c).join('') : h[1]
        return `rgba(${parseInt(s.slice(0, 2), 16)},${parseInt(s.slice(2, 4), 16)},${parseInt(s.slice(4, 6), 16)},${a})`
    }
    const m = /^rgba?\(([^)]+)\)$/i.exec(f)
    if (m) { const [r, g, b] = m[1].split(',').map((x) => x.trim()); return `rgba(${r},${g},${b},${a})` }
    return farbe
}

/** 93673 → „93.67K" — grosse Bestände (OI) lesbar statt sechsstellig. */
function kompakt(v) {
    const a = Math.abs(v)
    if (a >= 1e9) return (v / 1e9).toFixed(2) + 'B'
    if (a >= 1e6) return (v / 1e6).toFixed(2) + 'M'
    if (a >= 1e4) return (v / 1e3).toFixed(2) + 'K'
    return a >= 100 ? v.toFixed(0) : v.toFixed(2)
}

/**
 * Titel oben links in einem Indikator-Fenster. Als Primitive mit zOrder
 * „top" und eigenem Hintergrund: ein Wasserzeichen der Bibliothek liegt
 * HINTER den Serien und verschwände unter der OI-Fläche oder der Momentum-Welle.
 */
class FensterTitel {
    constructor(serie, text) {
        this.serie = serie
        this.text = text
        this.requestUpdate = () => {}
        this._ansichten = [{
            zOrder: () => 'top',
            renderer: () => ({ draw: (ziel) => ziel.useMediaCoordinateSpace(({ context }) => this.zeichne(context)) }),
        }]
        serie.attachPrimitive(this)
    }
    attached({ requestUpdate }) { this.requestUpdate = requestUpdate }
    detached() { this.requestUpdate = () => {} }
    paneViews() { return this._ansichten }
    updateAllViews() {}
    zeichne(ctx) {
        if (!this.text) return
        ctx.save()
        ctx.font = '600 11px -apple-system, "Segoe UI", Roboto, sans-serif'
        const b = ctx.measureText(this.text).width
        this.breite = b + 12
        ctx.fillStyle = 'rgba(10,14,22,0.78)'
        ctx.beginPath()
        if (ctx.roundRect) ctx.roundRect(4, 4, b + 12, 18, 4); else ctx.rect(4, 4, b + 12, 18)
        ctx.fill()
        ctx.fillStyle = 'rgba(209,212,220,0.92)'
        ctx.textBaseline = 'middle'
        ctx.fillText(this.text, 10, 13.5)
        ctx.restore()
    }
    abbauen() { try { this.serie.detachPrimitive(this) } catch { /* Chart schon weg */ } }
}

/**
 * Waagrechte Hintergrund-Zonen eines Fensters (`def.zonen`: [{ von, bis, farbe }]) —
 * z. B. beim ADX „kein Trend" unter 20 grau, „Trend" ab 25 getönt.
 */
class ZonenZeichnung {
    constructor(serie, zonen) {
        this.serie = serie
        this.zonen = zonen
        this.requestUpdate = () => {}
        this._ansichten = [{
            zOrder: () => 'bottom',
            renderer: () => ({ draw: (ziel) => ziel.useMediaCoordinateSpace(({ context, mediaSize }) => this.zeichne(context, mediaSize)) }),
        }]
        serie.attachPrimitive(this)
    }
    attached({ requestUpdate }) { this.requestUpdate = requestUpdate }
    detached() { this.requestUpdate = () => {} }
    paneViews() { return this._ansichten }
    updateAllViews() {}
    zeichne(ctx, g) {
        for (const z of this.zonen) {
            const y1 = this.serie.priceToCoordinate(z.bis), y2 = this.serie.priceToCoordinate(z.von)
            if (y1 == null || y2 == null) continue
            const oben = Math.max(0, Math.min(y1, y2)), unten = Math.min(g.height, Math.max(y1, y2))
            if (unten <= oben) continue
            ctx.fillStyle = z.farbe
            ctx.fillRect(0, oben, g.width, unten - oben)
        }
    }
    abbauen() { try { this.serie.detachPrimitive(this) } catch { /* Chart schon weg */ } }
}

/**
 * Divergenz-Linien im Oszillator-Fenster (`_div`, `divergenzen` in
 * fensterFarben.js): rot = bärisch, grün = bullisch, mit kleinem Schild.
 */
/*
 * Dezente Spalten über die ganze Höhe eines Fensters an einzelnen Kerzen —
 * beim CVD die Kerze, an der nach einem Reset ein neuer Abschnitt beginnt.
 */
class SpaltenZeichnung {
    constructor(chart, serie) {
        this.chart = chart
        this.serie = serie
        this.indizes = []
        this.requestUpdate = () => {}
        this._ansichten = [{
            zOrder: () => 'bottom',
            renderer: () => ({ draw: (ziel) => ziel.useMediaCoordinateSpace(({ context, mediaSize }) => this.zeichne(context, mediaSize)) }),
        }]
        serie.attachPrimitive(this)
    }
    attached({ requestUpdate }) { this.requestUpdate = requestUpdate }
    detached() { this.requestUpdate = () => {} }
    paneViews() { return this._ansichten }
    updateAllViews() {}
    abbauen() { try { this.serie.detachPrimitive(this) } catch { /* weg */ } }
    setze(indizes) { this.indizes = indizes || []; this.requestUpdate() }
    zeichne(ctx, { height }) {
        if (!this.indizes.length) return
        const ts = this.chart.timeScale()
        const x0 = ts.logicalToCoordinate(0), x1 = ts.logicalToCoordinate(1)
        const breite = x0 != null && x1 != null && x1 > x0 ? x1 - x0 : 6
        ctx.fillStyle = 'rgba(120,123,134,0.16)'
        for (const i of this.indizes) {
            const x = logischZuX(ts, i)
            if (x != null) ctx.fillRect(x - breite / 2, 0, breite, height)
        }
    }
}

// Farbe und Schild je Art: regulär grün/rot, versteckt (Fortsetzung) blau/orange und
// gestrichelt, übertrieben (Doppelhoch/-tief) violett/gelb gepunktet.
export const DIV_STIL = {
    regulaer: { bullisch: '#26a69a', baerisch: '#ef5350', text: 'Div', strich: [] },
    versteckt: { bullisch: '#42a5f5', baerisch: '#ff9800', text: 'vDiv', strich: [5, 3] },
    uebertrieben: { bullisch: '#ab47bc', baerisch: '#f5c542', text: 'üDiv', strich: [2, 3] },
}
class DivergenzZeichnung {
    constructor(chart, serie) {
        this.chart = chart
        this.serie = serie
        this.linien = []
        this.schilder = []
        this.requestUpdate = () => {}
        this._ansichten = [{
            zOrder: () => 'top',
            renderer: () => ({ draw: (ziel) => ziel.useMediaCoordinateSpace(({ context }) => this.zeichne(context)) }),
        }]
        serie.attachPrimitive(this)
    }
    attached({ requestUpdate }) { this.requestUpdate = requestUpdate }
    detached() { this.requestUpdate = () => {} }
    paneViews() { return this._ansichten }
    updateAllViews() {}
    setze(linien) { this.linien = linien || []; this.requestUpdate() }
    zeichne(ctx) {
        this.schilder = []
        if (!this.linien.length) return
        const ts = this.chart.timeScale()
        ctx.save()
        ctx.lineWidth = 1.5
        ctx.font = '600 9px -apple-system, "Segoe UI", Roboto, sans-serif'
        ctx.textBaseline = 'middle'
        for (const d of this.linien) {
            const x1 = logischZuX(ts, d.i1), x2 = logischZuX(ts, d.i2)
            const y1 = this.serie.priceToCoordinate(d.v1), y2 = this.serie.priceToCoordinate(d.v2)
            if ([x1, x2, y1, y2].some((v) => v == null)) continue
            const stil = DIV_STIL[d.typ] || DIV_STIL.regulaer
            const farbe = stil[d.art] || stil.bullisch
            ctx.strokeStyle = farbe
            ctx.setLineDash(stil.strich)
            ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke()
            ctx.setLineDash([])
            const text = `${stil.text} ${d.art === 'baerisch' ? '▼' : '▲'}`
            const b = ctx.measureText(text).width + 6
            const y = d.art === 'baerisch' ? y2 - 9 : y2 + 9
            ctx.fillStyle = farbe
            ctx.fillRect(x2 - b / 2, y - 6, b, 12)
            this.schilder.push({ x: x2 - b / 2, y: y - 6, w: b, h: 12 })
            ctx.fillStyle = '#fff'
            ctx.fillText(text, x2 - b / 2 + 3, y)
        }
        ctx.restore()
    }
    abbauen() { try { this.serie.detachPrimitive(this) } catch { /* Chart schon weg */ } }
}

/**
 * Tabelle oben links im Fenster, unter dem Titel: Kennzahlen in Klartext
 * (`fensterTabelle.js`). Fast deckend — die Linien sollen die Schrift nicht
 * kreuzen; zu niedrige Fenster zeigen nur so viele Zeilen, wie hineinpassen.
 * Ausschalten je Indikator über „Tabelle im Fenster“.
 */
const TON = { gut: '#26a69a', schlecht: '#ef5350', warn: '#ffb74d' }
class TabellenZeichnung {
    constructor(serie) {
        this.serie = serie
        this.zeilen = []
        this.offen = true
        this.requestUpdate = () => {}
        this._ansichten = [{
            zOrder: () => 'top',
            renderer: () => ({ draw: (ziel) => ziel.useMediaCoordinateSpace(({ context, mediaSize }) => this.zeichne(context, mediaSize)) }),
        }]
        serie.attachPrimitive(this)
    }
    attached({ requestUpdate }) { this.requestUpdate = requestUpdate }
    detached() { this.requestUpdate = () => {} }
    paneViews() { return this._ansichten }
    updateAllViews() {}
    setze(zeilen) { this.zeilen = zeilen || []; this.requestUpdate() }
    zeigen(an) { if (this.offen !== !!an) { this.offen = !!an; this.requestUpdate() } }
    zeichne(ctx, g) {
        if (!this.offen || !this.zeilen.length) return
        const H = 15, oben = 26
        const passen = Math.max(0, Math.floor((g.height - oben - 6) / H))
        const zeilen = this.zeilen.slice(0, passen)
        if (!zeilen.length) return
        ctx.save()
        ctx.font = '11px -apple-system, "Segoe UI", Roboto, sans-serif'
        const bt = Math.max(...zeilen.map((z) => ctx.measureText(z.titel).width))
        const bw = Math.max(...zeilen.map((z) => ctx.measureText(z.wert).width))
        const breite = Math.min(g.width - 80, bt + bw + 26)
        ctx.fillStyle = 'rgba(10,14,22,0.88)'
        ctx.beginPath()
        const h = zeilen.length * H + 6
        if (ctx.roundRect) ctx.roundRect(4, oben, breite, h, 4); else ctx.rect(4, oben, breite, h)
        ctx.fill()
        ctx.textBaseline = 'middle'
        zeilen.forEach((z, i) => {
            const y = oben + 3 + i * H + H / 2
            ctx.fillStyle = 'rgba(160,165,175,0.9)'
            ctx.fillText(z.titel, 10, y)
            ctx.fillStyle = TON[z.ton] || 'rgba(225,228,235,0.95)'
            ctx.fillText(z.wert, 16 + bt, y)
        })
        ctx.restore()
    }
    abbauen() { try { this.serie.detachPrimitive(this) } catch { /* Chart schon weg */ } }
}

export class IndikatorZeichner {
    /**
     * @param {object} chart  Lightweight-Charts-Instanz
     * @param {function} zuLwc  ms → Sekunden
     */
    /**
     * @param {object} [o]  { kerzenSerie, faerbeKerzen(farben|null, nurLetzte) } —
     *                      für Indikatoren, die im Kerzen-Pane selbst zeichnen
     *                      oder die Kerzen einfärben (VWAP Vector).
     */
    constructor(chart, zuLwc, titelFuer = null, o = {}) {
        this.chart = chart
        this.zuLwc = zuLwc
        this.kerzenSerie = o.kerzenSerie || null
        this.faerbeKerzen = o.faerbeKerzen || (() => {})
        // Footprint: Kerzenfarben und Rückmeldung, wenn er die Kerzen selbst zeichnet
        // () => true: Indikatoren im Kursfenster zählen beim automatischen Einpassen nicht mit
        this.nurKursEinpassen = o.nurKursEinpassen || (() => false)
        this.kerzenStil = o.kerzenStil || null
        this.footprintZellen = o.footprintZellen || null
        // (typ, kennzahlen) → Tabellenzeilen; ohne (Prüfskripte) keine Tabellen
        this.tabellenText = o.tabellenText || null
        this.hatteFarben = false
        this.titelFuer = titelFuer   // instanz → Text für den Fenstertitel (i18n kommt von aussen)
        this.signatur = ''
        this.eintraege = []          // [{ instanz, def, serien: {key: series}, werte: {key: Array} }]
        this.zeiten = []             // t (ms) der Kerzen, für die Legende
        this.extern = {}             // nachgeladene Datenquellen (oi, funding, momentum)
        this.kerzen = []
    }

    /** Alle fremden Datenquellen verwerfen (Symbol- oder Zeiteinheitwechsel). */
    leereExtern() {
        const betroffen = this.eintraege.some((e) => e.def.extern && this.extern[e.def.extern] != null)
        this.extern = {}
        if (betroffen) this.daten(this.kerzen)
    }

    /** Eine fremde Datenquelle setzen und die betroffenen Reihen neu rechnen. */
    setzeExtern(name, daten) {
        this.extern = { ...this.extern, [name]: daten }
        if (this.eintraege.some((e) => e.def.extern === name)) this.daten(this.kerzen)
    }

    /**
     * Instanzen und Kerzen setzen. Baut die Serien nur neu auf, wenn sich die
     * Konfiguration geändert hat; sonst werden nur die Daten ersetzt.
     */
    setze(instanzen, kerzen) {
        const sichtbar = (instanzen || []).filter((i) => i.sichtbar !== false && INDIKATOREN[i.typ])
        const sig = JSON.stringify(sichtbar.map((i) => [i.id, i.typ, saubereParams(i.typ, i.params), i.farben]))
        if (sig !== this.signatur) {
            this.abbauen()
            this.aufbauen(sichtbar)
            this.signatur = sig
        }
        this.daten(kerzen)
    }

    aufbauen(instanzen) {
        let naechstesPane = 1
        for (const instanz of instanzen) {
            const def = INDIKATOREN[instanz.typ]
            const pane = def.ort === 'eigen' ? naechstesPane++ : 0
            const serien = {}
            const ausgaben = ausgabenVon(instanz.typ, instanz.params)
            for (const a of ausgaben) {
                // „wert": nur für die Legende gerechnet, gezeichnet wird es von
                // einer eigenen Zeichnung (Momentum-Geldfluss).
                if (a.art === 'wert') continue
                const farbe = instanz.farben?.[a.key] || a.farbe
                const gemeinsam = {
                    priceLineVisible: false,
                    lastValueVisible: def.ort === 'eigen',
                    crosshairMarkerVisible: false,
                    // Feste Skala für Oszillatoren mit Grenzen (RSI 0–100):
                    // ohne sie zoomt das Pane auf 48–52 und jede Delle sieht
                    // wie ein Ausschlag aus.
                    ...(def.bereich ? { autoscaleInfoProvider: () => ({ priceRange: { minValue: def.bereich[0], maxValue: def.bereich[1] } }) } : {}),
                    // Im Kursfenster: eine Linie weit weg vom Kurs (EMA der höheren Zeiteinheit, Fächer)
                    // drückte die Kerzen auf einen Streifen (HBARUSDT 15m, 02.11.2026) — eingepasst
                    // wird nach den Kerzen, ausser das Panel will es anders (`panel.einpassenAlles`)
                    ...(pane === 0 && !def.bereich ? { autoscaleInfoProvider: (basis) => (this.nurKursEinpassen() ? null : basis()) } : {}),
                }
                const format = def.kompakt
                    ? { priceFormat: { type: 'custom', formatter: kompakt, minMove: 0.01 } }
                    : null
                if (a.art === 'histogramm') {
                    serien[a.key] = this.chart.addSeries(HistogramSeries, {
                        ...gemeinsam, color: farbe,
                        ...(format || { priceFormat: { type: 'price', precision: 4, minMove: 0.0001 } }),
                        // `unten`: eigene Skala im unteren Drittel des Panes, unter der Fläche.
                        ...(a.unten ? { priceScaleId: `unten-${instanz.id}`, lastValueVisible: false } : {}),
                    }, pane)
                    if (a.unten) serien[a.key].priceScale().applyOptions({ scaleMargins: { top: 0.72, bottom: 0 } })
                } else if (a.art === 'kerzen') {
                    // Kerzen eines Werts (CVD): Eröffnung/Hoch/Tief aus `<key>_o/_h/_l`, Schluss = `<key>`
                    serien[a.key] = this.chart.addSeries(CandlestickSeries, {
                        ...gemeinsam, ...(format || {}), upColor: farbe, downColor: farbe, borderVisible: false, wickVisible: true,
                    }, pane)
                } else if (a.art === 'flaeche') {
                    serien[a.key] = this.chart.addSeries(AreaSeries, {
                        ...gemeinsam, ...(format || {}),
                        lineColor: farbe, lineWidth: a.breite || 2,
                        topColor: mitAlpha(farbe, 0.38), bottomColor: mitAlpha(farbe, 0.02),
                    }, pane)
                    serien[a.key].priceScale().applyOptions({ scaleMargins: { top: 0.1, bottom: 0.3 } })
                } else {
                    // `versteckt` (Momentum Radar, Ebene ausgeblendet): Serie bleibt für Skala und Zeichnung, ohne Linie und Achsenmarke
                    serien[a.key] = this.chart.addSeries(LineSeries, { ...gemeinsam, ...(format || {}), color: farbe, lineWidth: a.breite || 1, ...(a.strich === 'gestrichelt' ? { lineStyle: LineStyle.Dashed } : {}), ...(a.versteckt ? { lineVisible: false, lastValueVisible: false } : {}) }, pane)
                }
            }
            const erste = serien[ausgaben.find((a) => a.art === 'kerzen' || a.art === 'linie' || a.art === 'flaeche')?.key] || Object.values(serien)[0]
            for (const marke of def.linien || []) {
                // Mit Band: Grenzen gestrichelt, Mitte gepunktet — wie TradingView.
                const mitte = def.band && marke !== def.band.oben && marke !== def.band.unten
                erste?.createPriceLine({
                    price: marke, lineWidth: 1, axisLabelVisible: false,
                    color: def.band ? 'rgba(120,123,134,0.75)' : 'rgba(255,255,255,0.18)',
                    lineStyle: mitte ? LineStyle.Dotted : LineStyle.Dashed,
                })
            }
            // Fester Bereich (0–100): wenig Rand, sonst beschriftet die Achse bis 125.
            if (def.bereich && erste) erste.priceScale().applyOptions({ scaleMargins: { top: 0.06, bottom: 0.06 } })
            const band = def.band && serien[def.band.linie] ? new BandZeichnung({ chart: this.chart, serie: serien[def.band.linie], band: def.band }) : null
            const trend = def.trendFlaeche && erste ? new TrendFlaeche({ chart: this.chart, serie: erste }) : null
            const zeichnung = def.zeichner === 'momentum' && serien.w1
                ? new MomentumZeichnung({ chart: this.chart, serie: serien.w1 })
                : def.zeichner === 'vwapVector' && this.kerzenSerie
                    ? new VwapVectorZeichnung({ chart: this.chart, serie: this.kerzenSerie })
                    : def.zeichner === 'signale' && this.kerzenSerie
                        ? new SignalZeichnung({ chart: this.chart, serie: this.kerzenSerie })
                        : def.zeichner === 'cv' && this.kerzenSerie
                            ? new CvZeichnung({ chart: this.chart, serie: this.kerzenSerie })
                            : def.zeichner === 'vrvp' && this.kerzenSerie
                                ? new VrvpZeichnung({ chart: this.chart, serie: this.kerzenSerie })
                                : def.zeichner === 'sessionVp' && this.kerzenSerie
                                    ? new SessionVpZeichnung({ chart: this.chart, serie: this.kerzenSerie })
                                    : def.zeichner === 'footprint' && this.kerzenSerie
                                        ? new FootprintZeichnung({ chart: this.chart, serie: this.kerzenSerie, stil: this.kerzenStil, zellen: this.footprintZellen })
                                        : null
            const titel = def.ort === 'eigen' && erste && this.titelFuer ? new FensterTitel(erste, this.titelFuer(instanz)) : null
            const tabelle = def.tabelle && erste && this.tabellenText ? new TabellenZeichnung(erste) : null
            const zonen = def.zonen && erste ? new ZonenZeichnung(erste, def.zonen) : null
            const divergenz = def.params?.some((p) => p.key === 'divergenzen') && erste ? new DivergenzZeichnung(this.chart, erste) : null
            const spalten = def.params?.some((p) => p.key === 'resetMarke') && erste ? new SpaltenZeichnung(this.chart, erste) : null
            this.eintraege.push({ instanz, def, ausgaben, serien, werte: {}, zeichnung, titel, band, trend, tabelle, zonen, divergenz, spalten, pane })
        }
        // Das Kerzen-Pane soll den Löwenanteil behalten.
        const panes = this.chart.panes()
        if (panes.length > 1) {
            panes[0].setStretchFactor(Math.max(2, panes.length))
            for (let i = 1; i < panes.length; i++) panes[i].setStretchFactor(1)
        }
    }

    /**
     * Wo die Fenstertitel stehen — für Bedienelemente daneben (das „i" im Panel).
     * @returns {{ id, typ, text, oben, breite }[]}  oben/breite in px relativ zum Chart
     */
    fensterTitel() {
        const panes = this.chart.panes()
        const aus = []
        for (const e of this.eintraege) {
            if (!e.titel?.text) continue
            const s = Object.values(e.serien)[0]
            let idx = -1
            try { idx = s.getPane().paneIndex() } catch { continue }
            let oben = 0
            for (let i = 0; i < idx; i++) oben += panes[i].getHeight() + 1
            aus.push({ id: e.instanz.id, typ: e.instanz.typ, text: e.titel.text, oben, breite: e.titel.breite || 0, tabelle: !!e.tabelle })
        }
        return aus
    }

    /**
     * Indikator-Fenster, in denen man zeichnen kann: je Typ das erste mit eigenem Pane,
     * mit seiner ersten Serie (an ihr rechnet die Zeichenebene Wert ↔ Höhe um).
     * @returns {{ key: string, serie: object }[]}
     */
    fensterSerien() {
        const aus = new Map()
        for (const e of this.eintraege) {
            if (e.def.ort !== 'eigen' || aus.has(e.instanz.typ)) continue
            const s = Object.values(e.serien)[0]
            if (s) aus.set(e.instanz.typ, s)
        }
        return [...aus].map(([key, serie]) => ({ key, serie }))
    }

    /** Zeiger im Kerzen-Pane an den Footprint (Tooltip einer Zeile); null = weg. */
    footprintZeiger(punkt) {
        for (const e of this.eintraege) if (e.def.zeichner === 'footprint') e.zeichnung?.setzeZeiger?.(punkt)
    }

    /** Tabelle im Fenster einer Instanz ein-/ausblenden (Handy: zu, bis man sie aufklappt). */
    tabelleZeigen(id, an) {
        for (const e of this.eintraege) if (e.instanz.id === id) e.tabelle?.zeigen(an)
    }

    abbauen() {
        for (const e of this.eintraege) {
            e.zeichnung?.abbauen()
            e.titel?.abbauen()
            e.tabelle?.abbauen()
            e.zonen?.abbauen()
            e.divergenz?.abbauen()
            e.spalten?.abbauen()
            e.band?.abbauen()
            e.trend?.abbauen()
            for (const s of Object.values(e.serien)) {
                try { this.chart.removeSeries(s) } catch { /* Chart schon weg */ }
            }
        }
        this.eintraege = []
        this.signatur = ''
    }

    punkt(e, key, i, kerzen) {
        const wert = e.werte[key]?.[i]
        const time = this.zuLwc(kerzen[i].t)
        if (wert == null || !Number.isFinite(wert)) return { time }
        const a = e.ausgaben.find((x) => x.key === key)
        if (a?.art === 'kerzen') {
            const w = e.werte
            const f = w['_farbe_' + key]?.[i] || a.farbe
            return { time, open: w[key + '_o'][i], high: w[key + '_h'][i], low: w[key + '_l'][i], close: wert, color: f, wickColor: f }
        }
        // Farbe je Punkt aus dem Register (`_farbe_<key>`, fensterFarben.js) — vor den festen Regeln
        const f = e.werte['_farbe_' + key]?.[i]
        if (f) return a?.art === 'flaeche' ? { time, value: wert, lineColor: f } : { time, value: wert, color: f }
        if (a?.vierFarben) return { time, value: wert, color: vierFarben(wert, e.werte[key]?.[i - 1]) }
        if (a?.art === 'histogramm' && a.vorzeichen) return { time, value: wert, color: wert >= 0 ? '#26a69a' : '#ef5350' }
        if (a?.art === 'histogramm' && key === 'hist') return { time, value: wert, color: wert >= 0 ? GRUEN : ROT }
        return { time, value: wert }
    }

    daten(kerzen) {
        this.kerzen = kerzen
        this.zeiten = kerzen.map((k) => k.t)
        for (const e of this.eintraege) {
            e.werte = rechneIndikator(e.instanz.typ, kerzen, e.instanz.params, this.extern)
            for (const [key, serie] of Object.entries(e.serien)) {
                serie.setData(kerzen.map((_, i) => this.punkt(e, key, i, kerzen)))
            }
            this.zeichnungSetzen(e)
        }
        this.farbenMelden(false)
    }

    zeichnungSetzen(e) {
        if (e.tabelle) e.tabelle.setze(this.tabellenText(e.instanz.typ, e.werte._tab))
        if (e.divergenz) e.divergenz.setze(e.werte._div)
        if (e.spalten) e.spalten.setze(e.werte._spalten)
        if (e.band) e.band.setze(e.werte[e.def.band.linie])
        if (e.trend) {
            const p = saubereParams(e.instanz.typ, e.instanz.params)
            const farbe = (key) => e.instanz.farben?.[key] || e.ausgaben.find((a) => a.key === key)?.farbe
            e.trend.setze(e.werte._tw, { flaeche: p.flaeche !== false, signale: p.signale !== false, auf: farbe('auf'), ab: farbe('ab') })
        }
        if (e.def.zeichner === 'vwapVector') e.zeichnung?.setze(e.werte._vv, this.kerzen, saubereParams(e.instanz.typ, e.instanz.params))
        else if (e.def.zeichner === 'vrvp' || e.def.zeichner === 'sessionVp') e.zeichnung?.setze(this.kerzen, saubereParams(e.instanz.typ, e.instanz.params))
        else if (e.def.zeichner === 'footprint') e.zeichnung?.setze(this.extern.footprint, this.kerzen, saubereParams(e.instanz.typ, e.instanz.params))
        else if (e.def.zeichner === 'cv') e.zeichnung?.setze(e.werte._cv, this.zeiten, this.kerzenAbstand(), saubereParams(e.instanz.typ, e.instanz.params))
        else if (e.def.zeichner === 'signale') e.zeichnung?.setze(this.extern[e.def.extern], this.zeiten, this.kerzenAbstand(), saubereParams(e.instanz.typ, e.instanz.params))
        else e.zeichnung?.setze(this.extern[e.def.extern], this.zeiten, this.kerzenAbstand(), saubereParams(e.instanz.typ, e.instanz.params))
    }

    /**
     * Welche LSOB-Box (Indikator „LSOB", nur gültige, nur gezeigte Seiten)
     * liegt unter Zeit `t` (ms; null = rechts der Daten) und Preis? Bei mehreren
     * die schmalste. → { box: {seite, t, tief, hoch}, params } oder null.
     */
    lsobBoxBei(t, preis) {
        let best = null
        for (const e of this.eintraege) {
            if (e.instanz.typ !== 'lsobCv' || e.instanz.sichtbar === false) continue
            const p = e.instanz.params || {}
            for (const b of e.werte?._cv?.boxen || []) {
                if (!b.gueltig || (b.seite === 'short' ? p.cvShort === false : p.cvLong === false)) continue
                if (t != null && t < b.t) continue
                if (!(preis >= b.tief && preis <= b.hoch)) continue
                if (!best || b.hoch - b.tief < best.box.hoch - best.box.tief) best = { box: { seite: b.seite, t: b.t, tief: b.tief, hoch: b.hoch }, params: { ...p } }
            }
        }
        return best
    }

    /**
     * Welche waagrechte Linie des VWAP Vector (Candle POC, POC D/W/M, D-Open,
     * Fibonacci) liegt bei (x, y) im Kursfenster? Toleranz `rand` px senkrecht;
     * waagrecht zählt die Linie samt Schild rechts. → { preis, name } oder null,
     * bei mehreren die nächste. Für den Rechtsklick „Alarm an …".
     */
    niveauBei(x, y, rand = 6) {
        let best = null
        for (const e of this.eintraege) {
            if (e.def.zeichner !== 'vwapVector' || e.instanz.sichtbar === false || (e.pane ?? 0) !== 0) continue
            for (const n of e.zeichnung?.niveaus || []) {
                const d = Math.abs(n.y - y)
                if (d > rand || x < n.x1 - rand || x > n.x2 + 80) continue
                if (!best || d < best.d) best = { d, preis: n.preis, name: n.name }
            }
        }
        return best ? { preis: best.preis, name: best.name } : null
    }

    /** Vektorkerzen: Farben an das Panel geben; ohne VWAP Vector einmal null (zurück zur Vorgabe). */
    farbenMelden(nurLetzte) {
        const e = this.eintraege.find((x) => x.def.zeichner === 'vwapVector' && x.werte._vv?.stufen)
        const farben = e ? vektorFarben(e.werte._vv.stufen, saubereParams(e.instanz.typ, e.instanz.params)) : null
        if (!farben && !this.hatteFarben) return
        this.hatteFarben = !!farben
        this.faerbeKerzen(farben, nurLetzte)
    }

    kerzenAbstand() {
        const z = this.zeiten
        return z.length > 1 ? z[z.length - 1] - z[z.length - 2] : 3_600_000
    }

    /** Laufende Kerze: neu rechnen, nur die letzten beiden Punkte schreiben. */
    nachfuehren(kerzen) {
        if (!this.eintraege.length || !kerzen.length) return
        const neueKerze = kerzen.length !== this.zeiten.length
        this.kerzen = kerzen
        this.zeiten = kerzen.map((k) => k.t)
        for (const e of this.eintraege) {
            e.werte = rechneIndikator(e.instanz.typ, kerzen, e.instanz.params, this.extern)
            const n = kerzen.length
            for (const [key, serie] of Object.entries(e.serien)) {
                // Beim Wechsel auf eine neue Kerze ist die vorige gerade
                // abgeschlossen — ihr Endwert muss auch noch hinein.
                if (neueKerze && n > 1) serie.update(this.punkt(e, key, n - 2, kerzen))
                serie.update(this.punkt(e, key, n - 1, kerzen))
            }
            if (neueKerze || ['vwapVector', 'vrvp', 'sessionVp'].includes(e.def.zeichner) || e.band || e.trend || e.tabelle) this.zeichnungSetzen(e)
        }
        this.farbenMelden(!neueKerze)
    }

    /**
     * Welcher Indikator hat an (x, y) im Fenster `pane` ein Schild (VWAP-Vector-Marken,
     * LSOB/GUSS, Signale, Divergenzen)? Seine Instanz-id oder null — ein Klick darauf
     * öffnet die Einstellungen.
     */
    instanzBeiSchild(pane, x, y, rand = 3) {
        for (const e of this.eintraege) {
            if ((e.pane ?? 0) !== pane) continue
            const boxen = [...(e.zeichnung?.schilder || []), ...(e.divergenz?.schilder || [])]
            if (boxen.some((b) => x >= b.x - rand && x <= b.x + b.w + rand && y >= b.y - rand && y <= b.y + b.h + rand)) return e.instanz.id
        }
        return null
    }

    /** Werte unter dem Fadenkreuz (oder der letzten Kerze) für die Legende. */
    werteBei(t) {
        let i = this.zeiten.length - 1
        if (t != null) {
            let lo = 0, hi = this.zeiten.length - 1
            i = -1
            while (lo <= hi) {
                const m = (lo + hi) >> 1
                if (this.zeiten[m] <= t) { i = m; lo = m + 1 } else hi = m - 1
            }
        }
        const aus = {}
        for (const e of this.eintraege) {
            aus[e.instanz.id] = e.ausgaben
                .filter((a) => e.werte[a.key] && !a.versteckt)
                .map((a) => {
                    const reihe = e.werte[a.key]
                    let j = i
                    // Ohne Fadenkreuz: der letzte VORHANDENE Wert. Reihen, die nur
                    // auf geschlossenen Kerzen rechnen (Momentum), haben an der
                    // laufenden Kerze keinen — die Legende zeigte dann „—".
                    if (t == null) while (j > 0 && reihe[j] == null) j--
                    // Ein Punkt, an dem weder der Abschnitt davor noch der danach sichtbar ist
                    // (Trendwächter: die Linie der Gegenrichtung), hat für den Leser keinen Wert.
                    const f = e.werte['_farbe_' + a.key]
                    const weg = f && j >= 0 && f[j] === UNSICHTBAR && (j === 0 || f[j - 1] === UNSICHTBAR)
                    return { key: a.key, farbe: e.instanz.farben?.[a.key] || a.farbe, wert: j >= 0 && !weg ? reihe[j] : null }
                })
        }
        return aus
    }
}
