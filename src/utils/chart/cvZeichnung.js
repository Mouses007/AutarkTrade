/**
 * Zeichnung der Indikatoren „LSOB" und „GUSS-Rücklauf" (shared/lsobCv.js,
 * shared/gussCv.js) im Kerzen-Pane — so nah am gewohnten TradingView-Bild, dass man beide
 * nebeneinander lesen kann:
 *
 *   LSOB   gültige Boxen von der Pivot-Kerze bis zum rechten Rand, Label
 *          „LSOB" über (Short) bzw. unter (Long) der Box, Signal-Pins am
 *          Retest, optionale Vorwarnlinie.
 *   GUSS   „EMA Bounce ▲ Start" / „EMA Bounce ▼ Start" an der Start-Kerze (Initial blass,
 *          nach dem Einstieg kräftig = bestätigt), „EMA Bounce ▲ Entry" (mit Ziel-EMA) am
 *          Einstieg an der EMA. Die EMAs selbst sind Serien des Indikators.
 */
import { ereignisZuLogisch, logischZuX } from './zeichnungen/geometrie.js'
import { zeichneSchild } from './schild.js'
import i18n from '../../i18n/index.js'

/** Schildtexte der eigenen Indikatoren (Zonenradar, Profilverschiebung) in der Sprache der App. */
const tt = (k) => i18n.global.t('chart.schild.' + k)

