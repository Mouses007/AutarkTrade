<script setup>
/**
 * Ein Chart-Panel: eine Lightweight-Charts-Instanz mit Kerzen und Volumen.
 *
 * Zeitbasis: intern MILLISEKUNDEN wie im ganzen Projekt; Lightweight Charts
 * rechnet in Sekunden. Umgerechnet wird nur hier (`zuLwc`/`vonLwc`). Angezeigt
 * wird Ortszeit über Formatierer — die Zeitstempel selbst bleiben UTC. Die
 * naheliegende Abkürzung, alle Zeitstempel um den Zonenversatz zu schieben,
 * erzeugt bei der Herbst-Umstellung eine doppelte Stunde, und die Bibliothek
 * verweigert dann die ganze Reihe („data must be asc ordered").
 *
 * Das Panel holt seine Kerzen selbst (Symbol, Markt, Zeiteinheit kommen als
 * Prop). Was darüber liegt — Indikatoren, Zeichnungen, Journal- und
 * Markt-Overlays — hängt sich über `defineExpose` an.
 */
import { ref, shallowRef, watch, onMounted, onBeforeUnmount, computed } from 'vue'
import { useI18n } from 'vue-i18n'
import dayjs from '../../utils/journal/zeit.js'
import { tradeZeitzone } from '../../stores/ui.js'
import { appEinstellungen } from '../../stores/settings.js'
import { kerzenFarben as kerzenFarbenAus, kerzenOptionen, volumenFarbe, trifftKerze } from '../../utils/chart/kerzenFarben.js'
import KerzenFarbFelder from './KerzenFarbFelder.vue'
import { VolumenKerzenZeichnung } from '../../utils/chart/volumenKerzen.js'
import {
    createChart, CandlestickSeries, HistogramSeries, CrosshairMode, PriceScaleMode, LineStyle, ColorType,
    createTextWatermark, createSeriesMarkers,
} from 'lightweight-charts'
import { ladeKerzen, LiveKerze, RestKerze, fuegeZusammen, INTERVALL_MS, istRestQuelle, QUELLEN_MAX, boerseFuer } from '../../utils/chart/kerzenQuelle.js'
import { autoStufe } from '../../../shared/footprint.js'
import { hatKaufvolumen, quelleJeKerze } from '../../utils/chart/orderflow.js'
import { loadSymbolMeta, tickSizeFor } from '../../utils/liveSymbols.js'
import { IndikatorZeichner } from '../../utils/chart/indikatorZeichner.js'
import { kurzname } from '../../utils/chart/indikatorRegister.js'
import { ZeichenEbene } from '../../utils/chart/zeichnungen/ZeichenEbene.js'
import { stilFuer } from '../../utils/chart/zeichnungen/werkzeuge.js'
import { zeichnungenVon, legeAn, aendere, loesche } from '../../stores/chartZeichnungen.js'
import { fadenkreuzTouch, istTouchGeraet } from '../../stores/chartBedienung.js'
import { boersenKonto, ladeBoersenKonto } from '../../stores/boersenKonto.js'
import ZeichnungStil from './ZeichnungStil.vue'
import PositionsRechner from './PositionsRechner.vue'
import TextStil from './TextStil.vue'
import { kiVorschau } from '../../utils/chart/kiZeichnungen.js'
import { kiVorschauDaten, kiVorschlag, uebernimmKi, verwirfKi } from '../../stores/chartKi.js'
import TradeKarte from './TradeKarte.vue'
import ZahlenKarte from './ZahlenKarte.vue'
import { Symbol, Kreisel, Knopf } from '../basis'
import InfoTipp from '../InfoTipp.vue'
import axios from 'axios'
import { JournalEbene } from '../../utils/chart/overlays/JournalEbene.js'
import { InstanzEbene } from '../../utils/chart/overlays/InstanzEbene.js'
import { MarktEbene, waendeAusBuch } from '../../utils/chart/overlays/MarktEbene.js'
import { BuchKarteEbene, dauerKurz } from '../../utils/chart/overlays/BuchKarteEbene.js'
import { haengeSpaltenAn } from '../../../shared/fernBuch.js'
import { KerzenUhr } from '../../utils/chart/overlays/KerzenUhr.js'
import { AktienEbene } from '../../utils/chart/overlays/AktienEbene.js'
import { ladeAktienKontext, aktieVon, termineGrundSchluessel } from '../../utils/chart/aktienKontext.js'
import { zahlenMarken } from '../../utils/chart/sitzungsAbschnitte.js'
import { researchZiel, researchAdresse } from '../../utils/researchZiel.js'
import { POC_FEIN_PERIODEN, TF_MS as VV_TF_MS } from '../../utils/chart/vwapVector.js'
import { benoetigteQuellen, vwapVectorQuellen, vwapVectorSchluessel, emaMtfQuellen, INTRA_BUDGET, saubereParams, INDIKATOREN, MOMENTUM_SCHNELL, strategieParams, intrabarTf } from '../../utils/chart/indikatorRegister.js'
import { ladeOffenePositionen } from '../../utils/chart/overlays/positionen.js'
import { positionsTitel as positionsTitelFuer } from '../../utils/chart/overlays/positionsTitel.js'
import { positionenAus } from '../../stores/chartPositionen.js'
import { letzterStil, merkeStil } from '../../stores/zeichenStil.js'
import { RECHNER_VORGABE } from '../../../shared/tradeRechner.js'
import { tabellenZeilen } from '../../utils/chart/fensterTabelle.js'
import { atr } from '../../../shared/indicators.js'
import { coinAusSymbol } from '../../../shared/botVorlage.js'
import { overlayAn as overlayAnFuer, istNurKrypto, fuerSymbol } from '../../utils/chart/overlays/liste.js'

const props = defineProps({
    panel: { type: Object, required: true },     // { symbol, markt, interval, skala }
    aktiv: { type: Boolean, default: false },
    nummer: { type: Number, default: 0 },
    werkzeug: { type: String, default: null },      // nur im aktiven Panel gesetzt
    magnet: { type: Boolean, default: false },
    zeichnungenVersteckt: { type: Boolean, default: false },
    alarmLinien: { type: Array, default: () => [] },  // aktive Preis-Alarme dieses Symbols
    // Handy ausserhalb des Vollbilds: die Seite muss sich über dem Chart scrollen
    // lassen. Ein senkrechter Wisch gehört dann der Seite, nicht dem Chart.
    seiteScrollt: { type: Boolean, default: false },
    // Handy: „A" passt immer ein — Preis und Zeitachse (neueste Kerzen).
    zeitMitEinpassen: { type: Boolean, default: false },
    // Schnellschalter des Momentum Radars neben dem Fenstertitel; am Handy stehen sie bei den Momentum-Infos.
    radarKnoepfe: { type: Boolean, default: true },
    // Strategien-Modus: derselbe Chart, aber nur zum Ansehen. Kein Zeichnen,
    // keine Alarme, kein Rechtsklick-Anlegen, keine KI-Vorschau; eigene
    // Zeichnungen sind sichtbar und gesperrt. Gezeichnet wird im Chart-Arbeitsplatz.
    ansicht: { type: Boolean, default: false },
    // Setups, Positionen und Trades einer Instanz oder eines Testlaufs
    // (Form: shared/strategieChart.js) — gezeichnet von der InstanzEbene.
    strategieDaten: { type: Object, default: null },
})
const emit = defineEmits(['botHier', 'fokus', 'kreuz', 'bereich', 'kerzen', 'indikator', 'werkzeugFertig', 'alarmAufZeichnung', 'alarmBeiPreis', 'alarmMomentum', 'alarmLsob', 'alarmIndikator', 'alarmVerschieben', 'alarmAendern', 'alarmBearbeiten', 'alleLoeschen', 'panel', 'vollbild', 'strategieKlick'])
const { t, te, locale } = useI18n()
// Legende: Wert einer Wahl (VWAP-Anker, Preisquelle) übersetzt statt roh («usOpen»)
const wahlText = (w) => (te('chart.indWahl.' + w) ? t('chart.indWahl.' + w) : null)

const huelle = ref(null)
const chart = shallowRef(null)
const kerzenSerie = shallowRef(null)
const volumenSerie = shallowRef(null)
const kerzen = shallowRef([])        // [{t,o,h,l,c,v}] aufsteigend
const laedt = ref(false)
const fehler = ref('')
const status = ref('')               // connecting | open | closed
const legende = ref(null)            // Kerze unter dem Fadenkreuz (oder die letzte)
// Hinweise und Indikatorzeilen der Legende eingeklappt? Gilt für alle Panels, gemerkt im Browser.
const legendeZu = ref((() => { try { return localStorage.getItem('chartLegendeZu') === '1' } catch { return false } })())
function legendeUmschalten() {
    legendeZu.value = !legendeZu.value
    try { localStorage.setItem('chartLegendeZu', legendeZu.value ? '1' : '0') } catch { /* nur Komfort */ }
}
const preisStellen = ref(2)
const indikatorWerte = ref({})       // id → [{key, farbe, wert}] unter dem Fadenkreuz
const kreuzAktiv = ref(false)        // Maus/Finger im Chart: Liquidationsbeträge am Fenstertitel zeigen
let zeichner = null
// Fenstertitel der Indikator-Fenster (für das „i" daneben); Höhen ändern sich beim
// Ziehen der Trenner ohne Ereignis — darum ein leichter Abgleich alle 0,5 s.
const fensterTitel = ref([])
let titelUhr = null
function titelAbgleich() {
    skalaAbgleich()
    if (!zeichner) { fensterTitel.value = []; return }
    const neu = zeichner.fensterTitel().filter((f) => f.tabelle || te('chart.ind.' + f.typ + '.info'))
    if (JSON.stringify(neu) !== JSON.stringify(fensterTitel.value)) fensterTitel.value = neu
    for (const f of neu) if (f.tabelle) zeichner.tabelleZeigen(f.id, tabelleOffen(f.id))
}
// Kennzahlen-Tabellen: in schmalen Panels (Handy) zu, sonst offen — ein Tipp auf den
// Knopf neben dem Titel dreht das um. Gemerkt je Indikatortyp im Browser
// (`chartTabellenZu`): eine Vorlage legt beim Wechsel neue Instanzen an, je Instanz
// gemerkt sprang jede zugeklappte Tabelle wieder auf.
const SCHMAL = 640
const TABELLEN_SCHLUESSEL = 'chartTabellenZu'
const tabellenWahl = ref((() => { try { return JSON.parse(localStorage.getItem(TABELLEN_SCHLUESSEL) || '{}') || {} } catch { return {} } })())
const typVon = (id) => fensterTitel.value.find((f) => f.id === id)?.typ
/*
 * Schnellschalter des Momentum Radar neben dem Fenstertitel: Welle, Geldfluss, Spot,
 * Futures, Signale — ein Tipp blendet die Ebene aus oder ein, ohne Dialog. Dieselben
 * Schalter wie in den Einstellungen des Indikators, also im Layout gespeichert.
 */
function radarSchalter(id) {
    const inst = (props.panel.indikatoren || []).find((x) => x.id === id)
    const p = saubereParams('momentum', inst?.params)
    return MOMENTUM_SCHNELL.map((s) => ({ ...s, an: s.keys.some((k) => p[k]) }))
}
function radarSchalten(id, s) {
    emit('indikator', { aktion: 'params', id, patch: Object.fromEntries(s.keys.map((k) => [k, !s.an])) })
}
function tabelleOffen(id) {
    const zu = tabellenWahl.value[typVon(id)]
    return zu != null ? !zu : (huelle.value?.clientWidth || 999) >= SCHMAL
}
function tabelleUmschalten(id) {
    const typ = typVon(id)
    if (!typ) return
    const offen = !tabelleOffen(id)
    tabellenWahl.value = { ...tabellenWahl.value, [typ]: !offen }
    try { localStorage.setItem(TABELLEN_SCHLUESSEL, JSON.stringify(tabellenWahl.value)) } catch { /* nur Komfort */ }
    // gilt für alle Fenster dieses Typs im Panel
    for (const f of fensterTitel.value) if (f.typ === typ && f.tabelle) zeichner?.tabelleZeigen(f.id, offen)
}
let wasserzeichen = null

/** Symbol und Zeiteinheit blass im Hintergrund — wer vier Charts offen hat, sieht sofort, welcher welcher ist. */
function wasserzeichenOptionen(schrift) {
    return {
        horzAlign: 'center', vertAlign: 'center',
        lines: [
            { text: props.panel.symbol, color: 'rgba(1,180,255,0.07)', fontSize: 56, fontFamily: schrift, fontStyle: 'bold' },
            { text: `${props.panel.interval} · ${props.panel.markt === 'spot' ? 'Spot' : 'Perp'}`, color: 'rgba(1,180,255,0.06)', fontSize: 20, fontFamily: schrift, fontStyle: '' },
        ],
    }
}
let ebene = null
const auswahlId = ref(null)
let journalEbene = null
let instanzEbene = null
const gewaehlterTrade = ref(null)
const journalInfo = ref(null)          // { anzahl, gekappt } für die Legende
let journalUhr = null
let journalTakt = null
let positionsTakt = null
let positionsLinien = []               // [{ linie, art, pos }]
let positionen = []
let marktEbene = null
let buchEbene = null
let kerzenUhr = null
let aktienEbene = null               // nur bei Aktien-Futures angelegt (Sitzungen, Quartalszahlen)
let volumenKerzen = null
let marktTakt = null
let marktZaehler = 0
const marktHinweise = ref({})          // liquidationen/hebelzonen/momentum → Text für die Legende
const MOMENTUM_TF = ['5m', '15m', '1h', '4h', '1d', '1w']
let kreuzZeit = null                 // t (ms) unter dem Fadenkreuz; null = letzte Kerze
let nachfuehrUhr = null

let live = null
let ladeNummer = 0                   // verwirft Antworten auf überholte Anfragen
let nachladenLaeuft = false
let historieZuEnde = false
let extern = false                   // Fadenkreuz von aussen gesetzt → nicht zurückmelden

const zuLwc = (ms) => Math.floor(ms / 1000)
const vonLwc = (s) => Number(s) * 1000

function farbe(name, ersatz) {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
    return v || ersatz
}

const istTagOderMehr = computed(() => (INTERVALL_MS[props.panel.interval] || 0) >= 86_400_000)

/*
 * Zeitzone der Beschriftung (Audit FUN-WEB-002). Bis Audit B formatierte der
 * Chart in Browserzeit, das Journal in `settings.timeZone` — dieselbe Kerze
 * trug in Chart und Journal verschiedene Uhrzeiten. Jetzt:
 *  - unter einem Tag: die Handelszeitzone der Einstellungen (wie das Journal)
 *  - Tageskerzen und grösser: UTC. Eine Tageskerze der Börse beginnt um 00:00
 *    UTC; in einer Zone westlich von UTC trüge sie sonst das Datum des Vortags.
 * Intern bleibt die Zeit, wie sie ist — nur die Beschriftung ändert sich.
 */
const anzeigeZone = () => (istTagOderMehr.value ? 'UTC' : (tradeZeitzone.value || dayjs.tz.guess()))
function inZone(sek) {
    const zone = anzeigeZone()
    try {
        return { d: zone === 'UTC' ? dayjs.unix(sek).utc() : dayjs.unix(sek).tz(zone), zone }
    } catch {
        // Unbekannte Zone in den Einstellungen: lieber Browserzeit als gar nichts
        return { d: dayjs.unix(sek), zone: undefined }
    }
}

function zeitText(sek) {
    const { d, zone } = inZone(sek)
    const tag = new Date(sek * 1000).toLocaleString(locale.value, { weekday: 'short', timeZone: zone })
    return istTagOderMehr.value ? `${tag} ${d.format('DD.MM.YY')}` : `${tag} ${d.format('DD.MM.YY HH:mm')}`
}

function baueChart() {
    const text = farbe('--muted', '#8a9199')
    const blau = farbe('--accent', '#1fd6c4')
    const schrift = getComputedStyle(document.body).fontFamily || 'system-ui, sans-serif'

    /*
     * Eigener Look im Stil des Journals statt der Vorgaben der Bibliothek:
     * App-Schrift, leichter Verlauf im Hintergrund, nur waagerechtes Raster,
     * Fadenkreuz und Kursmarke im Journal-Blau.
     *
     * Kein TradingView-Logo im Chart: die Lizenz (Apache-2.0) verlangt den
     * Hinweis auf TradingView mit Link auf einer Seite der App — der steht
     * unten in der Seitenleiste des Arbeitsplatzes (`Chart.vue`), damit ist
     * die Bedingung erfüllt und das Logo darf aus.
     */
    const c = createChart(huelle.value, {
        autoSize: true,
        layout: {
            background: { type: ColorType.VerticalGradient, topColor: '#101826', bottomColor: '#0a0e16' },
            textColor: text,
            fontSize: 11,
            fontFamily: schrift,
            // Pflicht der Lizenz (Apache-2.0 + NOTICE von TradingView): das Logo bleibt
            // sichtbar. Entscheidung des Nutzers vom 19.10.2026, siehe VERKAUFS-PRUEFUNG.md.
            attributionLogo: true,
            panes: { separatorColor: 'rgba(1,180,255,0.12)', separatorHoverColor: 'rgba(1,180,255,0.25)', enableResize: true },
        },
        grid: { vertLines: { visible: false }, horzLines: { color: 'rgba(1,180,255,0.05)' } },
        crosshair: {
            mode: CrosshairMode.Normal,
            vertLine: { color: 'rgba(1,180,255,0.45)', width: 1, style: LineStyle.LargeDashed, labelBackgroundColor: blau },
            horzLine: { color: 'rgba(1,180,255,0.45)', width: 1, style: LineStyle.LargeDashed, labelBackgroundColor: blau },
        },
        rightPriceScale: { borderVisible: false },
        handleScroll: { vertTouchDrag: !props.seiteScrollt },
        timeScale: {
            borderVisible: false,
            timeVisible: true,
            secondsVisible: false,
            rightOffset: 8,
            tickMarkFormatter: (zeit, art) => {
                const { d, zone } = inZone(zeit)
                // 0 Jahr, 1 Monat, 2 Tag, 3 Uhrzeit, 4 Uhrzeit mit Sekunden.
                // Monatsnamen über Intl in der App-Sprache — dayjs steht global
                // auf Englisch und schrieb „Oct".
                if (art === 0) return d.format('YYYY')
                if (art === 1) return new Date(zeit * 1000).toLocaleString(locale.value, { month: 'short', timeZone: zone })
                if (art === 2) return d.format('DD.')
                return d.format('HH:mm')
            },
        },
        localization: { locale: 'de-CH', timeFormatter: zeitText },
    })

    const ks = c.addSeries(CandlestickSeries, {
        // Farben aus den Einstellungen (kerzenFarben.js): steigend hohl, fallend gefüllt
        ...kerzenSerienOptionen(),
        priceLineColor: blau, priceLineStyle: LineStyle.Dotted,
    })
    // Volumen-Kerzen zuerst anhängen: sie ersetzen die Kerzen und liegen unter allen anderen Ebenen
    volumenKerzen = new VolumenKerzenZeichnung({
        chart: c, serie: ks, kerzen: () => kerzen.value, stil: () => kerzenStil.value,
        farbeJe: (i) => kerzenFarben?.[i] || null,
    })
    volumenKerzen.setzeAn(volumenBreite.value)
    wasserzeichen = createTextWatermark(c.panes()[0], wasserzeichenOptionen(schrift))
    const vs = c.addSeries(HistogramSeries, {
        priceScaleId: 'vol',
        priceFormat: { type: 'volume' },
        lastValueVisible: false,
        priceLineVisible: false,
    })
    c.priceScale('vol').applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } })
    vs.applyOptions({ visible: volumenAn.value })

    c.subscribeCrosshairMove((p) => {
        const bar = p?.time != null ? p.seriesData?.get(ks) : null
        legende.value = bar ? { ...bar, t: vonLwc(p.time) } : letzteLegende()
        kreuzZeit = p?.time != null ? vonLwc(p.time) : null
        kreuzAktiv.value = kreuzZeit != null
        zeichner?.footprintZeiger(p?.point && (p.paneIndex ?? 0) === 0 ? p.point : null)
        if (zeichner) indikatorWerte.value = zeichner.werteBei(kreuzZeit)
        if (extern) return
        if (p?.time == null || !p.point) { emit('kreuz', null); return }
        emit('kreuz', { t: vonLwc(p.time), preis: ks.coordinateToPrice(p.point.y) })
    })
    c.timeScale().subscribeVisibleLogicalRangeChange((bereich) => {
        if (!bereich) return
        emit('bereich', bereich)
        if (bereich.from < 30) ladeAeltere()
        planeFootprint(bereich)
    })

    chart.value = c
    kerzenSerie.value = ks
    volumenSerie.value = vs
    zeichner = new IndikatorZeichner(c, zuLwc, (ind) => kurzname(ind.typ, ind.params, t('chart.ind.' + ind.typ + '.name'), wahlText),
        { kerzenSerie: ks, faerbeKerzen, tabellenText: (typ, kz) => tabellenZeilen(typ, kz, t),
            kerzenStil: () => kerzenStil.value, nurKursEinpassen: () => props.panel.einpassenAlles !== true, footprintZellen: (an) => { footprintZellen.value = an } })
    ebene = new ZeichenEbene({
        huelle: huelle.value,
        chart: c,
        serie: ks,
        formatPreis: (p) => ks.priceFormatter().format(p),
        texte: { avwapLaedt: t('chart.stil.avwapLaedt'), avwapVor: t('chart.stil.avwapVor'), avwapFehler: t('chart.stil.avwapFehler'), avwapZukunft: t('chart.stil.avwapZukunft'), profilLaedt: t('chart.stil.profilLaedt'), profilLeer: t('chart.stil.profilLeer') },
        rueckruf: {
            neu: zeichnungNeu,
            aendern: (id, patch) => aendere(props.panel.symbol, id, patch),
            auswahl: (id) => { if (!props.ansicht) auswahlId.value = id },
            werkzeugFertig: () => emit('werkzeugFertig'),
            textBearbeiten: textBearbeiten,
            ziehen: (id, punkte) => { ziehPunkte.value = punkte ? { id, punkte } : null },
            positionOeffnen: (id) => { auswahlId.value = id; ebene?.setzeAuswahl(id); oeffneRechner(id) },
            kiKlick: (schluessel, x, y) => { kiWahl.value = schluessel ? { schluessel, x, y } : null },
            alarmPreis: (p) => emit('alarmBeiPreis', Number(p.toFixed(preisStellen.value))),
            alarmZiehen: (id, p) => {
                const l = alarmPreisLinien.find((x) => x.id === id)
                const a = props.alarmLinien.find((x) => x.id === id)
                if (l && a) l.linie.applyOptions({ price: p ?? a.bedingung.preis })
            },
            alarmVerschoben: (id, p) => { alarmMenue.value = null; emit('alarmVerschieben', { id, preis: Number(p.toFixed(preisStellen.value)) }) },
            alarmKlick: (id, x, y) => { kontext.value = null; alarmMenue.value = { id, x, y } },
            profilKerzen: ladeProfilKerzen,
            avwapVorlauf: ladeAvwapVorlauf,
        },
    })
    zeigeKi()
    // Orderbuch-Heatmap VOR der MarktEbene anhängen: sie liegt hinter allem anderen
    buchEbene = new BuchKarteEbene({ chart: c, serie: ks, texte: { seit: t('chart.buch.seit') } })
    marktEbene = new MarktEbene({
        chart: c, serie: ks,
        texte: { kauf: t('chart.markt.kaufwand'), verkauf: t('chart.markt.verkaufswand'), liqLong: t('chart.markt.liqLong'), liqShort: t('chart.markt.liqShort') },
    })
    // Restzeit der laufenden Kerze unter der Kursmarke
    kerzenUhr = new KerzenUhr(ks, { farbe: blau, textFarbe: farbe('--on-accent', '#02201d') })
    journalEbene = new JournalEbene({ chart: c, serie: ks, formatPreis: (p) => ks.priceFormatter().format(p) })
    instanzEbene = new InstanzEbene({ chart: c, serie: ks, formatPreis: (p) => ks.priceFormatter().format(p) })
    instanzEbene.setzeDaten(props.strategieDaten)
    aktienNeu()
    c.subscribeClick((p) => {
        if (!p?.point || props.werkzeug) return
        const pane = p.paneIndex ?? 0
        // Klick auf ein Indikator-Schild (z. B. „EMA 21", „POC 1D", „LSOB ▲", „Div ▼"): dessen Einstellungen öffnen —
        // ausser es liegt eine eigene Zeichnung darunter, die geht vor
        // (auch in einem Indikator-Fenster: dort stehen die Zeichnungen mit `stil.fenster`)
        const fensterKey = ebene?.fensterBeiIndex(pane)
        const zeichnungDa = fensterKey !== undefined && ebene?.imFenster(fensterKey, () => ebene.trefferTest(p.point.x, p.point.y))?.z
        const ind = !zeichnungDa && zeichner?.instanzBeiSchild(pane, p.point.x, p.point.y)
        if (ind) { emit('indikator', { aktion: 'bearbeiten', id: ind }); return }
        // Ein Zahlen-Schild (Aktien-Future): die Karte zum Termin. Eine eigene Zeichnung darunter geht vor.
        const zm = pane === 0 && !zeichnungDa ? aktienEbene?.trefferTest(p.point.x, p.point.y, istTouchGeraet() ? 10 : 3) : null
        if (zm) { oeffneZahlen(zm, p.point.x, p.point.y); return }
        // Ein Setup oder Trade der Strategie: die Seite zeigt ihn in ihrer Liste.
        const st = instanzEbene?.trefferTest(p.point.x, p.point.y) || null
        if (st) {
            instanzEbene.hebeHervor(st.art + ':' + st.id)
            emit('strategieKlick', st)
            return
        }
        const tr = journalEbene?.trefferTest(p.point.x, p.point.y) || null
        gewaehlterTrade.value = tr
        journalEbene?.hebeHervor(tr?.id ?? null)
    })
    ebene.setzeFadenkreuz(fadenkreuzTouch.value, istTouchGeraet())
    ebene.setzeWerkzeug(props.werkzeug)
    ebene.setzeMagnet(props.magnet)
    ebene.setzeZeichnungen(sichtbareZeichnungen.value)
    wendeSkalaAn()
}

function letzteLegende() {
    const k = kerzen.value[kerzen.value.length - 1]
    return k ? { t: k.t, open: k.o, high: k.h, low: k.l, close: k.c } : null
}

function volumenBalken(k) {
    return { time: zuLwc(k.t), value: k.v, color: volumenFarbe(kerzenStil.value, k.c >= k.o) }
}

/** Kerzenfarben aus den Einstellungen — eine Änderung dort färbt offene Charts sofort um. */
const kerzenStil = computed(() => kerzenFarbenAus(appEinstellungen.value))
watch(kerzenStil, () => {
    kerzenSerie.value?.applyOptions(kerzenSerienOptionen())
    volumenSerie.value?.setData(kerzen.value.map(volumenBalken))
})

/** Volumenbalken unter den Kerzen — je Panel im Layout, fehlt der Eintrag: an. */
const volumenAn = computed(() => props.panel.volumen !== false)
watch(volumenAn, (an) => volumenSerie.value?.applyOptions({ visible: an }))

/*
 * Breite nach Volumen — je Panel im Layout (`panel.volumenBreite`). Dann zeichnet
 * VolumenKerzenZeichnung die Kerzen, und die Serie wird durchsichtig (sie bleibt
 * für Preisachse, Fadenkreuz und Legende).
 */
const volumenBreite = computed(() => props.panel.volumenBreite === true)
// Footprint mit Zellen zeichnet die Kerzen selbst (schmaler Balken neben den Zellen)
const footprintZellen = ref(false)
const kerzenSelbst = computed(() => volumenBreite.value || footprintZellen.value)
const DURCHSICHTIG = 'rgba(0,0,0,0)'
function kerzenSerienOptionen() {
    return kerzenSelbst.value
        ? { upColor: DURCHSICHTIG, downColor: DURCHSICHTIG, borderUpColor: DURCHSICHTIG, borderDownColor: DURCHSICHTIG, wickUpColor: DURCHSICHTIG, wickDownColor: DURCHSICHTIG }
        : kerzenOptionen(kerzenStil.value)
}
watch(kerzenSelbst, () => {
    kerzenSerie.value?.applyOptions(kerzenSerienOptionen())
    if (kerzenSerie.value && kerzen.value.length) kerzenSerie.value.setData(kerzen.value.map(kerzenPunkt))
})
watch(volumenBreite, (an) => volumenKerzen?.setzeAn(an))
// Einpassen umgestellt: die Preisachse neu rechnen lassen (die Serien fragen den Schalter bei jedem Einpassen)
watch(() => props.panel.einpassenAlles, () => { if (autoSkala.value) autoEinpassen(true) })

/*
 * Vektorkerzen (VWAP Vector): Farbe je Kerze für Körper, Rand und Docht —
 * wie `barcolor` in der Vorlage. `null` = zurück zu den normalen Farben.
 */
let kerzenFarben = null
function kerzenPunkt(k, i) {
    const f = kerzenFarben?.[i]
    const p = { time: zuLwc(k.t), open: k.o, high: k.h, low: k.l, close: k.c }
    return f && !kerzenSelbst.value ? { ...p, color: f, borderColor: f, wickColor: f } : p
}
function faerbeKerzen(farben, nurLetzte) {
    kerzenFarben = farben
    const liste = kerzen.value
    if (!kerzenSerie.value || !liste.length) return
    if (nurLetzte && farben) kerzenSerie.value.update(kerzenPunkt(liste[liste.length - 1], liste.length - 1))
    else kerzenSerie.value.setData(liste.map(kerzenPunkt))
}

function setzeDaten(liste) {
    kerzen.value = liste
    kerzenSerie.value?.setData(liste.map(kerzenPunkt))
    volumenSerie.value?.setData(liste.map(volumenBalken))
    legende.value = letzteLegende()
    zeichner?.setze(mitLiqFenster(props.panel.indikatoren), liste)
    ebene?.setzeFenster(zeichner?.fensterSerien())
    if (zeichner) indikatorWerte.value = zeichner.werteBei(kreuzZeit)
    ebene?.setzeKerzen(liste, INTERVALL_MS[props.panel.interval])
    journalEbene?.setzeKerzen(liste, INTERVALL_MS[props.panel.interval])
    instanzEbene?.setzeKerzen(liste, INTERVALL_MS[props.panel.interval])
    marktEbene?.setzeKerzen(liste, INTERVALL_MS[props.panel.interval])
    buchEbene?.setzeKerzen(liste, INTERVALL_MS[props.panel.interval])
    aktienEbene?.setzeKerzen(liste, INTERVALL_MS[props.panel.interval])
    kerzenUhr?.setze(liste[liste.length - 1], INTERVALL_MS[props.panel.interval], props.panel.interval)
    planeJournal()
    emit('kerzen', liste)
}

// ── Eigene Marktdaten und Datenfenster ───────────────────────────────────
function hinweis(name, text) {
    marktHinweise.value = { ...marktHinweise.value, [name]: text }
}

/*
 * Liquidationen je Kerze als eigenes Datenfenster unter dem Chart (statt Blasen
 * im Kursbild, Wunsch 23.10.2026). Das Fenster hängt am Overlay-Schalter, nicht
 * an der Indikatorliste: es wird als unsichtbare Instanz angehängt und nie
 * gespeichert.
 */
const LIQ_FENSTER = { id: '__liquidationen', typ: 'liquidationen', sichtbar: true, params: {} }
function mitLiqFenster(inst) {
    const an = overlayAn('liquidationen') && props.panel.markt !== 'spot'
    return an ? [...(inst || []), LIQ_FENSTER] : (inst || [])
}

async function ladeLiquidationen() {
    if (!marktEbene) return
    zeichner?.setze(mitLiqFenster(props.panel.indikatoren), kerzen.value)
    ebene?.setzeFenster(zeichner?.fensterSerien())
    if (!overlayAn('liquidationen') || props.panel.markt === 'spot' || !kerzen.value.length) {
        marktEbene.setzeLiquidationen([]); zeichner?.setzeExtern('liquidationen', null); hinweis('liquidationen', null); return
    }
    const symbol = props.panel.symbol
    // Höchstens eine Woche: der Rekorder hält eine Stichprobe je Sekunde, und
    // auf einem Wochenchart über Jahre gäbe es ohnehin nur die letzten Tage.
    const von = Math.max(kerzen.value[0].t, Date.now() - 7 * 86_400_000)
    try {
        const { data } = await axios.get('/api/live/liquidations', { params: { symbol, from: von, to: Date.now(), venue: 'binance' } })
        if (symbol !== props.panel.symbol) return
        marktEbene.setzeLiquidationen(data.events)
        zeichner?.setzeExtern('liquidationen', data.events)
        if (zeichner) indikatorWerte.value = zeichner.werteBei(kreuzZeit)
        hinweis('liquidationen', data.events.length ? t('chart.markt.liqAnzahl', { n: data.events.length }) : t('chart.markt.liqKeine'))
    } catch { hinweis('liquidationen', t('chart.markt.liqKeine')) }
}

/*
 * Abgeholte Hebelzonen (Soll/Ist mit ✓/○) ein- oder ausblenden; aus = nur die
 * noch offene, erwartete Masse (Wunsch 31.10.2026: das Abgeholte irritierte,
 * weil sich in derselben Zone neue Masse aufbaut). Im Layout je Panel.
 */
const abgeholtAn = computed(() => props.panel.overlays?.hebelAbgeholt === true)
function abgeholtUmschalten() {
    emit('panel', { overlays: { ...(props.panel.overlays || {}), hebelAbgeholt: !abgeholtAn.value } })
}

async function ladeHebelzonen() {
    if (!marktEbene) return
    if (!overlayAn('hebelzonen') || props.panel.markt === 'spot') { marktEbene.setzeZonen(null); hinweis('hebelzonen', null); return }
    const symbol = props.panel.symbol
    try {
        const { data } = await axios.get('/api/chart/hebelzonen', { params: { symbol } })
        if (symbol !== props.panel.symbol) return
        // OI-Historie nur mit Marktdatenquelle Binance (S12)
        if (data?.aus) { marktEbene.setzeZonen(null); hinweis('hebelzonen', t('chart.markt.quelleAus', { was: t('chart.markt.hebelName') })); return }
        marktEbene.setzeZonen(data.zonen)
        marktEbene.setzeAbgeholt(abgeholtAn.value)
        const si = data.zonen?.sollIst
        hinweis('hebelzonen', !data.zonen ? t('chart.markt.hebelKeine')
            : si && !abgeholtAn.value ? t('chart.markt.hebelOffen', { h: si.stunden ?? 42 })
            : si?.treffer ? t('chart.markt.sollIstTreffer', { b: si.treffer.bestaetigt, n: si.treffer.durchlaufen, h: si.stunden })
                : si && !si.erfasst ? t('chart.markt.sollIstOhne')
                    : t(data.zonen.duenn ? 'chart.markt.hebelDuenn' : 'chart.markt.hebelModell'))
    } catch { marktEbene.setzeZonen(null); hinweis('hebelzonen', t('chart.markt.hebelKeine')) }
}

/*
 * Durchschnittlicher Umsatz je Minute (24h-Umsatz / 1440) — der absolute
 * Massstab für Wände. 10 Minuten gemerkt; fehlt er, gilt nur der relative.
 */
const umsatzCache = new Map()
async function umsatzJeMinute(symbol, markt) {
    const k = `${markt}|${symbol}`
    const c = umsatzCache.get(k)
    if (c && Date.now() - c.zeit < 600_000) return c.wert
    try {
        const { data } = await axios.get('/api/chart/ticker', { params: { markt, symbole: symbol } })
        const q = Number(data.kurse?.[symbol]?.q)
        const wert = q > 0 ? q / 1440 : null
        umsatzCache.set(k, { zeit: Date.now(), wert })
        return wert
    } catch { return null }
}

/*
 * Orderbuch-Heatmap (BTC/ETH) aus dem eigenen Fernfeld. Erstes Laden: bis 72 h
 * (unter 15-min-Kerzen 24 h), danach nur noch ab der letzten Spalte. Der
 * Preisbereich wird beim ersten Laden festgelegt (Kerzen ±15 %) — damit bleibt
 * die Zeilenstufe gleich und die Spalten passen aneinander.
 */
let buchCache = null   // { schluessel, lo, hi, spalten, stufe, zuletzt }
const buchQuellen = () => [overlayAn('buchPerp') && 'futures', overlayAn('buchSpot') && 'spot'].filter(Boolean)
async function ladeBuchkarte() {
    if (!buchEbene) return
    const quellen = buchQuellen()
    const { symbol, interval } = props.panel
    if (!quellen.length || !fuerSymbol('buchPerp', symbol) || !kerzen.value.length) {
        buchEbene.setzeDaten(null); buchCache = null; hinweis('buchkarte', null); return
    }
    const iv = INTERVALL_MS[interval]
    const schluessel = `${symbol}|${interval}|${quellen.join(',')}`
    if (buchCache?.schluessel !== schluessel) {
        const juengst = kerzen.value.slice(-300)
        const lo = Math.min(...juengst.map((k) => k.l)) * 0.85
        const hi = Math.max(...juengst.map((k) => k.h)) * 1.15
        buchCache = { schluessel, lo, hi, spalten: [], stufe: null }
    }
    const c = buchCache
    const von = c.spalten.length ? c.spalten[c.spalten.length - 1].t : undefined
    try {
        const { data } = await axios.get('/api/chart/buchkarte', { params: { symbol, quellen: quellen.join(','), iv, von, lo: c.lo, hi: c.hi } })
        if (buchCache !== c) return
        if (!data?.verfuegbar) {
            // RUK-02: kam seit der letzten Spalte kein Frame mehr (Aufzeichnung pausiert,
            // Stream weg), bleibt die geladene Karte stehen — nur der Hinweis wechselt.
            if (data?.grund !== 'symbol' && c.spalten.length) {
                hinweis('buchkarte', t('chart.buch.aufnahmeSteht', { seit: dauerKurz(Date.now() - (c.zuletzt || Date.now())) }))
                return
            }
            buchEbene.setzeDaten(null)
            hinweis('buchkarte', t(data?.grund === 'symbol' ? 'chart.buch.nurBtcEth' : 'chart.buch.keineAufnahme'))
            return
        }
        // Stufenwechsel: die alten Spalten passen nicht mehr, dann gilt die Antwort ganz
        const frisch = c.stufe !== data.stufe
        if (frisch) c.spalten = []
        c.stufe = data.stufe
        c.zuletzt = Date.now()
        // RUK-01: nur ab `von` übernehmen — der Server-Vorlauf darf die fertige Vorgängerspalte nicht ersetzen
        c.spalten = haengeSpaltenAn(c.spalten, data.spalten, frisch ? null : von)
        buchEbene.setzeDaten({ spalten: c.spalten, stufe: c.stufe, profil: data.profil, basis: symbol.replace(/USDT$|USDC$/, '') })
        const alter = data.seit ? Date.now() - data.seit : 0
        hinweis('buchkarte', t(alter < 6 * 3_600_000 ? 'chart.buch.jung' : 'chart.buch.stand', {
            quellen: quellen.map((q) => t('chart.buch.quelle.' + q)).join(' + '),
            seit: dauerKurz(alter),
        }))
    } catch { hinweis('buchkarte', t('chart.buch.fehler')) }
}