function rgba(hex, a) {
    const m = /^#([0-9a-f]{6})$/i.exec(hex || '')
    if (!m) return hex
    const n = parseInt(m[1], 16)
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`
}

export class CvZeichnung {
    constructor({ chart, serie }) {
        this.chart = chart
        this.serie = serie
        this.daten = null
        this.p = {}
        this.zeiten = []
        this.iv = 3_600_000
        this.requestUpdate = () => {}
        this._ansicht = {
            zOrder: () => 'top',
            renderer: () => ({ draw: (ziel) => ziel.useMediaCoordinateSpace(({ context, mediaSize }) => this.zeichne(context, mediaSize)) }),
        }
        serie.attachPrimitive(this)
    }

    attached({ requestUpdate }) { this.requestUpdate = requestUpdate }
    detached() { this.requestUpdate = () => {} }
    paneViews() { return [this._ansicht] }
    updateAllViews() {}
    abbauen() { try { this.serie.detachPrimitive(this) } catch { /* weg */ } }

    setze(daten, zeiten, iv, p = {}) {
        this.daten = daten || null
        this.zeiten = zeiten || []
        this.iv = iv || this.iv
        this.p = p || {}
        this.requestUpdate()
    }

    X(t) {
        if (t == null || !this.zeiten.length) return null
        const L = ereignisZuLogisch(t, this.zeiten, this.iv)
        return L == null ? null : logischZuX(this.chart.timeScale(), L)
    }
    Y(p) { return p == null || !Number.isFinite(p) ? null : this.serie.priceToCoordinate(p) }

    /** Abstand zweier Kerzen in Pixeln (gemessen, `barSpacing` der Optionen bleibt beim Startwert). */
    kerzenPx() {
        const ts = this.chart.timeScale()
        const a = ts.logicalToCoordinate(0), b = ts.logicalToCoordinate(1)
        return a == null || b == null ? 10 : Math.abs(b - a)
    }

    /**
     * Signal als Schild — bei engen Kerzen (Handy, weit herausgezoomt) nur ein kleines Dreieck:
     * ein Textschild je Signal deckte dort die Kerzen zu.
     */
    marke(ctx, { text, x, y, farbe, oben, art = 'voll', abstand = 8 }) {
        if (this.kerzenPx() >= 7) { this.schild(ctx, { text, x, y, farbe, art, seite: oben ? 'oben' : 'unten', abstand }); return }
        ctx.fillStyle = farbe
        const yy = oben ? y - 6 : y + 6
        ctx.beginPath()
        if (oben) { ctx.moveTo(x - 4, yy - 5); ctx.lineTo(x + 4, yy - 5); ctx.lineTo(x, yy) } else { ctx.moveTo(x - 4, yy + 5); ctx.lineTo(x + 4, yy + 5); ctx.lineTo(x, yy) }
        ctx.fill()
    }
    preis(p) { try { return this.serie.priceFormatter().format(p) } catch { return String(p) } }

    /** Schild zeichnen und seine Fläche merken (Klick darauf öffnet die Einstellungen). */
    schild(ctx, o) {
        const b = zeichneSchild(ctx, o)
        this.schilder.push(b)
        return b
    }

    zeichne(ctx, groesse) {
        this.schilder = []
        const d = this.daten
        if (!d) return
        ctx.save()
        if (d.art === 'lsob') this.lsob(ctx, groesse, d)
        else if (d.art === 'guss') this.guss(ctx, d)
        else if (d.art === 'zonen') this.zonen(ctx, groesse, d)
        else if (d.art === 'profil') this.profil(ctx, groesse, d)
        ctx.restore()
    }

    lsob(ctx, groesse, d) {
        const p = this.p
        const rechts = groesse.width
        for (const b of d.boxen || []) {
            if (!b.gueltig) continue
            const short = b.seite === 'short'
            if (short ? p.cvShort === false : p.cvLong === false) continue
            const farbe = short ? (p.cvFarbeShort || '#ef5350') : (p.cvFarbeLong || '#4caf50')
            const x1 = this.X(b.t), yo = this.Y(b.hoch), yu = this.Y(b.tief)
            if (x1 == null || yo == null || yu == null) continue
            ctx.fillStyle = rgba(farbe, 0.22)
            ctx.fillRect(x1, yo, rechts - x1, yu - yo)
            ctx.strokeStyle = rgba(farbe, 0.9)
            ctx.lineWidth = 1
            ctx.beginPath(); ctx.moveTo(x1, short ? yu : yo); ctx.lineTo(rechts, short ? yu : yo); ctx.stroke()
            ctx.strokeStyle = rgba(farbe, 0.45)
            ctx.strokeRect(x1, yo, rechts - x1, yu - yo)
            if (p.cvLabels !== false) this.schild(ctx, { text: short ? 'LSOB ▼' : 'LSOB ▲', x: x1 + 26, y: short ? yo : yu, farbe, art: 'kontur', seite: short ? 'oben' : 'unten', abstand: 5 })
        }
        if (p.cvVorwarn) {
            ctx.strokeStyle = p.cvVorwarnFarbe || '#2962ff'
            ctx.setLineDash([2, 3])
            for (const v of d.vorwarnungen || []) {
                if (!v.gueltig) continue
                const x1 = this.X(v.vonT), x2 = this.X(v.bisT), y = this.Y(v.preis)
                if (x1 == null || x2 == null || y == null) continue
                ctx.beginPath(); ctx.moveTo(x1, y); ctx.lineTo(x2, y); ctx.stroke()
            }
            ctx.setLineDash([])
        }
        if (p.cvSignale !== false) {
            for (const s of d.signale || []) {
                const short = s.seite === 'short'
                if (short ? p.cvShort === false : p.cvLong === false) continue
                const x = this.X(s.t), y = this.Y(s.preis)
                if (x == null || y == null) continue
                ctx.fillStyle = short ? (p.cvFarbeShort || '#ef5350') : (p.cvFarbeLong || '#4caf50')
                // Pin: Tropfen über (Short) bzw. unter (Long) der Kerze
                const yy = short ? y - 14 : y + 14
                ctx.beginPath(); ctx.arc(x, yy, 5, 0, Math.PI * 2); ctx.fill()
                ctx.beginPath()
                if (short) { ctx.moveTo(x - 4, yy + 2); ctx.lineTo(x + 4, yy + 2); ctx.lineTo(x, yy + 9) } else { ctx.moveTo(x - 4, yy - 2); ctx.lineTo(x + 4, yy - 2); ctx.lineTo(x, yy - 9) }
                ctx.fill()
            }
        }
    }

    /**
     * Zonenradar (shared/zonenradar.js): Lücken und Blöcke als Flächen bis zu ihrem Ende
     * oder zum rechten Rand, umgekehrte (Rollentausch) gestrichelt umrandet; gleiche
     * Hochs/Tiefs als gepunktete Linie; Liquiditätsgriffe als kleines Schild am Docht.
     */
    zonen(ctx, groesse, d) {
        const p = this.p
        const rechts = groesse.width
        const farbeVon = (seite) => (seite === 'short' ? (p.zrFarbeShort || '#ef5350') : (p.zrFarbeLong || '#26a69a'))
        for (const z of d.zonen || []) {
            const farbe = farbeVon(z.seite)
            const x1 = this.X(z.vonT), yo = this.Y(z.oben), yu = this.Y(z.unten)
            if (x1 == null || yo == null || yu == null) continue
            const x2 = z.bisT == null ? rechts : this.X(z.bisT)
            if (x2 == null || x2 <= x1) continue
            const block = z.art === 'block'
            ctx.fillStyle = rgba(farbe, z.beruehrt ? (block ? 0.12 : 0.08) : (block ? 0.24 : 0.16))
            ctx.fillRect(x1, yo, x2 - x1, yu - yo)
            ctx.strokeStyle = rgba(farbe, 0.6)
            ctx.lineWidth = 1
            if (z.umgekehrt) ctx.setLineDash([4, 3])
            ctx.strokeRect(x1, yo, x2 - x1, yu - yo)
            ctx.setLineDash([])
            if (p.zrBeschriftung !== false) {
                const pfeil = z.seite === 'short' ? '▼' : '▲'
                const name = tt(block ? (z.umgekehrt ? 'breaker' : 'block') : (z.umgekehrt ? 'lueckeUm' : 'luecke'))
                ctx.font = '10px sans-serif'
                ctx.fillStyle = rgba(farbe, 0.95)
                ctx.textBaseline = 'middle'
                ctx.fillText(`${name} ${pfeil}`, Math.min(x2, rechts) - 62, (yo + yu) / 2)
            }
        }
        ctx.setLineDash([2, 3])
        for (const l of d.linien || []) {
            const x1 = this.X(l.vonT), y = this.Y(l.preis)
            if (x1 == null || y == null) continue
            const x2 = l.bisT == null ? rechts : this.X(l.bisT)
            if (x2 == null) continue
            const farbe = p.zrFarbeGleich || '#f5c542'
            ctx.strokeStyle = farbe
            ctx.beginPath(); ctx.moveTo(x1, y); ctx.lineTo(x2, y); ctx.stroke()
            if (p.zrBeschriftung !== false) {
                ctx.fillStyle = farbe
                ctx.font = '10px sans-serif'
                ctx.textBaseline = l.seite === 'oben' ? 'bottom' : 'top'
                ctx.fillText(tt(l.seite === 'oben' ? 'gleichHoch' : 'gleichTief'), x1 + 4, l.seite === 'oben' ? y - 2 : y + 2)
            }
        }
        ctx.setLineDash([])
        for (const m of d.marken || []) {
            const x = this.X(m.t), y = this.Y(m.preis)
            if (x == null || y == null) continue
            const short = m.seite === 'short'
            this.marke(ctx, { text: tt('griff'), x, y, farbe: farbeVon(m.seite), art: 'kontur', oben: short, abstand: 4 })
        }
    }

    /**
     * Profilverschiebung (shared/profilverschiebung.js): Wertbereich (VAH–VAL) und POC je
     * Swing-Abschnitt, der laufende Abschnitt bis zum rechten Rand, Signale als Schild.
     */
    profil(ctx, groesse, d) {
        const p = this.p
        const rechts = groesse.width
        const farbe = p.pvFarbeVa || '#9598a1'
        const lauf = p.pvFarbeLauf || '#2962ff'
        const pocFarbe = p.pvFarbePoc || '#ff9800'
        const kasten = (vonT, bisT, vah, val, poc, laufend) => {
            const x1 = this.X(vonT), x2 = bisT == null ? rechts : this.X(bisT)
            const yo = this.Y(vah), yu = this.Y(val), yp = this.Y(poc)
            if (x1 == null || x2 == null || yo == null || yu == null || x2 <= x1) return
            ctx.fillStyle = rgba(laufend ? lauf : farbe, laufend ? 0.12 : 0.10)
            ctx.fillRect(x1, yo, x2 - x1, yu - yo)
            ctx.strokeStyle = rgba(laufend ? lauf : farbe, 0.5)
            ctx.lineWidth = 1
            ctx.setLineDash(laufend ? [4, 3] : [])
            ctx.strokeRect(x1, yo, x2 - x1, yu - yo)
            ctx.setLineDash([])
            if (yp != null) {
                ctx.strokeStyle = pocFarbe
                ctx.lineWidth = laufend ? 2 : 1
                ctx.beginPath(); ctx.moveTo(x1, yp); ctx.lineTo(x2, yp); ctx.stroke()
            }
        }
        const alle = d.abschnitte || []
        const anzahl = Math.max(0, Math.round(Number(p.pvAbschnitte) || 0))
        for (const a of anzahl ? alle.slice(-anzahl) : alle) kasten(a.vonT, a.bisT, a.vah, a.val, a.poc, false)
        if (d.laufend && p.pvLaufend !== false) kasten(d.laufend.vonT, null, d.laufend.vah, d.laufend.val, d.laufend.poc, true)
        if (p.pvSignale !== false) {
            for (const s of d.signale || []) {
                const x = this.X(s.t), y = this.Y(s.preis)
                if (x == null || y == null) continue
                const lang = s.seite === 'long'
                this.marke(ctx, { text: `${tt('versch')} ${lang ? '▲' : '▼'}`, x, y, farbe: lang ? (p.pvFarbeLong || '#26a69a') : (p.pvFarbeShort || '#ef5350'),
                    oben: !lang })
            }
        }
    }

    guss(ctx, d) {
        for (const e of d.ereignisse || []) {
            // Verfallene Starts werden nicht gezeichnet — nur die mit Einstieg und den offenen.
            if (e.status === 'verfallen') continue
            const lang = e.seite === 'long'
            const name = lang ? 'EMA Bounce ▲' : 'EMA Bounce ▼'
            const farbe = lang ? '#26a69a' : '#ef5350'
            // Start: Kontur (blass, solange kein Einstieg kam); Entry: volle Fläche mit Ziel-EMA und Preis.
            const xs = this.X(e.startT), ys = this.Y(e.startP)
            if (xs != null && ys != null) this.schild(ctx, { text: `${name} Start`, x: xs, y: ys, farbe, art: 'kontur', blass: e.status !== 'entry', seite: lang ? 'oben' : 'unten' })
            if (e.status !== 'entry') continue
            const xe = this.X(e.entryT), ye = this.Y(e.entryP)
            if (xe != null && ye != null) this.schild(ctx, { text: `${name} Entry`, zeile2: `${e.ziel} · ${this.preis(e.entryP)}`, x: xe, y: ye, farbe, art: 'voll', seite: lang ? 'unten' : 'oben' })
        }
    }
}