async function ladeWaende() {
    if (!marktEbene) return
    if (!overlayAn('orderbuch')) { marktEbene.setzeWaende(null); hinweis('orderbuch', null); return }
    const { symbol, markt } = props.panel
    // BTC/ETH: das gesammelte Fernfeld (±20 %) statt der Momentaufnahme, die bei BTC nur ±0,09 % reicht
    if (fuerSymbol('buchPerp', symbol)) {
        try {
            const m = markt === 'spot' ? 'spot' : 'futures'
            const [{ data }, proMin] = await Promise.all([
                axios.get('/api/chart/buchkarte', { params: { symbol, quellen: m, iv: 60_000, von: Date.now() - 120_000 } }),
                umsatzJeMinute(symbol, m),
            ])
            if (symbol !== props.panel.symbol) return
            if (data?.verfuegbar && data.profil) {
                const p = data.profil
                const w = waendeAusBuch({ bids: p.b.map(([pr, q]) => [pr, q]), asks: p.a.map(([pr, q]) => [pr, q]) },
                    { umsatzJeMinute: proMin, spannePct: 15, zonenJeSeite: 60 })
                marktEbene.setzeWaende(w)
                hinweis('orderbuch', t(w.kaeufe.length || w.verkaeufe.length ? 'chart.buch.waendeFern' : 'chart.buch.waendeFernKeine',
                    { seit: dauerKurz(data.seit ? Date.now() - data.seit : 0) }))
                return
            }
        } catch { /* weiter mit der Momentaufnahme */ }
    }
    try {
        // limit 500 statt 1000: halbes Gewicht, und Wände jenseits von ±5 %
        // zeigt der Chart ohnehin nicht.
        const m = markt === 'spot' ? 'spot' : 'futures'
        const [{ data }, proMin] = await Promise.all([
            axios.get('/api/chart/tiefe', { params: { symbol, markt: m } }),
            umsatzJeMinute(symbol, m),
        ])
        if (symbol !== props.panel.symbol) return
        if (data?.aus) { marktEbene.setzeWaende(null); hinweis('orderbuch', t('chart.markt.quelleAus', { was: t('chart.markt.buchName') })); return }
        const w = waendeAusBuch(data, { umsatzJeMinute: proMin })
        marktEbene.setzeWaende(w)
        // Wie weit der Snapshot reicht — bei BTC nur ±0,07 %, dahinter kann er keine Wand zeigen.
        if (w.spanne) hinweis('orderbuch', t(w.kaeufe.length || w.verkaeufe.length ? 'chart.markt.buchReicht' : 'chart.markt.buchKeineWand',
            { p: Math.min(w.spanne.unten, w.spanne.oben).toFixed(w.spanne.unten < 1 ? 2 : 1) }))
    } catch { marktEbene.setzeWaende(null); hinweis('orderbuch', null) }
}

/*
 * Schlägt ein Abruf fehl (Server-Neustart, Netz), blieb das Datenfenster bis zum
 * nächsten regulären Takt leer — bei OI fünf, bei Funding zehn Minuten, mit
 * dem Wert der letzten Kerze in der Legende, aber ohne Linie. Jetzt: nach 20 s
 * erneut, höchstens dreimal hintereinander.
 */
const externNochmal = new Map()   // quelle → { uhr, versuche }
function externSpaeter(quelle) {
    const alt = externNochmal.get(quelle) || { versuche: 0 }
    if (alt.versuche >= 3) return
    clearTimeout(alt.uhr)
    externNochmal.set(quelle, { versuche: alt.versuche + 1, uhr: setTimeout(() => ladeExtern([quelle]), 20_000) })
}
function externGeladen(quelle) {
    const alt = externNochmal.get(quelle)
    if (alt) { clearTimeout(alt.uhr); externNochmal.delete(quelle) }
}

async function ladeExtern(nurWelche = null) {
    if (!zeichner) return
    const { symbol, interval } = props.panel
    // Footprint ausgeblendet oder entfernt: sein Hinweis („nur 1m bis 4h" …) geht mit
    if (!benoetigteQuellen(props.panel.indikatoren).includes('footprint') && marktHinweise.value.footprint) hinweis('footprint', null)
    for (const quelle of benoetigteQuellen(props.panel.indikatoren)) {
        if (nurWelche && !nurWelche.includes(quelle)) continue
        try {
            if (quelle === 'oi') {
                // 500 Stunden = das, was Binance je Abruf gibt; vorher 200 — das OI-Fenster begann in der Bildmitte
                const { data } = await axios.get('/api/marktradar/ls-oi', { params: { symbol, stunden: 500 } })
                if (symbol === props.panel.symbol) zeichner.setzeExtern('oi', data.punkte || [])
            } else if (quelle === 'funding') {
                const { data } = await axios.get('/api/chart/funding', { params: { symbol } })
                if (symbol === props.panel.symbol) zeichner.setzeExtern('funding', data.punkte || [])
            } else if (quelle.startsWith('signale_')) {
                // Strategie-Signale (LSOB, GUSS) — nur Binance und nur auf den Zeiteinheiten der Strategie
                const strategie = quelle.slice('signale_'.length)
                const inst = (props.panel.indikatoren || []).find((i) => i.sichtbar !== false && INDIKATOREN[i.typ]?.extern === quelle)
                const sp = inst ? strategieParams(inst.typ, inst.params) : {}
                try {
                    const { data } = await axios.get('/api/chart/signale', { params: { strategie, symbol, interval, markt: props.panel.markt, params: JSON.stringify(sp) } })
                    if (symbol === props.panel.symbol && interval === props.panel.interval) {
                        // Marktdatenquelle hat die Kerzen nicht (S12): `{aus: true}` — sagen, statt still keine Setups zu zeigen
                        if (data?.aus) {
                            zeichner.setzeExtern(quelle, null)
                            hinweis(quelle, t('chart.markt.quelleAus', { was: inst ? t('chart.ind.' + inst.typ + '.kurz') : strategie }))
                        } else { zeichner.setzeExtern(quelle, data); hinweis(quelle, null) }
                    }
                } catch (e) {
                    if (e.response?.status !== 400) throw e
                    zeichner.setzeExtern(quelle, null)
                    hinweis(quelle, e.response.data?.error || null)
                }
            } else if (quelle === 'footprint') {
                await ladeFootprint()
            } else if (quelle === 'cvd') {
                await ladeCvd()
            } else if (quelle === 'vwapVector') {
                await ladeVwapVector()
            } else if (quelle === 'emaMtf') {
                await ladeEmaMtf()
            } else if (quelle === 'momentum') {
                if (!MOMENTUM_TF.includes(interval)) {
                    zeichner.setzeExtern('momentum', null)
                    hinweis('momentum', t('chart.markt.momentumTf'))
                    continue
                }
                // lang=1: ganzer Verlauf statt der letzten 150 Kerzen (die der Kachel genügen)
                const { data } = await axios.get('/api/livetrading/momentum', { params: { symbol, tf: interval, lang: 1 } })
                if (symbol === props.panel.symbol && interval === props.panel.interval) {
                    zeichner.setzeExtern('momentum', data.verlauf || null)
                    hinweis('momentum', null)
                }
            }
            externGeladen(quelle)
        } catch { externSpaeter(quelle) }
    }
    if (zeichner) indikatorWerte.value = zeichner.werteBei(kreuzZeit)
}

/*
 * Footprint aus der eigenen aggTrade-Aufzeichnung (`/api/chart/footprint`):
 * vom linken Rand des sichtbaren Bereichs (etwas davor) bis jetzt, höchstens
 * 48 h. Die Preisstufe rechnet der Browser (`autoStufe` oder Ticks × Tick),
 * damit Zeilen und Kerzen zusammenpassen. Nur Binance (aufgezeichnet wird von
 * dort), nur 1m–4h; sonst ein Hinweis statt einer Schätzung.
 *
 * Den Tick holt der Footprint selbst aus den Symbol-Daten: die Preisskala
 * trägt ihn erst, wenn `wendePreisformatAn()` fertig ist — der erste Abruf
 * nach dem Laden lief vorher mit dem Tick des alten Symbols bzw. 0.01. Jeder
 * Abruf hat eine Nummer; eine ältere Antwort, die später ankommt, zählt nicht.
 */
const FOOTPRINT_TF = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h']
let footprintVon = Infinity
let footprintNummer = 0
async function ladeFootprint() {
    const nr = ++footprintNummer
    const inst = (props.panel.indikatoren || []).find((i) => i.sichtbar !== false && i.typ === 'footprint')
    if (!inst || !zeichner || !kerzen.value.length) return
    const { symbol, interval, markt } = props.panel
    const meins = () => nr === footprintNummer && symbol === props.panel.symbol && interval === props.panel.interval
    // Kann er nicht, steht der Grund IM Chart (FootprintZeichnung) — in der eingeklappten
    // Legende allein sah ihn niemand (01.11.2026: Bitunix-Chart, „Footprint" gewählt, leer).
    const aus = (text) => { zeichner.setzeExtern('footprint', text ? { kerzen: [], hinweis: text } : null); hinweis('footprint', text) }
    if (!FOOTPRINT_TF.includes(interval)) return aus(t('chart.footprint.tf'))
    // Aufgezeichnet werden Binance-Trades; auf einem Bitunix-/Bitget-Chart zeigt er diese
    // (wie der CVD) — die Preise liegen dort meist nur wenige Ticks auseinander.
    const fremd = boerseVon() !== 'binance'
    const p = saubereParams('footprint', inst.params)
    const tick = Number(await tickSizeFor(symbol, markt === 'spot' ? 'spot' : 'futures')) || 0
    if (!meins() || !zeichner) return
    const stufe = p.stufeArt === 'ticks' && tick > 0 ? p.ticks * tick : autoStufe(kerzen.value, { tick })
    if (!(stufe > 0)) return aus(null)
    const jetzt = Date.now()
    const sb = sichtbarerZeitraum()
    const von = Math.max((sb?.von ?? jetzt) - 10 * INTERVALL_MS[interval], jetzt - 48 * 3_600_000)
    const { data } = await axios.get('/api/chart/footprint', { params: { symbol, markt, interval, stufe, von, bis: jetzt } })
    if (!meins() || !zeichner) return
    footprintVon = von
    if (!data.aufgezeichnet) return aus(t('chart.footprint.keineAufzeichnung', { symbol }))
    if (data.zuFein) return aus(t('chart.footprint.zuFein'))
    zeichner.setzeExtern('footprint', data)
    const erste = data.kerzen[0]?.t
    const ab = erste && sb && erste > sb.von + INTERVALL_MS[interval]
        ? t('chart.footprint.ab', { zeit: new Date(erste).toLocaleString(undefined, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) })
        : null
    hinweis('footprint', [fremd ? t('chart.footprint.ausBinance') : null, ab].filter(Boolean).join(' · ') || null)
}
// Nach links gescrollt, vor den geladenen Footprint (innerhalb der 48 h): nachladen, entprellt
let footprintUhr = null
function planeFootprint(bereich) {
    if (!(props.panel.indikatoren || []).some((i) => i.sichtbar !== false && i.typ === 'footprint')) return
    const k = kerzen.value[Math.max(0, Math.floor(bereich.from))]
    if (!k || k.t >= footprintVon || k.t < Date.now() - 48 * 3_600_000) return
    clearTimeout(footprintUhr)
    footprintUhr = setTimeout(() => ladeExtern(['footprint']), 600)
}

/*
 * CVD: das Kaufvolumen kommt aus den Kerzen. Zeigt der Chart Bitunix oder
 * Bitget (ohne Kaufvolumen) und ist „CVD immer von Binance" an, holt das Panel
 * dieselben Kerzen von Binance — nur für den CVD, wie der VWAP Vector seine
 * höheren Zeiteinheiten. Für die Dochte der CVD-Kerzen kommen Intrabar-Kerzen
 * (1m …) dazu, höchstens INTRA_BUDGET, nur so weit zurück wie der Chart.
 * Auf 3d holt es Binance-1d statt -3d: die 3d-Kerzen von Binance beginnen an
 * anderen Tagen als die von Bitunix/Bitget, keine Startzeit traf, und der CVD
 * blieb ohne Grund leer. Die Tage werden je Chart-Kerze summiert; passt
 * trotzdem keine Zeit, steht ein Hinweis da.
 */
const cvdCache = { schluessel: '', kerzen: null, intra: [] }
async function ladeCvd() {
    const inst = (props.panel.indikatoren || []).find((i) => i.sichtbar !== false && i.typ === 'cvd')
    if (!inst || !zeichner || !kerzen.value.length) return
    const p = saubereParams('cvd', inst.params)
    const { symbol, interval, markt } = props.panel
    const ivMs = INTERVALL_MS[interval]
    const fremd = boerseVon() !== 'binance' && p.binance
    const quelleTf = interval === '3d' ? '1d' : interval
    const intraTf = p.modus !== 'kerzen' || p.intra === 'aus' ? null
        : p.intra === 'auto' ? intrabarTf('auto', ivMs, INTERVALL_MS, kerzen.value.length)
            : INTERVALL_MS[p.intra] < ivMs ? p.intra : null
    const schluessel = `${symbol}|${markt}|${interval}|${fremd}|${intraTf}`
    if (cvdCache.schluessel !== schluessel) Object.assign(cvdCache, { schluessel, kerzen: null, intra: [] })
    const meins = () => cvdCache.schluessel === schluessel && symbol === props.panel.symbol && interval === props.panel.interval
    const m = markt === 'spot' ? 'spot' : 'futures'
    const lade = (o) => ladeKerzen({ symbol, markt: m, boerse: 'binance', ...o })
    try {
        if (fremd) {
            const neu = cvdCache.kerzen ? await lade({ interval: quelleTf, limit: 5 }) : await lade({ interval: quelleTf, limit: 1000 })
            if (meins()) cvdCache.kerzen = cvdCache.kerzen ? fuegeZusammen(cvdCache.kerzen, neu) : neu
        }
        if (intraTf) {
            if (!cvdCache.intra.length) {
                let liste = await lade({ interval: intraTf, limit: 1500 })
                const ab = kerzen.value[0]?.t ?? 0
                for (let n = 1; n * 1500 < INTRA_BUDGET && liste.length && liste[0].t > ab; n++) {
                    const alt = await lade({ interval: intraTf, limit: 1500, endTime: liste[0].t - 1 })
                    if (!alt.length) break
                    liste = fuegeZusammen(alt, liste)
                }
                if (meins()) cvdCache.intra = liste
            } else {
                const neu = await lade({ interval: intraTf, limit: 200 })
                if (meins()) cvdCache.intra = fuegeZusammen(cvdCache.intra, neu)
            }
        }
        if (!meins()) return
        const quelleMs = INTERVALL_MS[quelleTf]
        const keinTreffer = fremd && cvdCache.kerzen?.length && !quelleJeKerze(kerzen.value, cvdCache.kerzen, { quelleMs, ivMs, interval }).some(Boolean)
        hinweis('cvd', keinTreffer ? t('chart.cvd.zeitenPassenNicht') : null)
    } catch (e) {
        if (!meins()) return
        // Binance nicht als Marktdatenquelle gewählt (S12) oder Symbol dort unbekannt
        hinweis('cvd', fremd ? t('chart.cvd.binanceFehlt') : null)
    }
    zeichner.setzeExtern('cvd', { kerzen: fremd ? cvdCache.kerzen : null, quelleMs: INTERVALL_MS[quelleTf], intra: intraTf ? cvdCache.intra : null, ivMs, interval })
    pruefeOrderflow()
}

/*
 * CVD und Delta-Volumen brauchen das Kaufvolumen der Kerzen — das liefert nur
 * Binance. Ohne steht ein Hinweis, statt eines leeren Fensters ohne Grund
 * (der CVD mit „immer von Binance" holt es sich selbst, siehe ladeCvd).
 */
function pruefeOrderflow() {
    const cvdFremd = (i) => i.typ === 'cvd' && saubereParams('cvd', i.params).binance && cvdCache.kerzen?.length
    const braucht = (props.panel.indikatoren || []).some((i) => i.sichtbar !== false && (i.typ === 'cvd' || i.typ === 'deltaVol') && !cvdFremd(i))
    hinweis('orderflow', braucht && kerzen.value.length && !hatKaufvolumen(kerzen.value) ? t('chart.orderflow.ohneKaufvolumen') : null)
}

/*
 * VWAP Vector: Kerzen höherer Zeiteinheiten (MTF-EMA, Fibonacci) und
 * Intrabar-Kerzen (Candle-POC). Von Binance, wenn als Marktdatenquelle
 * gewählt — Bitunix/Bitget liefern zu wenig Historie für eine EMA 50 auf dem
 * Tag; ohne Binance-Wahl trotzdem von der Vorgabe-Börse (S12), dann mit
 * kürzerer Reichweite der höheren Zeiteinheiten. Intrabar höchstens
 * INTRA_BUDGET Kerzen (Seiten à 1500); ältere Chartkerzen bekommen keinen
 * Candle-POC. „auto" wählt die Auflösung so, dass das Budget reicht.
 */
const vvCache = { schluessel: '', htf: {}, intra: [], fein: [] }
/*
 * Feine Kerzen des Perioden-POC (POC_FEIN): von der Börse des CHARTS — sein
 * Volumen soll das sein, das der Chart zeigt —, POC_FEIN_PERIODEN Perioden
 * zurück, höchstens so weit wie die Chartkerzen. Seitenweise in der Grösse,
 * die die Börse hergibt (Bitunix 200), danach nur die jüngsten nachziehen.
 */
async function ladePocFein(tf, periodeMs, { symbol, markt, boerse, ab }) {
    const proSeite = QUELLEN_MAX[boerse] || 1000
    const bis = Math.max(ab, Date.now() - (POC_FEIN_PERIODEN + 1) * periodeMs)
    let liste = await ladeKerzen({ symbol, markt, interval: tf, limit: proSeite, boerse })
    for (let s = 1; s < 40 && liste.length && liste[0].t > bis; s++) {
        const alt = await ladeKerzen({ symbol, markt, interval: tf, limit: proSeite, boerse, endTime: liste[0].t - 1 })
        if (!alt.length) break
        liste = fuegeZusammen(alt, liste)
    }
    return liste
}
/*
 * Kerzen der höheren Zeiteinheiten für die MTF-Linien des EMA-Indikators
 * (je Zeiteinheit 1000 Kerzen, gemerkt je Symbol/Markt/Zeiteinheit des Charts).
 */
const emaCache = { schluessel: '', htf: {} }
async function ladeEmaMtf() {
    const { symbol, markt, interval } = props.panel
    const ivMs = INTERVALL_MS[interval]
    const tfs = new Set()
    for (const i of (props.panel.indikatoren || []).filter((x) => x.typ === 'ema' && x.sichtbar !== false)) {
        emaMtfQuellen(saubereParams('ema', i.params), ivMs).forEach((tf) => tfs.add(tf))
    }
    const schluessel = `${symbol}|${markt}|${interval}`
    if (emaCache.schluessel !== schluessel) { emaCache.schluessel = schluessel; emaCache.htf = {} }
    const m = markt === 'spot' ? 'spot' : 'futures'
    await Promise.all([...tfs].map(async (tf) => {
        try {
            // Einmal tief laden, danach nur die jüngsten Kerzen nachziehen (der Takt fragt alle paar Minuten)
            const da = emaCache.htf[tf]
            const k = await ladeKerzen({ symbol, markt: m, interval: tf, limit: da?.length ? 5 : 1000 })
            if (emaCache.schluessel === schluessel) emaCache.htf[tf] = da?.length ? fuegeZusammen(da, k) : k
        } catch { /* Linie bleibt leer */ }
    }))
    if (emaCache.schluessel !== schluessel || symbol !== props.panel.symbol || interval !== props.panel.interval) return
    zeichner.setzeExtern('emaMtf', { htf: { ...emaCache.htf } })
}

async function ladeVwapVector() {
    const { symbol, markt, interval } = props.panel
    const ivMs = INTERVALL_MS[interval]
    const instanzen = (props.panel.indikatoren || []).filter((i) => i.typ === 'vwapVector' && i.sichtbar !== false)
    const htf = new Set()
    let intra = null
    let pocFein = null, pocPeriode = null
    for (const i of instanzen) {
        const pp = saubereParams('vwapVector', i.params)
        const q = vwapVectorQuellen(pp, ivMs, INTERVALL_MS, kerzen.value.length)
        q.htf.forEach((tf) => htf.add(tf))
        if (q.intra && (!intra || INTERVALL_MS[q.intra] < INTERVALL_MS[intra])) intra = q.intra
        // Zwei Instanzen mit verschiedener Periode: die erste zählt (selten; die zweite rechnet dann aus den Chartkerzen)
        if (q.pocFein && !pocFein) { pocFein = q.pocFein; pocPeriode = pp.pocPerTf }
    }
    const boerse = boerseVon()
    const schluessel = vwapVectorSchluessel({ symbol, markt, interval, intra, pocFein, pocPeriode, boerse })
    if (vvCache.schluessel !== schluessel) { vvCache.schluessel = schluessel; vvCache.htf = {}; vvCache.intra = []; vvCache.fein = [] }
    // Nur schreiben, solange der Speicher noch zu DIESEM Abruf gehört — ein späte
    // Antwort für das alte Symbol mischte sonst dessen Kerzen in den neuen Bestand.
    const nochMeins = () => vvCache.schluessel === schluessel
    const m = markt === 'spot' ? 'spot' : 'futures'
    await Promise.all([...htf].map(async (tf) => {
        try {
            const k = await ladeKerzen({ symbol, markt: m, interval: tf, limit: 1000 })
            if (nochMeins()) vvCache.htf[tf] = k
        } catch { /* Modul bleibt leer */ }
    }))
    if (intra) {
        try {
            if (!vvCache.intra.length) {
                // Nur so weit zurück, wie Chartkerzen da sind.
                let liste = await ladeKerzen({ symbol, markt: m, interval: intra, limit: 1500 })
                const ab = kerzen.value[0]?.t ?? 0
                for (let s = 1; s * 1500 < INTRA_BUDGET && liste.length && liste[0].t > ab; s++) {
                    const alt = await ladeKerzen({ symbol, markt: m, interval: intra, limit: 1500, endTime: liste[0].t - 1 })
                    if (!alt.length) break
                    liste = fuegeZusammen(alt, liste)
                }
                if (nochMeins()) vvCache.intra = liste
            } else {
                const neu = await ladeKerzen({ symbol, markt: m, interval: intra, limit: 200 })
                if (nochMeins()) vvCache.intra = fuegeZusammen(vvCache.intra, neu)
            }
        } catch { /* ohne Intrabar-Daten kein Candle-POC */ }
    }
    if (pocFein) {
        try {
            if (!vvCache.fein.length) {
                const liste = await ladePocFein(pocFein, VV_TF_MS[pocPeriode] || 86_400_000, { symbol, markt: m, boerse, ab: kerzen.value[0]?.t ?? 0 })
                if (nochMeins()) vvCache.fein = liste
            } else {
                const neu = await ladeKerzen({ symbol, markt: m, interval: pocFein, limit: Math.min(200, QUELLEN_MAX[boerse] || 200), boerse })
                if (nochMeins()) vvCache.fein = fuegeZusammen(vvCache.fein, neu)
            }
        } catch { /* ohne feine Kerzen rechnet der Perioden-POC aus den Chartkerzen */ }
    }
    if (!nochMeins() || symbol !== props.panel.symbol || interval !== props.panel.interval) return
    zeichner.setzeExtern('vwapVector', { htf: { ...vvCache.htf }, intra: intra ? vvCache.intra : [], pocFein: pocFein ? vvCache.fein : null, pocPeriode, ivMs })
}

/** Ein Takt, verschiedene Abstände: Wände 10 s, Liquidationen 30 s, Momentum 60 s, Hebel 2 min, OI 5 min, Funding 10 min. */
function marktTick() {
    // Im Hintergrund-Tab nichts holen — vier Panels fragten dort weiter alle 10 s Orderbuch,
    // Liquidationen und Momentum ab, für ein Bild, das niemand sieht. Beim Zurückkommen
    // holt `sichtbarkeitGeaendert` alles einmal frisch.
    if (document.hidden) return
    const n = marktZaehler++
    ladeWaende()
    if (n % 6 === 0) ladeBuchkarte()
    if (n % 3 === 0) ladeLiquidationen()
    if (n % 2 === 0) ladeExtern(['footprint', 'cvd'])
    if (n % 6 === 0) ladeExtern(['momentum', 'vwapVector', 'emaMtf', 'signale_lsob', 'signale_ema_touch'])
    if (n % 12 === 0) ladeHebelzonen()
    if (n % 30 === 0) ladeExtern(['oi'])
    if (n % 60 === 0) ladeExtern(['funding'])
}

function marktNeu() {
    marktZaehler = 0
    marktHinweise.value = {}
    aktienNeu()
    clearInterval(marktTakt)
    clearTimeout(marktNeuUhr)
    marktTick()
    marktTakt = setInterval(marktTick, 10_000)
}

// ── Journal und offene Positionen ────────────────────────────────────────
// Krypto-Ebenen (Liquidationen, Hebelzonen) ruhen bei einem Aktien-Future — auch wenn der Schalter
// des Panels von einem Coin her noch «an» steht; die Kopfleiste bietet ihn dort nicht an.
const overlayAn = (name) => overlayAnFuer(props.panel, name) && !(istNurKrypto(name) && aktie.value)

// ── Aktien-Futures: Börsensitzungen und Quartalszahlen ───────────────────
/*
 * Im Chart-Arbeitsplatz und in den Strategie-Charts (dort ohne Schalter, beide
 * Ebenen an) — und nur, wenn das Symbol ein Aktien-Future ist
 * (`aktienKontext.js` fragt im Krypto-Markt gar nicht erst). Bei einem Coin
 * entsteht die Ebene nie — der Chart ist dann derselbe wie vor den Aktien.
 * Unbekannte Termine zeichnen nichts; der Grund steht in der Legende.
 */
const aktie = computed(() => aktieVon(props.panel))
function aktienNeu() {
    const a = aktie.value
    if (!a || !chart.value || !kerzenSerie.value) {
        aktienEbene?.abbauen()
        aktienEbene = null
        zahlenTermine.value = null
        zahlenKarte.value = null
        if (marktHinweise.value.zahlen) hinweis('zahlen', null)
        return
    }
    if (!aktienEbene) {
        aktienEbene = new AktienEbene({
            chart: chart.value, serie: kerzenSerie.value,
            farben: {
                rand: farbe('--accent', '#1fd6c4'), nacht: farbe('--muted', '#8ea5af'), zu: farbe('--muted', '#8ea5af'),
                zahlen: farbe('--warn', '#d8a33a'), grund: farbe('--panel', '#0c1216'),
            },
            texte: {
                zahlen: t('chart.aktien.zahlen'), heute: t('chart.aktien.zahlenHeute'), morgen: t('chart.aktien.zahlenMorgen'),
                inTagen: (n) => t('chart.aktien.zahlenInTagen', { n }), voraussichtlich: t('chart.aktien.voraussichtlich'),
            },
        })
        aktienEbene.setzeKerzen(kerzen.value, INTERVALL_MS[props.panel.interval])
    }
    aktienEbene.setzeSitzungen(overlayAn('sitzungen'))
    const zahlenAn = overlayAn('zahlen')
    aktienEbene.setzeTermine(zahlenAn ? a.termine : null)
    zahlenTermine.value = zahlenAn ? a.termine || null : null
    if (!zahlenTermine.value) zahlenKarte.value = null
    const grund = zahlenAn ? termineGrundSchluessel(a) : null
    if (grund || marktHinweise.value.zahlen) hinweis('zahlen', grund ? t('chart.aktien.termineUnbekannt', { grund: t(grund) }) : null)
}

/*
 * Karte zu einem Zahlentermin: Klick (oder Tipp) auf sein Schild bzw. den Fuss
 * seiner Linie. Mit gewähltem Zeichenwerkzeug kommt der Klick gar nicht hier an
 * (`subscribeClick` oben) — das Werkzeug geht vor. Für Tastatur und
 * Screenreader stehen dieselben Termine als Knöpfe im Panel (`zahlenTasten`),
 * sichtbar erst mit Fokus. Zu: ×, Escape, Klick daneben, Symbolwechsel.
 */
const zahlenTermine = ref(null)        // was die Ebene gerade zeichnet (null = Schalter aus oder unbekannt)
const zahlenKarte = ref(null)          // { marke, x, y } im Panel
let zahlenZu = { zeit: 0, wann: 0 }    // eben geschlossen — derselbe Klick soll sie nicht gleich wieder öffnen
let zahlenRueckFokus = null            // Knopf, von dem die Tastatur kam — dorthin geht der Fokus beim Schliessen zurück
// Erst hier, nach den Deklarationen: der Beobachter läuft sofort und schliesst die Karte beim Symbolwechsel.
watch(() => [props.panel.symbol, props.panel.markt], () => { zahlenKarte.value = null; ladeAktienKontext(props.panel.symbol) }, { immediate: true })
const zahlenListe = computed(() => (zahlenTermine.value ? zahlenMarken(zahlenTermine.value) : []))
function oeffneZahlen(marke, x, y) {
    if (zahlenZu.zeit === marke.zeit && Date.now() - zahlenZu.wann < 400) return
    kontext.value = null
    zahlenRueckFokus = null
    zahlenKarte.value = { marke, x, y }
}
function schliesseZahlen(wie) {
    if (zahlenKarte.value) zahlenZu = { zeit: zahlenKarte.value.marke.zeit, wann: Date.now() }
    zahlenKarte.value = null
    // Mit × oder Escape geschlossen: zurück zum Knopf. Nach einem Klick daneben bleibt der Fokus, wo der Klick ihn hinlegt.
    if (wie !== 'daneben') zahlenRueckFokus?.focus?.()
    zahlenRueckFokus = null
}
/** Von der Tastatur: die Karte steht dann über der Linie des Termins (oder in der Mitte, wenn sie nicht im Bild ist). */
function oeffneZahlenPerTaste(marke, e) {
    const el = huelle.value
    const breite = el?.clientWidth || 600
    let achseUnten = 0
    try { achseUnten = chart.value.timeScale().height() } catch { /* ohne Zeitachse */ }
    const linie = aktienEbene?.marken().find((m) => m.zeit === marke.zeit)?.xLinie
    const x = linie != null && linie >= 0 && linie <= breite ? linie : breite / 2
    zahlenZu = { zeit: 0, wann: 0 }
    oeffneZahlen(marke, x, (el?.clientHeight || 400) - achseUnten - 12)
    zahlenRueckFokus = e?.currentTarget || null
}
const zahlenKarteInfo = computed(() => {
    const k = zahlenKarte.value
    const a = aktie.value
    if (!k || !a) return null
    const breite = huelle.value?.clientWidth || 600
    const hoehe = huelle.value?.clientHeight || 400
    return {
        marke: k.marke, aktie: a,
        // Die Schilder stehen am unteren Rand: die Karte wächst vom Klick nach oben.
        stil: { left: Math.max(8, Math.min(k.x - 20, breite - 278)) + 'px', bottom: Math.max(8, hoehe - k.y + 14) + 'px' },
        ziel: researchAdresse(researchZiel({ symbol: props.panel.symbol, aktie: a }, appEinstellungen.value)),
    }
})
const zahlenDatum = (ms) => dayjs(ms).tz(tradeZeitzone.value || dayjs.tz.guess()).format('DD.MM.YYYY')
// Der Aktien-Kontext kommt nach dem Symbol: dann auch die Krypto-Ebenen neu bewerten (sie ruhen bei Aktien).
watch(aktie, () => { aktienNeu(); ladeLiquidationen(); ladeHebelzonen() })

/** Journal für den geladenen Zeitraum holen — entprellt, weil Nachladen und Live-Neuaufbau kurz hintereinander kommen.
 *  Die Strategie-Schicht ist seit 31.10.2026 aus dem Chart (sie gehört auf die Strategien-Seite). */
function planeJournal() {
    clearTimeout(journalUhr)
    journalUhr = setTimeout(() => { ladeJournal() }, 300)
}

// ── Alarme ───────────────────────────────────────────────────────────────
let alarmPreisLinien = []
const kontext = ref(null)              // { x, y, preis } — Rechtsklick-Menü

function zeichneAlarmLinien() {
    const serie = kerzenSerie.value
    if (!serie) return
    for (const l of alarmPreisLinien) { try { serie.removePriceLine(l.linie) } catch { /* weg */ } }
    alarmPreisLinien = props.alarmLinien.map((a) => ({
        id: a.id,
        linie: serie.createPriceLine({
            price: a.bedingung.preis, color: '#ff9800', lineWidth: 1, lineStyle: LineStyle.SparseDotted,
            axisLabelVisible: true, title: a.bedingung.gesperrt ? '🔒⏰' : '⏰',
        }),
    }))
    ebene?.setzeAlarme(props.alarmLinien.map((a) => ({ id: a.id, preis: a.bedingung.preis, gesperrt: !!a.bedingung.gesperrt })))
}

/*
 * Menü einer angetippten Preis-Alarmlinie: sperren/entsperren (gesperrt lässt
 * sie sich nicht mehr ziehen), bearbeiten, löschen. Ziehen braucht kein Menü:
 * die Linie im Chart oder an der Preisskala greifen und schieben.
 */
const alarmMenue = ref(null)          // { id, x, y }
const alarmMenueInfo = computed(() => {
    const m = alarmMenue.value
    const a = m && props.alarmLinien.find((x) => x.id === m.id)
    if (!a) return null
    const breite = huelle.value?.clientWidth || 600
    return { a, links: Math.max(4, Math.min(m.x + 10, breite - 220)), oben: Math.max(4, m.y + 10) }
})
function alarmMenueAktion(was) {
    const info = alarmMenueInfo.value
    alarmMenue.value = null
    if (!info) return
    if (was === 'sperren') emit('alarmAendern', { id: info.a.id, bedingung: { ...info.a.bedingung, gesperrt: !info.a.bedingung.gesperrt } })
    else if (was === 'loeschen') {
        const preis = kerzenSerie.value?.priceFormatter().format(info.a.bedingung.preis) ?? info.a.bedingung.preis
        if (window.confirm(t('chart.alarm.loeschenFrage', { was: `${info.a.symbol} ⏰ ${preis}` }))) emit('alarmAendern', { id: info.a.id, loeschen: true })
    }
    else emit('alarmBearbeiten', info.a)
}
watch(() => props.alarmLinien, zeichneAlarmLinien, { deep: true })

/** Zeichnungen, auf die ein Linien- oder Zonenalarm passt (wie `LINIEN_TYPEN`/`ZONEN_TYPEN` in `server/chart-alarme.js`). */
const ALARM_TYPEN = ['horizontale', 'strahlH', 'trendlinie', 'strahl', 'rechteck', 'kanal', 'volprofil']

/**
 * Zeichnung für den Alarm-Dialog. Beim Volumenprofil kommen POC/VAH/VAL mit,
 * so wie DIESES Panel sie aus seinen Kerzen rechnet — der Server hätte andere
 * Kerzen (Zeiteinheit, Börse) und damit ein anderes Profil.
 */
function fuerAlarm(z) {
    if (z?.typ !== 'volprofil' || !ebene) return z
    const vp = ebene.profilFuer(z.punkte, stilFuer(z))
    return vp ? { ...z, profil: { poc: vp.poc, vah: vp.vah, val: vp.val } } : z
}

function rechtsklick(e) {
    if (props.ansicht) return
    const r = huelle.value.getBoundingClientRect()
    const y = e.clientY - r.top
    const hoehe = chart.value?.panes()[0]?.getHeight() ?? r.height
    if (y < 0) return
    if (y > hoehe) {
        // Unter dem Kurs: im Fenster des Momentum Radar einen Momentum-Alarm anbieten,
        // im RSI- oder MACD-Fenster einen Indikator-Alarm (Zone, Kreuz, Divergenz).
        const f = fensterBei(y)
        if (!f) return
        e.preventDefault()
        const ort = { x: Math.max(4, Math.min(e.clientX - r.left, r.width - 230)), y: Math.max(4, Math.min(y, r.height - 150)) }
        if (f.typ === 'momentum') kontext.value = { ...ort, momentum: true }
        else if (INDIKATOR_ALARME[f.typ]) kontext.value = { ...ort, indikator: { typ: f.typ, id: f.id } }
        return
    }
    const preis = kerzenSerie.value?.coordinateToPrice(y)
    if (preis == null) return
    e.preventDefault()
    // Am rechten oder unteren Rand nach innen klappen — das Panel schneidet
    // über seinen Rand hinausragende Teile ab.
    const x = Math.min(e.clientX - r.left, r.width - 190)
    const yMenue = Math.min(y, r.height - 362)
    // Liegt eine Zeichnung unter dem Zeiger? Dann kann man sie hier sperren/entsperren
    // und — für Linien und Zonen — einen Alarm auf sie legen.
    let zeichnung = null
    try {
        const l = ebene?.lokal(e)
        // Auch die Beschriftung und die nach rechts verlängerten Linien eines Volumenprofils (POC/VAH/VAL)
        // zählen — sie liegen ausserhalb des Profil-Bereichs, den der Treffer-Test prüft.
        // `schildTreffer` liefert die Zeichnung selbst, `trefferTest` {z, anker} — beides auf {z} bringen
        const tr = l?.innen && l.key === null ? ebene.imFenster(null, () => {
            const sz = ebene.trefferTest(l.x, l.y) ? null : ebene.schildTreffer(l.x, l.y)
            return ebene.trefferTest(l.x, l.y) || (sz && !sz.ki ? { z: sz } : null)
        }) : null
        if (tr?.z) zeichnung = { id: tr.z.id, gesperrt: !!tr.z.gesperrt, alarm: ALARM_TYPEN.includes(tr.z.typ), z: tr.z }
    } catch { /* ohne Treffer */ }
    // Zeit unter dem Zeiger (für „Position hier"); rechts der Daten null → letzte Kerze
    const zeitT = chart.value?.timeScale().coordinateToTime(e.clientX - r.left)
    const zeit = zeitT != null ? vonLwc(zeitT) : null
    // Liegt eine LSOB-Box unter dem Zeiger? Dann bietet das Menü einen Alarm auf genau diese Box an.
    const lsob = zeichner?.lsobBoxBei(zeit, preis) || null
    // Liegt eine Linie des VWAP Vector darunter (Candle POC, POC D, D-Open, Fib)? Dann Alarm genau auf ihrem Preis.
    const niveau = zeichner?.niveauBei(e.clientX - r.left, y) || null
    // Kursfenster-Indikatoren mit eigenem Alarm (Trendwächter, Profilverschiebung, Zonenradar), die gerade sichtbar sind
    const kursAlarme = (props.panel.indikatoren || []).filter((x) => x.sichtbar !== false && KURS_ALARME[x.typ])
        .flatMap((x) => KURS_ALARME[x.typ].map((e) => ({ typ: x.typ, id: x.id, ereignis: e })))
    kontext.value = { x: Math.max(4, x), y: Math.max(4, yMenue), preis, zeichnung, zeit, lsob, niveau, kursAlarme }
}

/** Indikatoren mit eigenem Alarm im Rechtsklick ihres Fensters, und welche Ereignisse sie anbieten. */
const INDIKATOR_ALARME = { rsi: ['zone', 'divergenz'], macd: ['kreuz', 'null', 'divergenz'] }
/** Dasselbe für Indikatoren im Kursfenster: ihr Alarm steht im Rechtsklick des Kurses. */
const KURS_ALARME = { trendwaechter: ['wechsel'], profilverschiebung: ['signal'], zonenradar: ['luecke', 'block', 'griff'] }

/** In welchem Indikator-Fenster liegt y (px im Panel)? { typ, id } oder null. */
function fensterBei(y) {
    const panes = chart.value?.panes() || []
    for (const f of zeichner?.fensterTitel() || []) {
        if (f.typ !== 'momentum' && !INDIKATOR_ALARME[f.typ]) continue
        const fenster = panes.find((_, i) => panes.slice(0, i).reduce((s, q) => s + q.getHeight() + 1, 0) === f.oben)
        if (fenster && y >= f.oben && y < f.oben + fenster.getHeight()) return { typ: f.typ, id: f.id }
    }
    return null
}

/** Rechtsklick „Bot-Vorlage hier": eine gespeicherte Bot-Vorlage an diesen Preis setzen (Start-Dialog in Chart.vue). */
function botHier() {
    if (kontext.value) emit('botHier', Number(kontext.value.preis.toFixed(preisStellen.value)))
    kontext.value = null
}

function alarmHier() {
    if (kontext.value) emit('alarmBeiPreis', Number(kontext.value.preis.toFixed(preisStellen.value)))
    kontext.value = null
}

/** Rechtsklick auf eine Indikator-Linie: Preisalarm auf ihrem Niveau, ihr Name als Notiz. */
function alarmAnNiveau() {
    const n = kontext.value?.niveau
    if (n) emit('alarmBeiPreis', Number(n.preis.toFixed(preisStellen.value)), n.name)
    kontext.value = null
}

/**
 * Rechtsklick „Long/Short hier": Einstieg am geklickten Preis und an der
 * geklickten Kerze (rechts der Daten: die letzte), Stop 1 ATR(14) dahinter
 * (ohne genug Kerzen 1 %), Ziel bei 2 R, 20 Kerzen breit. Danach ist sie ausgewählt — Stop/Ziel ziehen, Grösse unten
 * im Rechner eingeben.
 */
function positionHier(richtung) {
    if (!kontext.value) return
    const liste = kerzen.value
    const k = liste[liste.length - 1]
    const e = kontext.value.preis
    const t0 = kontext.value.zeit != null && kontext.value.zeit <= k?.t ? kontext.value.zeit : k?.t
    kontext.value = null
    if (!k || !(e > 0)) return
    const a = atr(liste.slice(-200), 14)
    const abstand = Number.isFinite(a?.[a.length - 1]) && a[a.length - 1] > 0 ? a[a.length - 1] : e * 0.01
    const vz = richtung === 'long' ? 1 : -1
    const iv = INTERVALL_MS[props.panel.interval] || 60_000
    const ende = t0 + 20 * iv
    const rund = (p) => Number(p.toFixed(preisStellen.value))
    zeichnungNeu({ typ: 'position', punkte: [{ t: t0, p: rund(e) }, { t: ende, p: rund(e + vz * 2 * abstand) }, { t: ende, p: rund(e - vz * abstand) }] })
}

const mmr = ref(0.004)
/** Wartungsmarge des Symbols für den Positionsrechner (Liq-Preis); ohne Antwort die Vorgabe. */
async function ladeMmr() {
    const symbol = props.panel.symbol
    try {
        const { data } = await axios.get('/api/margin-rate', { params: { symbol } })
        if (symbol !== props.panel.symbol) return
        mmr.value = Number(data?.mmr) > 0 ? Number(data.mmr) : 0.004
    } catch { mmr.value = 0.004 }
    ebene?.setzeMmr(mmr.value)
}
watch(() => props.panel.symbol, ladeMmr)

function zeichnungHier(typ) {
    if (!kontext.value) return
    const k = kerzen.value[kerzen.value.length - 1]
    if (k) zeichnungNeu({ typ, punkte: [{ t: k.t, p: kontext.value.preis }] })
    kontext.value = null
}

async function ladeJournal() {
    if (!journalEbene) return
    if (!overlayAn('journal') || !kerzen.value.length) {
        journalEbene.setzeTrades([])
        journalInfo.value = null
        return
    }
    const nr = ladeNummer
    try {
        const { data } = await axios.get('/api/chart/journal', {
            params: { symbol: props.panel.symbol, von: kerzen.value[0].t, bis: Date.now() + (INTERVALL_MS[props.panel.interval] || 0) },
        })
        if (nr !== ladeNummer) return
        journalEbene.setzeTrades(data.trades)
        journalInfo.value = { anzahl: data.trades.length, gekappt: data.gekappt }
        if (gewaehlterTrade.value) gewaehlterTrade.value = data.trades.find((x) => x.id === gewaehlterTrade.value.id) || null
    } catch {
        // Journal ist Beiwerk — ohne Antwort bleibt der Chart, wie er ist.
    }
}

function entfernePositionsLinien() {
    for (const l of positionsLinien) {
        try { kerzenSerie.value?.removePriceLine(l.linie) } catch { /* Serie schon weg */ }
    }
    positionsLinien = []
}

// Während des KI-Fotos (`bildschirmfoto({ ohneKontowerte })`) nur die Richtung im Titel.
let fotoModus = false
function positionsTitel(pos, kurs) {
    return positionsTitelFuer(pos, kurs, { foto: fotoModus })
}

async function ladePositionen() {
    if (!kerzenSerie.value) return
    const symbol = props.panel.symbol
    // Im Reiter „Offene Trades" einzeln ausgeblendete Positionen weglassen.
    const liste = overlayAn('positionen') ? (await ladeOffenePositionen(symbol)).filter((p) => !positionenAus.value.has(String(p.id))) : []
    if (symbol !== props.panel.symbol || !kerzenSerie.value) return
    positionen = liste
    journalEbene?.setzeOffene(liste)
    entfernePositionsLinien()
    const kurs = kerzen.value[kerzen.value.length - 1]?.c
    for (const pos of liste) {
        // Einstieg, SL und TP zeichnet die Journal-Ebene als Box ab dem Einstieg —
        // hier nur noch ihre Schilder an der Achse, keine Linie über den ganzen Chart.
        // Die Liquidation bleibt als Linie: sie ist keine Grenze der Box.
        const linie = (preis, farbe, titel, art, stil = LineStyle.Solid) => {
            if (!preis) return
            positionsLinien.push({
                art, pos,
                linie: kerzenSerie.value.createPriceLine({ price: preis, color: farbe, lineWidth: 1, lineStyle: stil, axisLabelVisible: true, title: titel, lineVisible: art === 'liq' }),
            })
        }
        linie(pos.einstieg, pos.richtung === 'long' ? '#26a69a' : '#ff6960', positionsTitel(pos, kurs), 'einstieg', LineStyle.Solid)
        linie(pos.sl, '#ff6960', 'SL', 'sl', LineStyle.Dashed)
        linie(pos.tp, '#26a69a', 'TP', 'tp', LineStyle.Dashed)
        linie(pos.liq, '#ff9800', 'Liq', 'liq', LineStyle.Dotted)
    }
}

/** Live-P&L im Titel der Einstiegslinie nachführen. */
function aktualisierePositionsTitel() {
    const kurs = kerzen.value[kerzen.value.length - 1]?.c
    for (const l of positionsLinien) {
        if (l.art === 'einstieg') l.linie.applyOptions({ title: positionsTitel(l.pos, kurs) })
    }
}

function starteTakte() {
    clearInterval(journalTakt)
    clearInterval(positionsTakt)
    // Neue Trades kommen über den Import ins Journal; alle zwei Minuten reicht.
    journalTakt = setInterval(() => { if (!document.hidden) ladeJournal() }, 120_000)
    positionsTakt = setInterval(() => { if (!document.hidden) ladePositionen() }, 15_000)
    ladePositionen()
}

let warVersteckt = false
function sichtbarkeitGeaendert() {
    if (document.hidden) { warVersteckt = true; return }
    if (!warVersteckt) return
    warVersteckt = false
    ladePositionen()
    marktNeu()
}

watch(positionenAus, () => ladePositionen())
watch(() => props.panel.overlays, () => { ladeJournal(); ladePositionen(); marktNeu() }, { deep: true })
watch(() => benoetigteQuellen(props.panel.indikatoren).join(), () => ladeExtern())
// LSOB/GUSS: geänderte Strategie-Einstellungen → Signale neu rechnen lassen
watch(() => JSON.stringify((props.panel.indikatoren || []).filter((i) => INDIKATOREN[i.typ]?.zeichner === 'signale').map((i) => [i.typ, strategieParams(i.typ, i.params)])),
    () => ladeExtern(['signale_lsob', 'signale_ema_touch']))
// VWAP Vector: andere Zeiteinheiten (MTF-EMA, Fib, Intrabar) brauchen neue Kerzen.
watch(() => JSON.stringify((props.panel.indikatoren || []).filter((i) => i.typ === 'vwapVector').map((i) => [i.sichtbar, i.params])),
    () => ladeExtern(['vwapVector']))
watch(() => JSON.stringify((props.panel.indikatoren || []).filter((i) => i.typ === 'ema').map((i) => [i.sichtbar, i.params])),
    () => ladeExtern(['emaMtf']))
// Footprint: andere Stufe → neu bündeln lassen; CVD/Delta an- oder abgeschaltet → Hinweis prüfen
watch(() => JSON.stringify((props.panel.indikatoren || []).filter((i) => i.typ === 'footprint').map((i) => [i.sichtbar, i.params?.stufeArt, i.params?.ticks])),
    () => { footprintVon = Infinity; ladeExtern(['footprint']) })
watch(() => (props.panel.indikatoren || []).filter((i) => i.typ === 'cvd' || i.typ === 'deltaVol').map((i) => i.sichtbar).join(), pruefeOrderflow)
// CVD: andere Quelle, Darstellung oder Intrabar-Auflösung → Binance-/Intrabar-Kerzen neu
watch(() => JSON.stringify((props.panel.indikatoren || []).filter((i) => i.typ === 'cvd').map((i) => [i.sichtbar, i.params?.binance, i.params?.modus, i.params?.intra])),
    () => { cvdCache.schluessel = ''; ladeExtern(['cvd']) })
watch(() => props.panel.symbol, () => {
    gewaehlterTrade.value = null
    entfernePositionsLinien()
    ladePositionen()
})
watch(() => [props.panel.interval, props.panel.symbol, props.panel.markt], () => { zeigeKi() })
let marktNeuUhr = null
watch(() => [props.panel.symbol, props.panel.interval, props.panel.markt], () => {
    marktEbene?.setzeLiquidationen([])
    marktEbene?.setzeZonen(null)
    marktEbene?.setzeWaende(null)
    buchEbene?.setzeDaten(null)
    buchCache = null
    // OI, Funding, Momentum, VWAP-Vector-Kerzen gehören zum ALTEN Symbol. Ohne
    // Leeren rechneten die neuen Kerzen damit — und schlug der neue Abruf fehl,
    // stand BTC-OI dauerhaft unter einem anderen Coin.
    zeichner?.leereExtern()
    // Kurz warten, bis die neuen Kerzen da sind — Liquidationen und
    // Datenfenster richten sich nach deren Zeitraum. Uhr merken: wird das Panel
    // vorher abgebaut, legte marktNeu sonst einen Takt an, den niemand löscht.
    clearTimeout(marktNeuUhr)
    marktNeuUhr = setTimeout(marktNeu, 1500)
})

function schliesseTrade() {
    gewaehlterTrade.value = null
    journalEbene?.hebeHervor(null)
}

// ── Zeichnungen ──────────────────────────────────────────────────────────
const alleZeichnungen = computed(() => zeichnungenVon(props.panel.symbol).value)

// Kontostand der Börse für das Risiko in % — nur abgefragt, wenn eine Position mit Rechner da ist
const mitRechner = computed(() => alleZeichnungen.value.some((z) => z.typ === 'position' && z.stil?.rechner))
watch(mitRechner, (ja) => { if (ja) ladeBoersenKonto() }, { immediate: true })
watch(boersenKonto, (k) => ebene?.setzeKonto(k?.wert || 0))
const sichtbareZeichnungen = computed(() => (props.zeichnungenVersteckt ? [] : alleZeichnungen.value.filter((z) =>
    !z.versteckt && (!Array.isArray(z.sichtbarAuf) || !z.sichtbarAuf.length || z.sichtbarAuf.includes(props.panel.interval)))
    // In der Ansicht nur zum Ansehen: gesperrt lässt sich nichts verschieben.
    .map((z) => (props.ansicht ? { ...z, gesperrt: true } : z))))
const ausgewaehlt = computed(() => sichtbareZeichnungen.value.find((z) => z.id === auswahlId.value) || null)

watch(sichtbareZeichnungen, (l) => ebene?.setzeZeichnungen(l))
watch(() => props.werkzeug, (w) => { ebene?.setzeWerkzeug(w); if (w) auswahlId.value = null })
watch(() => props.magnet, (m) => ebene?.setzeMagnet(m))
watch(fadenkreuzTouch, (an) => ebene?.setzeFadenkreuz(an, istTouchGeraet()))
watch(() => props.panel.symbol, () => { auswahlId.value = null; ebene?.setzeAuswahl(null) })

// Entf, während die neue Zeichnung noch gespeichert wird (sie ist erst danach ausgewählt):
// der Wunsch wird gemerkt und nach dem Speichern ausgeführt, statt still verloren zu gehen
let anlegenLaeuft = 0
let loeschenNachAnlegen = false
async function zeichnungNeu({ typ, punkte, stil: vorgabeStil = {} }) {
    // Mit dem zuletzt benutzten Stil dieses Werkzeugs starten, nicht mit den Werksfarben.
    let stil = { ...letzterStil(typ), ...vorgabeStil }
    // Positionen rechnen immer mit (Menge, Marge, Liq) — mit den zuletzt benutzten Eingaben
    if (typ === 'position' && !stil.rechner) stil = { ...stil, rechner: { ...RECHNER_VORGABE } }
    if (typ === 'text') {
        const text = window.prompt(t('chart.textEingeben'), '')
        if (!text) return
        stil = { ...stil, text: text.slice(0, 200) }
    }
    anlegenLaeuft++
    loeschenNachAnlegen = false
    let z
    try { z = await legeAn({ symbol: props.panel.symbol, typ, punkte, stil, sichtbarAuf: null, gesperrt: false, versteckt: false }) } finally { anlegenLaeuft-- }
    if (z && loeschenNachAnlegen) { loeschenNachAnlegen = false; loesche(props.panel.symbol, z.id); return }
    if (z) { auswahlId.value = z.id; ebene?.setzeAuswahl(z.id) }
    // Neue Position: gleich den Rechner öffnen — Grösse/Verlust und Hebel gehören zum Anlegen
    if (z && typ === 'position') oeffneRechner(z.id)
}

/*
 * Positionsrechner: steht unter der Stil-Leiste (oben rechts), offen nach dem
 * Anlegen, auf Doppelklick und über den Rechner-Knopf der Stil-Leiste (am Handy
 * der einzige Weg — ein Doppeltipp kommt dort nicht an), zu mit ×, Esc, dem
 * Knopf oder wenn eine andere Zeichnung gewählt wird.
 */
const rechnerFenster = ref(null)     // { id }
// Punkte der Zeichnung, die gerade gezogen wird — der Rechner rechnet damit, bevor gespeichert ist
const ziehPunkte = shallowRef(null)  // { id, punkte }
const rechnerZeichnung = computed(() => {
    const z = ausgewaehlt.value
    return z && ziehPunkte.value?.id === z.id ? { ...z, punkte: ziehPunkte.value.punkte } : z
})
function oeffneRechner(id) {
    const z = alleZeichnungen.value.find((x) => x.id === id)
    if (!z || z.typ !== 'position') return
    if (!z.stil?.rechner) aendere(props.panel.symbol, id, { stil: { ...(z.stil || {}), rechner: { ...(letzterStil('position').rechner || RECHNER_VORGABE) } } })
    rechnerFenster.value = { id }
}
watch(auswahlId, (id) => { if (rechnerFenster.value && rechnerFenster.value.id !== id) rechnerFenster.value = null })

// Beschriftung bearbeiten (Text-Knopf der Stil-Leiste oder Doppelklick): das Feld `TextStil`
// unter der Stil-Leiste, mit Grösse und Lage — kein Browser-Dialog mehr.
const textOffen = ref(null)       // id der Zeichnung, deren Textfeld offen ist
function textBearbeiten(id) {
    auswahlId.value = id
    ebene?.setzeAuswahl(id)
    textOffen.value = id
}
watch(auswahlId, (id) => { if (textOffen.value && textOffen.value !== id) textOffen.value = null })

// `id` sagt die Stil-Leiste/TextStil/Rechner selbst mit: ein verzögertes Speichern (Text nach 300 ms,
// Deckkraft nach 150 ms) kam sonst nach einem Auswahlwechsel bei der NEU ausgewählten Zeichnung an.
function aendereAuswahl(patch, id = auswahlId.value) {
    const z = alleZeichnungen.value.find((q) => q.id === id)
    if (!z) return
    if (patch.stil) merkeStil(z.typ, patch.stil)
    aendere(props.panel.symbol, z.id, patch)
    if (patch.versteckt && auswahlId.value === z.id) { auswahlId.value = null; ebene?.setzeAuswahl(null) }
}

// Entf-Taste: gesperrte bleiben (Schutz vor Versehen). Der Mülleimer der Stil-Leiste ist ein bewusster
// Klick und löscht auch gesperrte — wie der Mülleimer in der Zeichnungsliste (vorher tat er stumm nichts).
function loescheAuswahl(auchGesperrt = false) {
    if (!ausgewaehlt.value && anlegenLaeuft > 0) { loeschenNachAnlegen = true; return true }
    if (!ausgewaehlt.value || (ausgewaehlt.value.gesperrt && auchGesperrt !== true)) return false
    loesche(props.panel.symbol, ausgewaehlt.value.id)
    auswahlId.value = null
    ebene?.setzeAuswahl(null)
    return true
}

/** Escape: laufende Zeichnung oder Messung verwerfen, sonst Auswahl lösen. */
function abbrechen() {
    if (zahlenKarte.value) { schliesseZahlen('taste'); return true }
    if (kiWahl.value) { kiWahl.value = null; return true }
    if (alarmMenue.value) { alarmMenue.value = null; return true }
    if (ebene?.abbrechen()) return true
    if (auswahlId.value != null) { auswahlId.value = null; ebene?.setzeAuswahl(null); return true }
    return false
}

/** KI-Vorschläge gestrichelt einblenden (oder mit null entfernen) — nur auf dem Chart, für den die Analyse gilt. */
function setzeKiVorschau(analyse) {
    if (props.ansicht) { ebene?.setzeTemporaer([]); return }
    const passt = analyse && analyse.symbol === props.panel.symbol && analyse.interval === props.panel.interval
        && (analyse.markt === 'spot') === (props.panel.markt === 'spot')
    ebene?.setzeTemporaer(passt ? kiVorschau(analyse, { profilStil: letzterStil('volprofil') }) : [])
    if (!passt) kiWahl.value = null
}
/*
 * Die Vorschau kommt aus dem Speicher `stores/chartKi.js` — derselbe Stand wie im
 * KI-Reiter. Übernommenes und Verworfenes fällt dort heraus, „Vorschau erledigt"
 * leert sie. Ein Klick auf eine gestrichelte Linie öffnet `kiWahl`.
 */
const zeigeKi = () => setzeKiVorschau(kiVorschauDaten.value)
watch(kiVorschauDaten, zeigeKi)
const kiWahl = ref(null)         // { schluessel, x, y } — angeklickter Vorschlag
const kiWahlInfo = computed(() => {
    const w = kiWahl.value
    const v = w && kiVorschlag(w.schluessel)
    if (!v) return null
    const breite = huelle.value?.clientWidth || 600
    return {
        text: v.profil ? t('chart.ki.profil') : `${v.eintrag.label || ''}${v.eintrag.id ? ` (${v.eintrag.id})` : v.eintrag.ids?.length ? ` (${v.eintrag.ids.join('+')})` : ''}`,
        links: Math.max(4, Math.min(w.x + 10, breite - 230)), oben: Math.max(4, w.y + 10),
    }
})
watch(kiVorschauDaten, () => {
    // Was nicht mehr in der Vorschau steht (übernommen, verworfen, erledigt), hat keine Wahl mehr.
    const w = kiWahl.value
    if (w && !kiVorschau(kiVorschauDaten.value).some((z) => z.ki === w.schluessel)) kiWahl.value = null
})
async function kiWahlUebernehmen() {
    const w = kiWahl.value
    kiWahl.value = null
    if (w) await uebernimmKi(w.schluessel, props.panel.symbol)
}
function kiWahlVerwerfen() {
    const w = kiWahl.value
    kiWahl.value = null
    if (w) verwirfKi(w.schluessel)
}

function waehleZeichnung(id) {
    auswahlId.value = id
    ebene?.setzeAuswahl(id)
}

/** „Bearbeiten" im Reiter Zeichnungen: auswählen (Stil-Leiste erscheint), bei einer Position gleich den Rechner öffnen. */
function bearbeiteZeichnung(id) {
    waehleZeichnung(id)
    oeffneRechner(id)
}

/*
 * Indikatoren bei der laufenden Kerze höchstens viermal je Sekunde
 * nachrechnen — der Kline-Stream schickt bei lebhaftem Markt deutlich mehr,
 * und für das Auge ändert sich unterhalb davon nichts.
 */
function planeNachfuehren() {
    if (nachfuehrUhr) return
    nachfuehrUhr = setTimeout(() => {
        nachfuehrUhr = null
        zeichner?.nachfuehren(kerzen.value)
        if (zeichner) indikatorWerte.value = zeichner.werteBei(kreuzZeit)
        aktualisierePositionsTitel()
    }, 250)
}

async function wendePreisformatAn() {
    // Nachkommastellen aus der tickSize — ohne das zeigt PEPE „0.00".
    const meta = await loadSymbolMeta(props.panel.markt === 'spot' ? 'spot' : 'futures')
    const tick = Number(meta.find((s) => s.symbol === props.panel.symbol)?.tickSize)
    let stellen = 2
    if (tick > 0) stellen = Math.max(0, Math.min(10, Math.round(-Math.log10(tick))))
    else {
        const c = kerzen.value[kerzen.value.length - 1]?.c
        if (c) stellen = c >= 1000 ? 2 : c >= 1 ? 4 : Math.min(10, 2 - Math.floor(Math.log10(c)) + 2)
    }
    preisStellen.value = stellen
    kerzenSerie.value?.applyOptions({ priceFormat: { type: 'price', precision: stellen, minMove: tick > 0 ? tick : 10 ** -stellen } })
}

function wendeSkalaAn() {
    const modus = props.panel.skala === 'log' ? PriceScaleMode.Logarithmic
        : props.panel.skala === 'prozent' ? PriceScaleMode.Percentage
            : PriceScaleMode.Normal
    chart.value?.priceScale('right').applyOptions({ mode: modus })
    ebene?.setzeSkala(props.panel.skala)
}

/*
 * Automatisch einpassen: Zieht oder staucht man die Preisachse (auch mit dem
 * Mausrad über der Achse), schaltet das Einpassen ab — es bliebe sonst auch
 * nach einem Symbolwechsel aus (ETH auf der BTC-Skala 77 000–87 500, also
 * leer). Darum ist es bei jedem Öffnen und Neuladen wieder an; der Knopf „A"
 * je Fenster links unten in der Preisachse und „Auto" in der Kopfleiste zeigen und schalten es.
 */
const autoSkala = ref(props.panel.autoSkala !== false)
function preisSkalen() {
    const c = chart.value
    if (!c) return []
    return c.panes().map((_, i) => c.priceScale('right', i))
}
/*
 * Je Fenster (Kerzen und jedes Indikator-Fenster) ein eigenes „A", links unten
 * in dessen Preisachse. Der Zustand kommt aus der Skala selbst — Ziehen an der
 * Achse schaltet Auto dort ab, ohne Ereignis; der Abgleich alle 0,5 s holt es.
 * Das „A" steht in einem Streifen über die ganze Achsenbreite, der die
 * Beschriftung darunter abdeckt — sonst lief die Skala durch das „A" hindurch.
 * Seine Farbe ist die des Chart-Hintergrunds an dieser Höhe (Verlauf oben → unten).
 */
const SKALA_FUSS = 24
const skalaKnoepfe = ref([])   // [{i, oben, links, breite, farbe, an}]
function hintergrundBei(anteil) {
    const oben = [0x10, 0x18, 0x26], unten = [0x0a, 0x0e, 0x16]
    const a = Math.max(0, Math.min(1, anteil))
    return `rgb(${oben.map((v, k) => Math.round(v + (unten[k] - v) * a)).join(',')})`
}
function skalaAbgleich() {
    const c = chart.value, el = huelle.value
    if (!c || !el) { skalaKnoepfe.value = []; return }
    const neu = []
    let oben = 0
    const breite = el.clientWidth
    const gesamt = el.clientHeight || 1
    // Die Achsen aller Fenster sind gleich breit; ein leeres Fenster meldet aber 0.
    let sw = 0
    try { sw = c.priceScale('right', 0).width() } catch { /* ohne Skala */ }
    c.panes().forEach((p, i) => {
        const h = p.getHeight()
        let an = true
        try { an = !!c.priceScale('right', i).options().autoScale } catch { /* ohne Skala */ }
        if (sw && h >= 40) {
            const y = oben + h - SKALA_FUSS
            neu.push({ i, oben: y, links: breite - sw, breite: sw, farbe: hintergrundBei((y + SKALA_FUSS / 2) / gesamt), an })
        }
        oben += h + 1
    })
    if (JSON.stringify(neu) !== JSON.stringify(skalaKnoepfe.value)) skalaKnoepfe.value = neu
    const a0 = neu[0]?.an
    if (a0 != null && a0 !== autoSkala.value) { autoSkala.value = a0; meldeAutoSkala() }
}
/** Zustand ins Layout melden (`panel.autoSkala`) — dort liest ihn der „Auto"-Schalter der Kopfleiste. */
function meldeAutoSkala() {
    if ((props.panel.autoSkala !== false) !== autoSkala.value) emit('panel', { autoSkala: autoSkala.value })
}
/*
 * Doppelklick (Maus) bzw. Doppeltipp (Finger) auf die Kerzenfläche schaltet das
 * Vollbild — liegt er genau auf einer Kerze, öffnet er die Kerzenfarben. NICHT auf den Achsen — dort setzt der Doppelklick die Skala zurück —,
 * nicht mit gewähltem Zeichenwerkzeug, und nicht auf einer Zeichnung: deren
 * Doppelklick (Text bearbeiten) hält die Zeichenebene in der Capture-Phase an.
 * Ein Doppeltipp löst in manchen Browsern ZUSÄTZLICH ein dblclick aus — die Sperre
 * von 500 ms verhindert, dass beides zusammen hin- und wieder zurückschaltet.
 */
let letzterVollbildWechsel = 0
let letzterTipp = null
function imKerzenFeld(e) {
    const el = huelle.value
    if (!el || !chart.value || props.werkzeug) return false
    const r = el.getBoundingClientRect()
    const x = e.clientX - r.left, y = e.clientY - r.top
    let achseRechts = 0, achseUnten = 0
    try { achseRechts = chart.value.priceScale('right').width() } catch { /* ohne Skala */ }
    try { achseUnten = chart.value.timeScale().height() } catch { /* ohne Zeitachse */ }
    return x >= 0 && y >= 0 && x < r.width - achseRechts && y < r.height - achseUnten
}
/*
 * Doppelklick genau auf eine Kerze öffnet stattdessen die Kerzenfarben — dort
 * sucht man sie, nicht in den Einstellungen. Treffer = Körper oder Docht der
 * Kerze unter dem Zeiger (pur: `trifftKerze`).
 */
const kerzenWahl = ref(null)   // {x, y} im Panel, solange das Farbfenster offen ist
function kerzeUnterZeiger(e) {
    const el = huelle.value, ks = kerzenSerie.value, ts = chart.value?.timeScale()
    if (!el || !ks || !ts) return false
    const r = el.getBoundingClientRect()
    const x = e.clientX - r.left, y = e.clientY - r.top
    const L = ts.coordinateToLogical(x)
    const i = L == null ? -1 : Math.round(L)
    const k = kerzen.value[i]
    if (!k) return false
    const a = ts.logicalToCoordinate(i), b = ts.logicalToCoordinate(i + 1)
    return trifftKerze(x, y, { mitteX: a, hochY: ks.priceToCoordinate(k.h), tiefY: ks.priceToCoordinate(k.l), breite: a != null && b != null ? b - a : 6 })
}
function oeffneKerzenWahl(e) {
    const r = huelle.value.getBoundingClientRect()
    kontext.value = null
    kerzenWahl.value = {
        x: Math.max(4, Math.min(e.clientX - r.left, r.width - 260)),
        y: Math.max(4, Math.min(e.clientY - r.top, r.height - 110)),
    }
}
function vollbildWechsel(e) {
    // Ansicht: kein Vollbild, keine Kerzenfarben-Wahl — beides gehört dem Arbeitsplatz.
    if (props.ansicht || !imKerzenFeld(e)) return
    if (kerzeUnterZeiger(e)) { oeffneKerzenWahl(e); return }
    const jetzt = Date.now()
    if (jetzt - letzterVollbildWechsel < 500 || props.ansicht) return
    letzterVollbildWechsel = jetzt
    emit('vollbild')
}
function doppelklick(e) {
    pruefeAutoSkala()
    vollbildWechsel(e)
}
function tippEnde(e) {
    pruefeAutoSkala()
    if (e.pointerType !== 'touch') return
    const jetzt = Date.now()
    const v = letzterTipp
    letzterTipp = { t: jetzt, x: e.clientX, y: e.clientY }
    if (v && jetzt - v.t < 320 && Math.hypot(e.clientX - v.x, e.clientY - v.y) < 30) {
        letzterTipp = null
        vollbildWechsel(e)
    }
}

function pruefeAutoSkala() {
    const s0 = preisSkalen()[0]
    if (s0) autoSkala.value = !!s0.options().autoScale
    meldeAutoSkala()
}
function autoEinpassen(an = true) {
    for (const s of preisSkalen()) s.applyOptions({ autoScale: an })
    autoSkala.value = an
    meldeAutoSkala()
}
/**
 * Knopf „A": am Rechner Auto ein/aus. Am Handy heisst er „einpassen" und
 * schaltet nie aus: Preisachse auf Auto UND die neuesten Kerzen ins Bild — ein
 * verzogener Chart ist dort mit einem Tipp wieder lesbar. Aus geht Auto am
 * Handy wie überall, sobald man die Preisachse zieht.
 */
function autoKnopf(i = 0) {
    if (props.zeitMitEinpassen && i === 0) { autoEinpassen(true); zeigeNeueste(); return }
    const sk = preisSkalen()[i]
    if (!sk) return
    const an = props.zeitMitEinpassen || !sk.options().autoScale
    sk.applyOptions({ autoScale: an })
    if (i === 0) { autoSkala.value = an; meldeAutoSkala() }
    skalaAbgleich()
}
/** Die jüngsten ~150 Kerzen zeigen — dieselbe Ansicht wie nach dem Laden. */
/*
 * Footprint eingeschaltet (Kopfleiste oder Indikatoren): so weit hineinzoomen, dass
 * die Zahlen stehen (FootprintZeichnung AB_ZAHLEN, 64 px je Kerze) — vorher sah man
 * bei normalem Zoom nur Farbflächen und hielt ihn für leer. Nur beim Einschalten,
 * nicht beim Laden eines Layouts, das ihn schon hat.
 */
const footprintAn = computed(() => (props.panel.indikatoren || []).some((i) => i.typ === 'footprint' && i.sichtbar !== false))
watch(footprintAn, (an, vorher) => {
    const n = kerzen.value.length
    if (!an || vorher || !n || !chart.value) return
    const breite = (huelle.value?.clientWidth || 800) - 70
    const anzahl = Math.max(6, Math.floor(breite / 80))
    chart.value.timeScale().setVisibleLogicalRange({ from: n - anzahl, to: n + 1 })
})

function zeigeNeueste() {
    const n = kerzen.value.length
    if (n) chart.value?.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - 150), to: n + 8 })
}
watch(() => props.seiteScrollt, (s) => chart.value?.applyOptions({ handleScroll: { vertTouchDrag: !s } }))
/*
 * Handy ausserhalb des Vollbilds: `vertTouchDrag: false` gibt den senkrechten
 * Wisch der Seite — die Bibliothek wendet das aber auch auf die Preisachse an,
 * die sich dann nicht mehr ziehen liess (Skala strecken/stauchen, damit auch
 * kein «Auto aus»). Beginnt der Finger AUF der Preisachse, gehört der Wisch
 * darum für diese eine Berührung dem Chart; überall sonst scrollt weiter die Seite.
 */
let achsenGriff = false
function achseBeruehrt(e) {
    const c = chart.value
    if (!props.seiteScrollt || !c || !huelle.value || e.touches.length !== 1) return
    let breite = 0
    try { breite = c.priceScale('right', 0).width() } catch { /* ohne Skala */ }
    const rect = huelle.value.getBoundingClientRect()
    if (!breite || e.touches[0].clientX < rect.right - breite) return
    achsenGriff = true
    c.applyOptions({ handleScroll: { vertTouchDrag: true } })
}
function achseLos(e) {
    if (!achsenGriff || e.touches.length) return
    achsenGriff = false
    chart.value?.applyOptions({ handleScroll: { vertTouchDrag: !props.seiteScrollt } })
    skalaAbgleich()
}
// Schalter in der Kopfleiste (oder ein anderes Gerät) hat umgestellt
watch(() => props.panel.autoSkala !== false, (an) => { if (an !== autoSkala.value) autoEinpassen(an) })

/**
 * Mausrad über der Preisachse = Höhe verstellen (wie in TradingView), um die
 * Mitte des sichtbaren Bereichs, im Log-Modus in Log-Preisen. Die Bibliothek
 * kennt das Rad nur für die Zeitachse. Danach ist „Auto" aus.
 */
function radAufAchse(e) {
    const c = chart.value
    if (!c || !huelle.value) return
    const rect = huelle.value.getBoundingClientRect()
    const breite = c.priceScale('right', 0).width()
    if (!breite || e.clientX < rect.right - breite) return
    // Welches Pane liegt unter dem Zeiger?
    let y = e.clientY - rect.top, idx = -1
    const panes = c.panes()
    for (let i = 0; i < panes.length; i++) {
        const h = panes[i].getHeight()
        if (y <= h) { idx = i; break }
        y -= h + 1
    }
    if (idx < 0) return
    const skala = c.priceScale('right', idx)
    const bereich = skala.getVisibleRange()
    if (!bereich || !(bereich.to > bereich.from)) return
    e.preventDefault()
    e.stopPropagation()
    const faktor = Math.pow(1.0015, Math.max(-200, Math.min(200, e.deltaY)))
    const log = skala.options().mode === PriceScaleMode.Logarithmic && bereich.from > 0
    const hin = log ? Math.log : (v) => v, her = log ? Math.exp : (v) => v
    const a = hin(bereich.from), b = hin(bereich.to), mitte = (a + b) / 2, halb = ((b - a) / 2) * faktor
    skala.applyOptions({ autoScale: false })
    skala.setVisibleRange({ from: her(mitte - halb), to: her(mitte + halb) })
    if (idx === 0) { autoSkala.value = false; meldeAutoSkala() }
}

async function ladeNeu() {
    const nr = ++ladeNummer
    // Jedes Neuladen passt EINMAL ein — sonst zeigte die alte Skala den leeren
    // Bereich des vorigen Symbols. Ist „Auto" aus, friert die Skala danach an
    // dieser Stelle ein (siehe unten nach setzeDaten), statt dem Kurs zu folgen.
    for (const s of preisSkalen()) s.applyOptions({ autoScale: true })
    live?.stop()
    live = null
    historieZuEnde = false
    ebene?.leereProfilKerzen()
    fehler.value = ''
    laedt.value = true
    const { symbol, markt, interval } = props.panel
    const boerse = boerseVon()
    const max = QUELLEN_MAX[boerse] || 1000
    try {
        let liste = await ladeKerzen({ symbol, markt, interval, limit: max, boerse })
        // Bei 200 Kerzen je Abruf (Bitunix) wäre der Chart halb leer — gleich
        // ein paar Seiten nachlegen, damit Indikatoren Vorlauf haben.
        for (let i = 0; i < 4 && istRestQuelle(boerse) && liste.length >= max && liste.length < 800; i++) {
            const aeltere = await ladeKerzen({ symbol, markt, interval, limit: max, boerse, endTime: liste[0].t - 1 })
            if (nr !== ladeNummer || !aeltere.length) break
            liste = fuegeZusammen(aeltere, liste)
        }
        if (nr !== ladeNummer) return
        setzeDaten(liste)
        // Bei den REST-Quellen sagt eine kurze erste Seite nichts: Bitget hält
        // die älteren Kerzen unter einem anderen Endpunkt bereit. Dort ist erst
        // Schluss, wenn das Nachladen leer zurückkommt.
        if (!istRestQuelle(boerse) && liste.length < max) historieZuEnde = true
        // Die jüngsten ~150 Kerzen zeigen, nicht alle tausend gequetscht.
        const n = liste.length
        if (n) chart.value?.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - 150), to: n + 8 })
        // Beim Öffnen und nach jedem Wechsel ist „Auto" an, auch wenn es zuvor aus war.
        autoEinpassen(true)
        wendePreisformatAn()
        starteLive(nr)
        pruefeOrderflow()
        ladeExtern(['footprint', 'cvd'])
    } catch (e) {
        if (nr !== ladeNummer) return
        setzeDaten([])
        fehler.value = e.response?.data?.error || e.message
    } finally {
        if (nr === ladeNummer) laedt.value = false
    }
}

/**
 * Kerzen für ein Volumenprofil vor den geladenen Kerzen (`ZeichenEbene.profilFuer`).
 * Zeiteinheit des Charts, wenn der Bereich in höchstens 1500 Kerzen passt, sonst
 * die feinste, bei der er das tut — ein über Wochen gezogenes Profil auf 1m
 * wären zehntausende Kerzen.
 */
const PROFIL_TF = ['1m', '5m', '15m', '1h', '4h', '1d']

/** Kerzen von `von` bis `bis` (Zeiteinheit wie oben beschrieben) — `null`, wenn inzwischen neu geladen wurde. */
async function ladeBereichKerzen(von, bis) {
    const nr = ladeNummer
    const { symbol, markt, interval } = props.panel
    const boerse = boerseVon()
    const max = QUELLEN_MAX[boerse] || 1000
    const ivChart = INTERVALL_MS[interval] || 60000
    const tf = (bis - von) / ivChart <= 1500 ? interval
        : PROFIL_TF.find((x) => INTERVALL_MS[x] >= ivChart && (bis - von) / INTERVALL_MS[x] <= 1500) || '1d'
    const iv = INTERVALL_MS[tf] || ivChart
    let liste = []
    let ende = bis + iv - 1
    for (let i = 0; i < 12; i++) {
        const seite = await ladeKerzen({ symbol, markt, interval: tf, endTime: ende, limit: max, boerse })
        if (nr !== ladeNummer) return null
        if (!seite.length) break
        liste = fuegeZusammen(seite, liste)
        if (liste[0].t <= von) break
        ende = liste[0].t - 1
    }
    return { liste, iv }
}

async function ladeProfilKerzen(von, bis) {
    try {
        const r = await ladeBereichKerzen(von, bis)
        if (r) ebene?.setzeProfilKerzen(von, bis, r.liste.filter((k) => k.t >= von && k.t <= bis))
    } catch {
        // Netzfehler: die Zeichnung zeigt ihren Rahmen mit Hinweis und fragt nach 30 s neu
        ebene?.profilKerzenFehler(von, bis)
    }
}

/**
 * Vorlauf eines Anchored VWAP, dessen Anker vor den geladenen Kerzen liegt:
 * die Kerzen vom Anker bis zur ersten geladenen (`ZeichenEbene.avwapFuer`).
 */
async function ladeAvwapVorlauf(anker, bis) {
    const nr = ladeNummer
    let r
    try { r = await ladeBereichKerzen(anker, bis) } catch {
        // Netzfehler ist nicht „die Börse reicht nicht so weit": die Zeichnung meldet es und fragt später neu
        if (nr === ladeNummer) ebene?.avwapVorlaufFehler(anker, bis)
        return
    }
    if (!r || nr !== ladeNummer) return
    // Nur ganze Kerzen vor der ersten geladenen (eine gröbere reicht sonst in den Chart hinein)
    let liste = r.liste.filter((k) => k.t + r.iv <= bis)
    const ivChart = INTERVALL_MS[props.panel.interval] || 60000
    if (r.iv > ivChart && liste.length) {
        /*
         * Gröbere Vorlauf-Kerzen (über 1500 Chart-Kerzen) sind an den Rändern ungenau: die mit
         * dem Anker zählte ganz, auch vor dem Anker; die Lücke zwischen der letzten ganzen und der
         * ersten geladenen Kerze fehlte. Beide Ränder deshalb in feineren Kerzen nachholen.
         */
        let i0 = -1
        for (let i = liste.length - 1; i >= 0; i--) if (liste[i].t <= anker) { i0 = i; break }
        const lueckeAb = liste[liste.length - 1].t + r.iv
        try {
            if (i0 >= 0 && liste[i0].t < anker) {
                const kopfEnde = liste[i0].t + r.iv
                const f = await ladeBereichKerzen(anker, kopfEnde - 1)
                if (!f || nr !== ladeNummer) return
                const kopf = f.liste.filter((k) => k.t + f.iv > anker && k.t + f.iv <= kopfEnde)
                if (kopf.length) liste = [...kopf, ...liste.slice(i0 + 1)]
            }
            if (lueckeAb < bis) {
                const f = await ladeBereichKerzen(lueckeAb, bis - 1)
                if (!f || nr !== ladeNummer) return
                liste = [...liste.filter((k) => k.t < lueckeAb), ...f.liste.filter((k) => k.t >= lueckeAb && k.t + f.iv <= bis)]
            }
        } catch { /* Ränder grob lassen: besser leicht ungenau als gar keine Linie */ }
    }
    ebene?.setzeAvwapVorlauf(anker, { kerzen: liste, iv: 0, bis })
}

async function ladeAeltere() {
    if (nachladenLaeuft || historieZuEnde || laedt.value || !kerzen.value.length) return
    nachladenLaeuft = true
    const nr = ladeNummer
    const { symbol, markt, interval } = props.panel
    const boerse = boerseVon()
    const max = QUELLEN_MAX[boerse] || 1000
    try {
        const aeltere = await ladeKerzen({ symbol, markt, interval, endTime: kerzen.value[0].t - 1, limit: max, boerse })
        if (nr !== ladeNummer) return
        if (istRestQuelle(boerse) ? !aeltere.length : aeltere.length < max) historieZuEnde = true
        if (!aeltere.length) return
        const ts = chart.value.timeScale()
        const vorher = ts.getVisibleLogicalRange()
        const zusammen = fuegeZusammen(aeltere, kerzen.value)
        const neu = zusammen.length - kerzen.value.length
        setzeDaten(zusammen)
        // Ansicht festhalten: die vorne eingefügten Kerzen verschieben jeden
        // logischen Index um `neu` — ohne Ausgleich spränge das Bild.
        if (vorher && neu > 0) ts.setVisibleLogicalRange({ from: vorher.from + neu, to: vorher.to + neu })
    } catch {
        // Nachladen ist Komfort; ein Fehler hier lässt das Bild stehen.
    } finally {
        nachladenLaeuft = false
    }
}

/**
 * Börse der Kerzen: Binance, oder Bitunix/Bitget (nur Futures). Ohne
 * Binance-Wahl der Marktdatenquelle die Vorgabe-Börse (S12, `boerseFuer`).
 */
function boerseVon() {
    return boerseFuer(props.panel)
}

function starteLive(nr) {
    const { symbol, markt, interval } = props.panel
    const Klasse = istRestQuelle(boerseVon()) ? RestKerze : LiveKerze
    live = new Klasse({
        symbol, markt, interval, boerse: boerseVon(),
        onStatus: (s) => { if (nr === ladeNummer) status.value = s },
        onKerze: (k) => {
            if (nr !== ladeNummer) return
            const liste = kerzen.value
            const letzte = liste[liste.length - 1]
            if (letzte && k.t < letzte.t) return
            const bar = { t: k.t, o: k.o, h: k.h, l: k.l, c: k.c, v: k.v, ...(k.vb !== undefined ? { vb: k.vb } : {}) }
            if (letzte && k.t === letzte.t) liste[liste.length - 1] = bar
            else {
                liste.push(bar)
                ebene?.setzeKerzen(liste, INTERVALL_MS[props.panel.interval])
                journalEbene?.setzeKerzen(liste, INTERVALL_MS[props.panel.interval])
                instanzEbene?.setzeKerzen(liste, INTERVALL_MS[props.panel.interval])
                marktEbene?.setzeKerzen(liste, INTERVALL_MS[props.panel.interval])
                buchEbene?.setzeKerzen(liste, INTERVALL_MS[props.panel.interval])
                aktienEbene?.setzeKerzen(liste, INTERVALL_MS[props.panel.interval])
            }
            kerzenSerie.value?.update(kerzenPunkt(bar, liste.length - 1))
            volumenSerie.value?.update(volumenBalken(bar))
            kerzenUhr?.setze(bar, INTERVALL_MS[props.panel.interval], props.panel.interval)
            if (!extern) legende.value = letzteLegende()
            planeNachfuehren()
            emit('kerzen', liste)
        },
        onLuecke: async () => {
            // Nach einem Abriss die letzten Kerzen neu holen, sonst bliebe
            // genau die Zeit ohne Verbindung als Loch stehen.
            try {
                // Von DERSELBEN Börse — ohne `boerse` kamen in ein Bitunix-Chart Binance-Kerzen.
                const frisch = await ladeKerzen({ symbol, markt, interval, limit: 500, boerse: boerseVon() })
                if (nr !== ladeNummer) return
                const ts = chart.value.timeScale()
                const vorher = ts.getVisibleLogicalRange()
                setzeDaten(fuegeZusammen(kerzen.value, frisch))
                if (vorher) ts.setVisibleLogicalRange(vorher)
            } catch { /* nächster Versuch beim nächsten Abriss */ }
        },
    })
}

/** Kerze zu einer Zeit (ms) — die letzte, die nicht danach beginnt. */
function kerzeBei(ms) {
    const liste = kerzen.value
    let lo = 0, hi = liste.length - 1, treffer = -1
    while (lo <= hi) {
        const mid = (lo + hi) >> 1
        if (liste[mid].t <= ms) { treffer = mid; lo = mid + 1 } else hi = mid - 1
    }
    return treffer >= 0 ? liste[treffer] : null
}

/** Fadenkreuz von einem anderen Panel übernehmen. */
function setzeKreuz(info) {
    const c = chart.value
    if (!c) return
    extern = true
    try {
        if (!info) { c.clearCrosshairPosition(); legende.value = letzteLegende(); return }
        const k = kerzeBei(info.t)
        if (!k) { c.clearCrosshairPosition(); return }
        c.setCrosshairPosition(k.c, zuLwc(k.t), kerzenSerie.value)
        legende.value = { t: k.t, open: k.o, high: k.h, low: k.l, close: k.c }
    } finally {
        extern = false
    }
}

/** Sichtbaren Zeitraum (ms) von aussen setzen — Zeit-Synchronisation. */
function setzeZeitraum(von, bis) {
    const ts = chart.value?.timeScale()
    if (!ts || !kerzen.value.length) return
    try { ts.setVisibleRange({ from: zuLwc(von), to: zuLwc(bis) }) } catch { /* ausserhalb der Daten */ }
}

function sichtbarerZeitraum() {
    const r = chart.value?.timeScale().getVisibleRange()
    return r ? { von: vonLwc(r.from), bis: vonLwc(r.to) } : null
}

function zurJetztzeit() {
    chart.value?.timeScale().scrollToRealTime()
}

/**
 * Bild des Charts. `ohneKontowerte` (Bild für die Chart-KI, SEC-L6-001): Positionsrechner
 * und Journal-Trades ohne Beträge, offene Positionen an der Einstiegslinie nur mit
 * „Long"/„Short" (ohne Menge und Live-P&L) — `takeScreenshot` zeichnet synchron neu,
 * danach zurück.
 */
function bildschirmfoto({ ohneKontowerte = false } = {}) {
    if (!ohneKontowerte) return chart.value?.takeScreenshot(true)
    ebene?.setzeFoto(true)
    journalEbene?.setzeFoto(true)
    fotoModus = true
    try {
        aktualisierePositionsTitel()
        return chart.value?.takeScreenshot(true)
    } finally {
        fotoModus = false
        aktualisierePositionsTitel()
        ebene?.setzeFoto(false)
        journalEbene?.setzeFoto(false)
    }
}

const fmt = (x) => (x == null || !Number.isFinite(Number(x)) ? '—' : Number(x).toFixed(preisStellen.value))
const legendeDelta = computed(() => {
    const l = legende.value
    if (!l || !l.open) return null
    return ((l.close - l.open) / l.open) * 100
})

watch(() => [props.panel.symbol, props.panel.markt, props.panel.interval, props.panel.boerse], ladeNeu)
watch(() => [props.panel.symbol, props.panel.markt, props.panel.interval], () => {
    wasserzeichen?.applyOptions(wasserzeichenOptionen(getComputedStyle(document.body).fontFamily))
})
watch(() => props.panel.skala, wendeSkalaAn)
watch(() => props.panel.indikatoren, (inst) => {
    zeichner?.setze(mitLiqFenster(inst), kerzen.value)
    ebene?.setzeFenster(zeichner?.fensterSerien())
    if (zeichner) indikatorWerte.value = zeichner.werteBei(kreuzZeit)
}, { deep: true })

function wertText(w, typ) {
    if (w == null || !Number.isFinite(w)) return '—'
    // Linien im Kerzen-Pane (EMA, VWAP …) sind Kurse: wie der Kurs schreiben, nicht „83.5K".
    if (INDIKATOREN[typ]?.ort === 'preis') return w.toFixed(preisStellen.value)
    const a = Math.abs(w)
    if (a >= 1e9) return (w / 1e9).toFixed(2) + 'B'
    if (a >= 1e6) return (w / 1e6).toFixed(2) + 'M'
    if (a >= 1e4) return (w / 1e3).toFixed(1) + 'K'
    return w.toFixed(a >= 100 ? 2 : a >= 1 ? Math.max(2, preisStellen.value > 4 ? 4 : preisStellen.value) : Math.min(8, preisStellen.value + 2))
}

onMounted(() => {
    baueChart()
    ladeNeu()
    ladeMmr()
    ebene?.setzeKonto(boersenKonto.value?.wert || 0)
    starteTakte()
    clearTimeout(marktNeuUhr)
    marktNeuUhr = setTimeout(marktNeu, 1500)
    zeichneAlarmLinien()
    huelle.value.addEventListener('contextmenu', rechtsklick)
    // Capture + nicht passiv: vor der Bibliothek, die das Rad sonst als Zeit-Zoom nimmt.
    huelle.value.addEventListener('wheel', radAufAchse, { capture: true, passive: false })
    // Capture: vor der Bibliothek, die den Schalter beim ersten Wisch liest.
    huelle.value.addEventListener('touchstart', achseBeruehrt, { capture: true, passive: true })
    huelle.value.addEventListener('touchend', achseLos, { passive: true })
    huelle.value.addEventListener('touchcancel', achseLos, { passive: true })
    document.addEventListener('visibilitychange', sichtbarkeitGeaendert)
    titelUhr = setInterval(() => { if (!document.hidden) titelAbgleich() }, 500)
})
onBeforeUnmount(() => {
    clearInterval(titelUhr)
    document.removeEventListener('visibilitychange', sichtbarkeitGeaendert)
    huelle.value?.removeEventListener('wheel', radAufAchse, { capture: true })
    huelle.value?.removeEventListener('touchstart', achseBeruehrt, { capture: true })
    huelle.value?.removeEventListener('touchend', achseLos)
    huelle.value?.removeEventListener('touchcancel', achseLos)
    ladeNummer++
    clearTimeout(nachfuehrUhr)
    zeichner?.abbauen()
    zeichner = null
    ebene?.abbauen()
    ebene = null
    clearTimeout(journalUhr)
    clearInterval(journalTakt)
    clearInterval(positionsTakt)
    journalEbene?.abbauen()
    journalEbene = null
    instanzEbene?.abbauen()
    instanzEbene = null
    clearInterval(marktTakt)
    clearTimeout(marktNeuUhr)
    for (const x of externNochmal.values()) clearTimeout(x.uhr)
    externNochmal.clear()
    marktEbene?.abbauen()
    marktEbene = null
    buchEbene?.abbauen()
    buchEbene = null
    aktienEbene?.abbauen()
    aktienEbene = null
    kerzenUhr?.abbauen()
    kerzenUhr = null
    volumenKerzen?.abbauen()
    volumenKerzen = null
    live?.stop()
    chart.value?.remove()
    chart.value = null
})

// Strategie-Ebene: neue Daten zeichnen, und eine Hervorhebung von aussen
// (Klick in der Liste der Seite).
watch(() => props.strategieDaten, (d) => instanzEbene?.setzeDaten(d))
function hebeStrategieHervor(schluessel) { instanzEbene?.hebeHervor(schluessel) }

/*
 * Struktur-Niveau der Momentum-Box (BOS/CHoCH auf 4h): solange die Maus dort über dem
 * Symbol steht, liegt das gebrochene Niveau als gestrichelte Linie im Chart — nur
 * Anzeige, keine Zeichnung, nichts wird gespeichert.
 */
let strukturLinie = null
let strukturMarken = null
/*
 * Dazu zwei Marken: die Kerze des gebrochenen Swing-Hochs/-Tiefs und die Bruchkerze (die erste,
 * die jenseits schloss). Beide sind 4h-Kerzen; auf einer anderen Zeiteinheit liegt die Marke auf der
 * Chart-Kerze, in der die 4h-Kerze beginnt (`kerzeBei`) — auf 1d also auf dem Tag.
 */
function zeigeStruktur(st) {
    if (strukturLinie) { try { kerzenSerie.value?.removePriceLine(strukturLinie) } catch { /* Serie schon weg */ } strukturLinie = null }
    if (strukturMarken) { try { strukturMarken.detach() } catch { /* Serie schon weg */ } strukturMarken = null }
    if (!st || !Number.isFinite(st.level) || !kerzenSerie.value) return
    const farbe = st.richtung > 0 ? '#69f0ae' : '#ff8a80'
    const name = `${st.choch ? 'CHoCH' : 'BOS'} ${st.richtung > 0 ? '▲' : '▼'}`
    strukturLinie = kerzenSerie.value.createPriceLine({
        price: st.level, color: farbe, lineWidth: 2, lineStyle: LineStyle.Dashed,
        axisLabelVisible: true, title: `${name} 4h`,
    })
    // Bruch nach oben: ein Swing-HOCH wurde gebrochen (Marke darüber), nach unten ein Swing-TIEF (darunter)
    const oben = st.richtung > 0
    const marken = []
    const pivot = Number.isFinite(st.pivotT) ? kerzeBei(st.pivotT) : null
    const bruch = Number.isFinite(st.bruchT) ? kerzeBei(st.bruchT) : null
    if (pivot) {
        marken.push({
            time: zuLwc(pivot.t), position: oben ? 'aboveBar' : 'belowBar', color: farbe,
            shape: oben ? 'arrowDown' : 'arrowUp', text: t(oben ? 'chart.mbox.swingHoch' : 'chart.mbox.swingTief'),
        })
    }
    if (bruch) {
        marken.push({ time: zuLwc(bruch.t), position: oben ? 'belowBar' : 'aboveBar', color: farbe, shape: 'circle', text: name })
    }
    if (marken.length) {
        marken.sort((a, b) => a.time - b.time)
        try { strukturMarken = createSeriesMarkers(kerzenSerie.value, marken) } catch { /* ältere Kerzen nicht geladen */ }
    }
}

defineExpose({
    zeigeStruktur,
    hebeStrategieHervor,
    chart, kerzenSerie, kerzen, zuLwc, vonLwc, kerzeBei,
    setzeKreuz, setzeZeitraum, sichtbarerZeitraum, zurJetztzeit, bildschirmfoto, ladeNeu,
    loescheAuswahl, abbrechen, pfadFertig: () => !!ebene?.pfadFertig(), waehleZeichnung, bearbeiteZeichnung, auswahlId, setzeKiVorschau,
})
</script>

<template>
    <div class="chartPanel" :class="{ aktiv }" @mousedown="emit('fokus')" @touchstart.passive="emit('fokus')">
        <div ref="huelle" class="flaeche" @pointerup="tippEnde" @wheel.passive="pruefeAutoSkala" @dblclick="doppelklick"></div>
        <div v-for="k in skalaKnoepfe" :key="k.i" class="skalaFuss"
            :style="{ top: k.oben + 'px', left: k.links + 'px', width: k.breite + 'px', height: SKALA_FUSS + 'px', background: k.farbe }">
            <button class="autoKnopf" :class="{ an: k.an }"
                :title="t(k.an ? 'chart.autoAn' : 'chart.autoAus')" :aria-label="t(k.an ? 'chart.autoAn' : 'chart.autoAus')"
                @click.stop="autoKnopf(k.i)">A</button>
        </div>

        <div class="legende">
            <span class="sym">{{ panel.symbol }}</span>
            <span class="tf">{{ panel.interval }}</span>
            <span class="markt">{{ panel.markt === 'spot' ? 'Spot' : 'Perp' }}</span>
            <span v-if="boerseVon() !== 'binance'" class="quelleHinweis" :title="t('chart.quelle.restTitel.' + boerseVon())">
                {{ t('chart.quelle.' + boerseVon()) }} · REST ~3 s</span>
            <span class="punkt" :class="status" :title="t('chart.status.' + (status || 'connecting'))"></span>
            <template v-if="legende">
                <span>O <b>{{ fmt(legende.open) }}</b></span>
                <span>H <b>{{ fmt(legende.high) }}</b></span>
                <span>L <b>{{ fmt(legende.low) }}</b></span>
                <span>C <b>{{ fmt(legende.close) }}</b></span>
                <span v-if="legendeDelta != null" :class="legendeDelta >= 0 ? 'gewinnWert' : 'verlustWert'">
                    {{ legendeDelta >= 0 ? '+' : '' }}{{ legendeDelta.toFixed(2) }} %
                </span>
            </template>
            <button class="legendeKnopf" :class="{ zu: legendeZu }" @click.stop="legendeUmschalten"
                :title="t(legendeZu ? 'chart.legendeAuf' : 'chart.legendeZu')" :aria-label="t(legendeZu ? 'chart.legendeAuf' : 'chart.legendeZu')"
                :aria-expanded="!legendeZu">
                <Symbol name="einklappen" />
                <span v-if="legendeZu && (panel.indikatoren || []).length">{{ (panel.indikatoren || []).length }}</span>
            </button>
            <template v-if="!legendeZu">
            <template v-for="(text, name) in marktHinweise" :key="name">
                <span v-if="text" class="marktHinweis" :title="t('chart.markt.titel.' + name)">{{ text }}<InfoTipp v-if="name === 'hebelzonen'" schluessel="chart.markt.sollIstInfo" breit />
                    <button v-if="name === 'hebelzonen'" type="button" class="abgeholtKnopf" :class="{ an: abgeholtAn }" @click.stop="abgeholtUmschalten"
                        :title="t(abgeholtAn ? 'chart.markt.abgeholtAusTitel' : 'chart.markt.abgeholtAnTitel')">✓ {{ t('chart.markt.abgeholt') }}</button></span>
            </template>
            <span v-if="journalInfo && journalInfo.anzahl" class="journalHinweis" :title="t('chart.journalHinweis')">
                <Symbol name="buch" /> {{ journalInfo.anzahl }}{{ journalInfo.gekappt ? '+' : '' }}
            </span>
            <!-- Volumen ist kein Indikator aus dem Register, aber genauso ausblendbar; Zustand im Layout (panel.volumen). -->
            <div class="indZeile" :class="{ aus: !volumenAn }">
                <span class="indName">{{ t('chart.volumen') }}</span>
                <span class="indKnoepfe">
                    <button :title="t(volumenAn ? 'chart.ausblenden' : 'chart.einblenden')" @click.stop="emit('indikator', { aktion: 'volumen' })" :aria-label="t(volumenAn ? 'chart.ausblenden' : 'chart.einblenden')">
                        <Symbol :name="volumenAn ? 'auge' : 'augeAus'" /></button>
                </span>
            </div>
            <div v-for="ind in (panel.indikatoren || [])" :key="ind.id" class="indZeile" :class="{ aus: ind.sichtbar === false }">
                <span class="indName">{{ kurzname(ind.typ, ind.params, t('chart.ind.' + ind.typ + '.kurz'), wahlText) }}</span>
                <InfoTipp v-if="te('chart.ind.' + ind.typ + '.info')" :schluessel="'chart.ind.' + ind.typ + '.info'" breit />
                <span v-for="w in (indikatorWerte[ind.id] || [])" :key="w.key" :style="{ color: w.farbe }">{{ wertText(w.wert, ind.typ) }}</span>
                <span class="indKnoepfe">
                    <button :title="t(ind.sichtbar === false ? 'chart.einblenden' : 'chart.ausblenden')"
                        @click.stop="emit('indikator', { aktion: 'umschalten', id: ind.id })" :aria-label="t(ind.sichtbar === false ? 'chart.einblenden' : 'chart.ausblenden')">
                        <Symbol :name="ind.sichtbar === false ? 'augeAus' : 'auge'" /></button>
                    <button :title="t('chart.einstellungen')" @click.stop="emit('indikator', { aktion: 'bearbeiten', id: ind.id })" :aria-label="t('chart.einstellungen')"><Symbol name="einstellungen" /></button>
                    <button :title="t('chart.entfernen')" @click.stop="emit('indikator', { aktion: 'entfernen', id: ind.id })" :aria-label="t('chart.entfernen')"><Symbol name="schliessen" /></button>
                </span>
            </div>
            </template>
        </div>

        <!-- „i" neben den Titeln der Indikator-Fenster (z. B. Momentum Radar); der Titel selbst ist Canvas. -->
        <span v-for="f in fensterTitel" :key="f.id" class="fensterInfo" :style="{ top: f.oben + 5 + 'px', left: 4 + f.breite + 6 + 'px' }">
            <InfoTipp v-if="te('chart.ind.' + f.typ + '.info')" :schluessel="'chart.ind.' + f.typ + '.info'" breit />
            <!-- Liquidationen: Beträge der Kerze unter dem Fadenkreuz (ohne Fadenkreuz nichts — „letzter Wert" wäre eine fremde Kerze). -->
            <span v-if="f.typ === 'liquidationen' && kreuzAktiv" class="liqWerte">
                <span v-for="w in (indikatorWerte[f.id] || [])" :key="w.key" :style="{ color: w.farbe }">{{ t('chart.markt.liq_' + w.key) }} {{ w.wert ? wertText(Math.abs(w.wert), f.typ) : '0' }}</span>
            </span>
            <template v-if="f.typ === 'momentum' && radarKnoepfe">
                <button v-for="s in radarSchalter(f.id)" :key="s.id" type="button" class="radarSchalter" :class="{ an: s.an }"
                    :aria-pressed="s.an" :title="t(s.an ? 'chart.ausblenden' : 'chart.einblenden') + ': ' + t('chart.radarSchnell.' + s.id)"
                    @click.stop="radarSchalten(f.id, s)" @pointerdown.stop>{{ t('chart.radarSchnell.' + s.id) }}</button>
            </template>
            <button v-if="f.tabelle" class="tabellenKnopf" @click.stop="tabelleUmschalten(f.id)"
                :title="t(tabelleOffen(f.id) ? 'chart.tabelleZu' : 'chart.tabelleAuf')" :aria-label="t(tabelleOffen(f.id) ? 'chart.tabelleZu' : 'chart.tabelleAuf')"><Symbol :name="tabelleOffen(f.id) ? 'runter' : 'ausklappen'" /></button>
        </span>

        <ZeichnungStil v-if="ausgewaehlt" :zeichnung="ausgewaehlt" :interval="panel.interval"
            :alarm-moeglich="ALARM_TYPEN.includes(ausgewaehlt.typ) && !ausgewaehlt.stil?.fenster" :rechner-offen="rechnerFenster?.id === ausgewaehlt.id"
            @rechner="rechnerFenster?.id === ausgewaehlt.id ? (rechnerFenster = null) : oeffneRechner(ausgewaehlt.id)"
            @aendere="aendereAuswahl" @loesche="loescheAuswahl(true)" @text="textOffen = textOffen === ausgewaehlt.id ? null : ausgewaehlt.id"
            @alarm="emit('alarmAufZeichnung', fuerAlarm(ausgewaehlt))" />
        <TextStil v-if="textOffen && ausgewaehlt?.id === textOffen" :zeichnung="ausgewaehlt" @aendere="aendereAuswahl" @schliesse="textOffen = null" />
        <PositionsRechner v-if="rechnerFenster && ausgewaehlt?.id === rechnerFenster.id && ausgewaehlt.stil?.rechner" :zeichnung="rechnerZeichnung" :mmr="mmr"
            :format-preis="(p) => kerzenSerie?.priceFormatter().format(p) ?? String(p)" @aendere="aendereAuswahl" @schliesse="rechnerFenster = null" />

        <!-- Klick auf einen gestrichelten KI-Vorschlag: übernehmen oder verwerfen, ohne den Reiter zu öffnen. -->
        <div v-if="kiWahlInfo" class="kiWahl" data-ki-generiert="true" :style="{ left: kiWahlInfo.links + 'px', top: kiWahlInfo.oben + 'px' }"
            @mousedown.stop @pointerdown.stop>
            <div class="kiWahlKopf"><Symbol name="ki" /> {{ t('chart.ki.vorschlagKopf') }}</div>
            <div class="kiWahlText">{{ kiWahlInfo.text }}</div>
            <div class="kiWahlKnoepfe">
                <Knopf klein @click="kiWahlUebernehmen">{{ t('chart.ki.uebernehmen') }}</Knopf>
                <Knopf klein @click="kiWahlVerwerfen">{{ t('chart.ki.verwerfen') }}</Knopf>
                <button type="button" class="kiWahlZu" :title="t('chart.ki.schliessen')" :aria-label="t('chart.ki.schliessen')" @click="kiWahl = null"><Symbol name="schliessen" /></button>
            </div>
        </div>

        <div v-if="alarmMenueInfo" class="kiWahl alarmMenue" :style="{ left: alarmMenueInfo.links + 'px', top: alarmMenueInfo.oben + 'px' }"
            @mousedown.stop @pointerdown.stop>
            <div class="kiWahlKopf"><Symbol name="glocke" /> {{ t('chart.alarm.linieKopf', { preis: kerzenSerie?.priceFormatter().format(alarmMenueInfo.a.bedingung.preis) }) }}</div>
            <div class="kiWahlText">{{ t(alarmMenueInfo.a.bedingung.gesperrt ? 'chart.alarm.linieGesperrt' : 'chart.alarm.linieZiehen') }}</div>
            <div class="kiWahlKnoepfe">
                <Knopf klein :symbol="alarmMenueInfo.a.bedingung.gesperrt ? 'schlossOffen' : 'schloss'" @click="alarmMenueAktion('sperren')">
                    {{ t(alarmMenueInfo.a.bedingung.gesperrt ? 'chart.stil.entsperren' : 'chart.stil.sperren') }}</Knopf>
                <Knopf klein symbol="stift" @click="alarmMenueAktion('bearbeiten')">{{ t('chart.einstellungen') }}</Knopf>
                <button type="button" class="kiWahlZu" :title="t('chart.entfernen')" :aria-label="t('chart.entfernen')" @click="alarmMenueAktion('loeschen')"><Symbol name="muell" /></button>
                <button type="button" class="kiWahlZu" :title="t('chart.ki.schliessen')" :aria-label="t('chart.ki.schliessen')" @click="alarmMenue = null"><Symbol name="schliessen" /></button>
            </div>
        </div>

        <!-- Quartalszahlen: dieselben Termine wie die Schilder im Chart, für Tastatur und Screenreader (sichtbar mit Fokus). -->
        <div v-if="zahlenListe.length" class="zahlenTasten">
            <button v-for="m in zahlenListe" :key="m.zeit" type="button" @click="oeffneZahlenPerTaste(m, $event)" @mousedown.stop @pointerdown.stop>
                {{ t(m.kommend ? 'chart.aktien.karte.oeffnenKommend' : 'chart.aktien.karte.oeffnen', { datum: zahlenDatum(m.zeit) }) }}
            </button>
        </div>
        <ZahlenKarte v-if="zahlenKarteInfo" :key="zahlenKarteInfo.marke.zeit" :aktie="zahlenKarteInfo.aktie" :marke="zahlenKarteInfo.marke"
            :kerzen="kerzen" :intervall-ms="INTERVALL_MS[panel.interval] || 0" :ziel="zahlenKarteInfo.ziel" :style="zahlenKarteInfo.stil"
            @schliesse="schliesseZahlen" />

        <TradeKarte v-if="gewaehlterTrade" :trade="gewaehlterTrade" :format-preis="(p) => kerzenSerie?.priceFormatter().format(p) ?? String(p)"
            @schliesse="schliesseTrade" />

        <div v-if="kontext" class="kontextHintergrund" @mousedown.stop="kontext = null" @contextmenu.prevent="kontext = null"></div>
        <div v-if="kontext" class="kontextMenue" :style="{ left: kontext.x + 'px', top: kontext.y + 'px' }" @mousedown.stop>
            <template v-if="kontext.momentum">
                <div class="kopfzeile">{{ t('chart.ind.momentum.name') }}</div>
                <button @click="kontext = null; emit('alarmMomentum')"><Symbol name="glocke" /> {{ t('chart.alarm.momentumHier') }}</button>
            </template>
            <template v-else-if="kontext.indikator">
                <div class="kopfzeile">{{ t('chart.alarm.indikator.name.' + kontext.indikator.typ) }}</div>
                <button v-for="e in INDIKATOR_ALARME[kontext.indikator.typ]" :key="e"
                    @click="emit('alarmIndikator', { ...kontext.indikator, ereignis: e }); kontext = null">
                    <Symbol name="glocke" /> {{ t('chart.alarm.indikator.menue.' + kontext.indikator.typ + '_' + e) }}</button>
            </template>
            <template v-else>
            <div class="kopfzeile">{{ kerzenSerie?.priceFormatter().format(kontext.preis) }}</div>
            <template v-if="kontext.zeichnung">
                <button @click="aendere(panel.symbol, kontext.zeichnung.id, { gesperrt: !kontext.zeichnung.gesperrt }); kontext = null">
                    <Symbol :name="kontext.zeichnung.gesperrt ? 'schlossOffen' : 'schloss'" />
                    {{ t(kontext.zeichnung.gesperrt ? 'chart.stil.entsperren' : 'chart.stil.sperren') }}</button>
                <button v-if="kontext.zeichnung.alarm" @click="emit('alarmAufZeichnung', fuerAlarm(kontext.zeichnung.z)); kontext = null">
                    <Symbol name="glocke" /> {{ t('chart.alarm.aufZeichnung') }}</button>
                <hr />
            </template>
            <button v-if="kontext.niveau" @click="alarmAnNiveau"><Symbol name="glocke" />
                {{ t('chart.alarm.anNiveau', { name: kontext.niveau.name, preis: kerzenSerie?.priceFormatter().format(kontext.niveau.preis) }) }}</button>
            <button @click="alarmHier"><Symbol name="glocke" /> {{ t('chart.alarm.hier') }}</button>
            <button v-if="kontext.lsob" @click="emit('alarmLsob', kontext.lsob); kontext = null">
                <Symbol name="glocke" /> {{ t('chart.alarm.lsobHier') }}</button>
            <button v-for="ka in kontext.kursAlarme || []" :key="ka.id + ka.ereignis" @click="emit('alarmIndikator', ka); kontext = null">
                <Symbol name="glocke" /> {{ t('chart.alarm.indikator.menue.' + ka.typ + '_' + ka.ereignis) }}</button>
            <button @click="positionHier('long')"><Symbol name="hoch" /> {{ t('chart.rechner.longHier') }}</button>
            <button @click="positionHier('short')"><Symbol name="runter" /> {{ t('chart.rechner.shortHier') }}</button>
            <button v-if="coinAusSymbol(panel.symbol)" @click="botHier"><Symbol name="rakete" /> {{ t('chart.botHier') }}</button>
            <button @click="zeichnungHier('horizontale')"><Symbol name="minus" /> {{ t('chart.wz.horizontale') }}</button>
            <button @click="zeichnungHier('strahlH')"><Symbol name="pfeilRechts" /> {{ t('chart.wz.strahlH') }}</button>
            <button @click="kerzenWahl = { x: kontext.x, y: kontext.y }; kontext = null"><Symbol name="palette" /> {{ t('chart.kerzenFarbenMenue') }}</button>
            <button :title="t('chart.einpassenAllesInfo')" @click="emit('indikator', { aktion: 'einpassenAlles' }); kontext = null">
                <Symbol :name="panel.einpassenAlles ? 'haken' : 'quadrat'" /> {{ t('chart.einpassenAlles') }}</button>
            <hr />
            <!-- Fragt nach (Chart.vue) und löscht auch gesperrte — der Knopf ist für den Neuanfang. -->
            <button class="gefahr" @click="kontext = null; emit('alleLoeschen')"><Symbol name="muell" /> {{ t('chart.wzKurz.alleZeichnungenLoeschen') }}</button>
            </template>
        </div>

        <div v-if="kerzenWahl" class="kontextHintergrund" @mousedown.stop="kerzenWahl = null" @contextmenu.prevent="kerzenWahl = null"></div>
        <div v-if="kerzenWahl" class="kontextMenue kerzenWahl" :style="{ left: kerzenWahl.x + 'px', top: kerzenWahl.y + 'px' }"
            @mousedown.stop @dblclick.stop @keydown.esc="kerzenWahl = null">
            <div class="kopfzeile">{{ t('settings.kerzenFarben') }}
                <button class="zu" :title="t('chart.schliessen')" :aria-label="t('chart.schliessen')" @click="kerzenWahl = null"><Symbol name="schliessen" /></button></div>
            <KerzenFarbFelder />
            <label class="breiteSchalter"><input type="checkbox" :checked="volumenBreite"
                @change="emit('indikator', { aktion: 'volumenBreite' })" /> {{ t('chart.volumenBreite') }}
                <InfoTipp schluessel="chart.volumenBreiteInfo" breit /></label>
        </div>

        <div v-if="laedt" class="hinweis"><Kreisel /></div>
        <div v-else-if="fehler" class="hinweis fehler">
            {{ t('chart.ladeFehler') }}: {{ fehler }}
            <Knopf klein class="erneut" @click="ladeNeu">{{ t('chart.erneut') }}</Knopf>
        </div>
        <slot />
    </div>
</template>

<style scoped>
.skalaFuss {
    position: absolute;
    z-index: 6;
    display: flex;
    align-items: center;
    padding-left: 3px;
}

.autoKnopf {
    z-index: 6;
    width: 20px;
    height: 18px;
    padding: 0;
    font-size: 10px;
    font-weight: 600;
    line-height: 18px;
    border: 1px solid var(--line-stark);
    border-radius: 3px;
    background: rgba(10, 14, 22, 0.85);
    color: var(--muted);
}

.autoKnopf.an {
    color: var(--accent);
    border-color: var(--accent);
}

.chartPanel {
    position: relative;
    min-width: 0;
    min-height: 0;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    overflow: hidden;
    background: #0a0e16;
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.03);
}

.chartPanel.aktiv {
    border-color: var(--accent-rand);
    box-shadow: 0 0 0 1px var(--accent-flaeche);
}

.flaeche {
    position: absolute;
    inset: 0;
}

.legende {
    position: absolute;
    top: 6px;
    left: 8px;
    z-index: 3;
    display: flex;
    flex-wrap: wrap;
    gap: 2px 10px;
    align-items: center;
    font-size: 11px;
    color: var(--muted);
    pointer-events: none;
    max-width: calc(100% - 80px);
}

.fensterInfo {
    position: absolute;
    z-index: 4;
    display: inline-flex;
    align-items: center;
    height: 18px;
    padding: 0 3px;
    border-radius: 4px;
    background: rgba(10, 14, 22, 0.78);
}
.liqWerte {
    display: inline-flex;
    gap: 8px;
    margin-left: 4px;
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
}
.radarSchalter {
    height: 16px;
    padding: 0 6px;
    margin-left: 3px;
    border: 1px solid var(--border, rgba(255, 255, 255, 0.14));
    border-radius: 8px;
    background: transparent;
    color: var(--muted);
    font-size: 10px;
    line-height: 14px;
    cursor: pointer;
    white-space: nowrap;
}
.radarSchalter.an {
    color: var(--text);
    border-color: var(--accent);
    background: color-mix(in srgb, var(--accent) 18%, transparent);
}
.radarSchalter:hover { color: var(--accent); }
.tabellenKnopf {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 18px;
    padding: 0;
    margin-left: 2px;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--text);
    cursor: pointer;
}
.tabellenKnopf:hover { color: var(--accent); background: var(--panel-soft); }
.tabellenKnopf :deep(svg) { width: 15px; height: 15px; stroke-width: 2.4; }

.legendeKnopf {
    pointer-events: auto;
    display: inline-flex;
    align-items: center;
    gap: 3px;
    background: transparent;
    border: none;
    color: var(--muted);
    padding: 0 2px;
    font-size: 11px;
    cursor: pointer;
}

.legendeKnopf:hover {
    color: var(--text);
}

.legendeKnopf :deep(svg) {
    transform: rotate(-90deg);
    transition: transform 0.15s;
}

.legendeKnopf.zu :deep(svg) {
    transform: rotate(180deg);
}

.legende b {
    color: var(--text);
    font-weight: 500;
}

.kontextHintergrund {
    position: absolute;
    inset: 0;
    z-index: 8;
}

.kontextMenue {
    position: absolute;
    z-index: 9;
    display: flex;
    flex-direction: column;
    min-width: 170px;
    background: var(--panel);
    border: 1px solid var(--line-stark);
    border-radius: var(--radius-klein);
    padding: 4px;
    box-shadow: var(--schatten);
    font-size: 12px;
}

.kontextMenue .kopfzeile {
    color: var(--muted);
    padding: 2px 8px 4px;
    border-bottom: 1px solid var(--line);
    margin-bottom: 2px;
}

.kontextMenue button {
    background: transparent;
    border: none;
    color: var(--text);
    text-align: left;
    padding: 5px 8px;
    border-radius: var(--radius-klein);
    display: flex;
    align-items: center;
    gap: 6px;
    cursor: pointer;
}

.kontextMenue hr {
    margin: 4px 0;
    border: none;
    border-top: 1px solid var(--line-stark);
    opacity: 1;
}

.kontextMenue.kerzenWahl {
    min-width: 0;
    padding: 6px 10px 10px;
}

.kontextMenue.kerzenWahl .breiteSchalter {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-top: 10px;
}

.kontextMenue.kerzenWahl .kopfzeile {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 8px;
}

.kontextMenue.kerzenWahl .zu {
    padding: 2px;
}

.kontextMenue button.gefahr:hover {
    color: var(--bad);
}

.kontextMenue button:hover {
    background: var(--panel-soft);
}

.marktHinweis {
    color: var(--warn);
    font-size: 10px;
}

.marktHinweis :deep(.infoTipp), .marktHinweis > :last-child:not(:first-child) {
    margin-left: 4px;
}

.quelleHinweis {
    color: var(--warn);
}

.abgeholtKnopf {
    margin-left: 6px;
    padding: 0 6px;
    border: 1px solid var(--line);
    border-radius: var(--radius-pille);
    background: none;
    color: var(--muted);
    font-size: 10px;
    line-height: 15px;
    cursor: pointer;
    pointer-events: auto;
}
.abgeholtKnopf:hover { color: var(--text); }
.abgeholtKnopf.an {
    border-color: var(--accent);
    color: var(--accent);
}

.journalHinweis {
    color: var(--accent);
    display: inline-flex;
    align-items: center;
    gap: 3px;
}

.indZeile {
    flex-basis: 100%;
    display: flex;
    gap: 8px;
    align-items: center;
    pointer-events: auto;
    width: fit-content;
    padding: 1px 4px;
    border-radius: 4px;
    /* Eigener Hintergrund: sonst verschwimmt die Zeile mit Beschriftungen im Chart. */
    background: rgba(10, 14, 22, 0.72);
}

.indZeile:hover {
    background: rgba(10, 14, 22, 0.92);
}

.indZeile.aus {
    opacity: 0.45;
}

.indName {
    color: var(--text);
}

.indKnoepfe {
    /* Immer sichtbar, nur gedämpft — nur-beim-Darüberfahren fand niemand,
       und am Telefon gibt es kein Darüberfahren. */
    display: inline-flex;
    gap: 2px;
    opacity: 0.55;
}

.indZeile:hover .indKnoepfe {
    opacity: 1;
}

.indKnoepfe button {
    background: transparent;
    border: none;
    color: var(--muted);
    padding: 0 3px;
    font-size: 12px;
    display: inline-flex;
    cursor: pointer;
}

.indKnoepfe button:hover {
    color: var(--text);
}

.legende .sym {
    color: var(--text);
    font-weight: 600;
    font-size: 12px;
}

.legende .tf,
.legende .markt {
    color: var(--muted);
}

.punkt {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--muted);
}

.punkt.open {
    background: var(--good);
}

.punkt.closed {
    background: var(--bad);
}

.hinweis {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 4;
    pointer-events: none;
    color: var(--muted);
    font-size: 12px;
}

.hinweis .erneut {
    margin-left: var(--abstand-2);
}

.hinweis.fehler {
    pointer-events: auto;
    background: rgba(0, 0, 0, 0.35);
}
/* Zahlentermine als Knöpfe: unsichtbar, bis einer den Fokus hat. */
.zahlenTasten {
    position: absolute;
    left: 8px;
    bottom: 34px;
    z-index: 6;
    display: flex;
    flex-direction: column;
    gap: 2px;
    pointer-events: none;
}

.zahlenTasten button {
    pointer-events: auto;
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
    padding: 0;
    border: 0;
}

.zahlenTasten button:focus-visible {
    position: static;
    width: auto;
    height: auto;
    clip-path: none;
    padding: 3px 8px;
    font-size: 12px;
    color: var(--text);
    background: var(--panel);
    border: 1px solid var(--accent);
    border-radius: var(--radius-klein);
}

.kiWahl {
    position: absolute;
    z-index: 6;
    min-width: 200px;
    max-width: 260px;
    padding: 8px 10px;
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: var(--radius-knopf);
    box-shadow: 0 6px 18px rgba(0, 0, 0, 0.45);
    font-size: 12px;
    display: flex;
    flex-direction: column;
    gap: 6px;
}

.kiWahlKopf {
    color: var(--muted);
    font-size: 11px;
    display: flex;
    align-items: center;
    gap: 4px;
}

.kiWahlText {
    color: var(--text);
}

.kiWahlKnoepfe {
    display: flex;
    gap: 6px;
    align-items: center;
}

.kiWahlZu {
    margin-left: auto;
    background: none;
    border: 0;
    color: var(--muted);
    cursor: pointer;
}
</style>
