<script setup>
/**
 * Kleines „i" mit Erklärung: Vorschau bei Mouseover; Anklicken (PC und Telefon)
 * hält die Box fest, sie scrollt bei langem Text, Klick daneben schliesst.
 *
 * DIE Art, ab jetzt eine Erklärung an ein einzelnes Element zu hängen.
 * Abgrenzung, damit die beiden Sorten Text nicht durcheinandergeraten:
 *
 *   `title=` sagt, was das Bedienelement IST („Neu laden", „Schliessen").
 *   `InfoTipp` sagt, was die Zahl BEDEUTET.
 *
 * Deshalb bleiben die vorhandenen `title=`-Attribute an nackten Icon-Knöpfen
 * bestehen: sie sind der einzige Name dieser Knöpfe und müssen auch dann noch
 * da sein, wenn jemand die erweiterten Infos abschaltet.
 *
 * Bewusst eine eigene Komponente statt einer Tooltip-Bibliothek:
 *   1. Deklarativ: ein `v-if` auf dem Element nimmt die Erklärung mit, es
 *      gibt keine imperativen Instanzen, die man beim Ausblenden aufräumen
 *      müsste.
 *   2. Ohne Netz: alles liegt im Paket, die Hilfetexte verschwinden nicht,
 *      wenn ein CDN fehlt — die richtige Ausfallart für eine lokale App.
 *   3. Kein HTML-Pfad: `white-space: pre-line` macht aus einem `\n` in der
 *      Übersetzung einen Umbruch; übersetzter Text geht nie durch `innerHTML`.
 *
 * Positionierung ohne Bibliothek: Teleport an den Körper und feste Position aus
 * `getBoundingClientRect()`. Nötig, weil Kachelköpfe und Einstellungszeilen
 * ihren Überlauf abschneiden — dasselbe Muster und derselbe Grund wie bei
 * `PageInfo.vue` und `RadarOverlay.vue`.
 *
 * Schlüssel-Konvention für die Texte:
 *   - Element hat schon einen Beschriftungsschlüssel `X` → Erklärung `XInfo`.
 *   - Sonst `<seitennamensraum>.info.<element>`.
 * Bestehende Schlüssel werden NICHT umbenannt; `schluessel` wird explizit
 * übergeben, alte Namen wie `dashboard.cumulativePnlTooltip` bleiben gültig.
 *
 * INHALTSREGEL — das hier ist Lernwissen, keine Rechenanleitung:
 *   Ein Info-Tipp sagt, WAS der Wert zeigt, in WELCHEM Zusammenhang man ihn
 *   beim Traden ansieht und WAS sich daraus ableiten lässt (und was nicht).
 *   Er sagt NICHT, wie der Wert im Detail berechnet wird oder woher er
 *   stammt — das steht bereits ausführlich in der grossen Anleitung
 *   (`PageInfo.vue`, Knopf oben rechts) und würde hier nur doppelt stehen.
 *   Zwei Sätze reichen fast immer: einer für die Bedeutung, einer für die
 *   Schlussfolgerung.
 */
import { ref, computed, onBeforeUnmount } from 'vue'
import { useI18n } from 'vue-i18n'
import { erweiterteInfos } from '../composables/useErweiterteInfos.js'
import { useIstTelefon } from '../utils/geraet.js'
import { ebeneAuf, ebeneZu } from '../composables/useZurueckGeste.js'
import Symbol from '@/components/basis/Symbol.vue'

const props = defineProps({
    /** i18n-Schlüssel des Erklärtexts. */
    schluessel: { type: String, default: '' },
    /** Literaltext — Notausgang für berechnete Prosa. Schlägt `schluessel`. */
    text: { type: String, default: '' },
    /** 'auto' | 'oben' | 'unten' */
    platz: { type: String, default: 'auto' },
    /** Breitere Box für längere Erklärungen. */
    breit: { type: Boolean, default: false },
    /** Pflichthinweis (Anbieterbedingungen): bleibt auch bei abgeschalteten erweiterten Infos sichtbar. */
    immer: { type: Boolean, default: false },
})

const { t, te } = useI18n()
const istTelefon = useIstTelefon()

const ausloeser = ref(null)
const box = ref(null)
const offen = ref(false)
/*
 * Festgehalten = angeklickt. Dann bleibt die Box stehen, man kann darin
 * scrollen, und erst ein Klick daneben (oder Esc / Android-Zurück) schliesst
 * sie. Ohne Klick ist es nur die Vorschau beim Darüberfahren am PC.
 */
const fest = ref(false)
const pos = ref({ top: 0, left: 0, kippt: false, maxH: 400 })
let oeffnenTimer = null
let schliessTimer = null
let ebeneOffen = false

/*
 * `te()` vor `t()` ist Pflicht, nicht Vorsicht: `t()` gibt bei fehlendem
 * Schlüssel den Schlüssel selbst zurück, und `missingWarn: false` in
 * `src/i18n/index.js` verschluckt jede Warnung. Genau so stand jahrelang
 * „info.coinRadar.caveat" wörtlich in der Oberfläche. Fehlt der Text, kommt
 * hier gar kein Symbol — dann darf Markup auch vor seiner Übersetzung
 * existieren, ohne dass jemand einen nackten Schlüssel zu sehen bekommt.
 */
const inhalt = computed(() => {
    if (props.text) return props.text
    if (!props.schluessel) return ''
    return te(props.schluessel) ? t(props.schluessel) : ''
})

const zeigen = computed(() => (props.immer || erweiterteInfos.value) && !!inhalt.value)

const BREITE = 320
const BREITE_GROSS = 480
const RAND = 8
const MAX_HOEHE = 420

function messen() {
    const el = ausloeser.value
    if (!el) return
    const r = el.getBoundingClientRect()
    const breite = Math.min(props.breit ? BREITE_GROSS : BREITE, window.innerWidth - 2 * RAND)
    // Waagerecht mittig über dem Symbol, aber in den Bildschirm geklemmt —
    // sonst hängt die Box an einer Kachel ganz rechts zur Hälfte draussen.
    let left = r.left + r.width / 2 - breite / 2
    left = Math.max(RAND, Math.min(left, window.innerWidth - breite - RAND))
    // Oben oder unten — dort, wo mehr Platz ist (oben bevorzugt). Die Höhe
    // wird auf den Platz begrenzt; was nicht passt, scrollt in der Box. So
    // ragt kein Text mehr über den Bildschirmrand hinaus.
    const oben = r.top - 2 * RAND
    const unten = window.innerHeight - r.bottom - 2 * RAND
    const kippt = props.platz === 'unten' || (props.platz !== 'oben' && oben < 220 && unten > oben)
    const maxH = Math.max(80, Math.min(MAX_HOEHE, kippt ? unten : oben))
    pos.value = { top: kippt ? r.bottom + RAND : r.top - RAND, left, kippt, maxH }
}

// Ein offenes natives <dialog> liegt in der obersten Ebene des Browsers —
// eine an <body> gehängte Box läge darunter, egal welcher z-index. Liegt das
// Symbol in einem Dialog, hängt die Box deshalb dort an (S8, Trade-Detail).
const ziel = ref('body')

function auf() {
    clearTimeout(schliessTimer)
    if (!zeigen.value || offen.value) return
    ziel.value = ausloeser.value?.closest('dialog[open]') || 'body'
    messen()
    offen.value = true
    // Eine feste Position, die beim Öffnen berechnet wurde, wandert mit, wenn
    // darunter gescrollt wird — dann lieber schliessen. Scrollen IN der Box
    // zählt natürlich nicht.
    window.addEventListener('scroll', beiScroll, true)
    window.addEventListener('resize', zu)
}

function festhalten() {
    auf()
    if (!offen.value || fest.value) return
    fest.value = true
    // Erst im nächsten Takt: sonst fängt der Zuhörer den Klick, der gerade
    // geöffnet hat.
    setTimeout(() => {
        if (!fest.value) return
        document.addEventListener('pointerdown', beiKlickDaneben, true)
    }, 0)
    if (!ebeneOffen) { ebeneAuf(zu); ebeneOffen = true }   // Android-Zurück schliesst die Box
}

function zu() {
    clearTimeout(oeffnenTimer)
    clearTimeout(schliessTimer)
    if (!offen.value) return
    offen.value = false
    fest.value = false
    window.removeEventListener('scroll', beiScroll, true)
    window.removeEventListener('resize', zu)
    document.removeEventListener('pointerdown', beiKlickDaneben, true)
    if (ebeneOffen) { ebeneOffen = false; ebeneZu(zu) }
}

function drin(ziel) {
    return !!ziel && (box.value?.contains(ziel) || ausloeser.value?.contains(ziel))
}

function beiScroll(e) {
    if (box.value && box.value.contains(e.target)) return
    zu()
}

function beiKlickDaneben(e) {
    if (drin(e.target)) return
    zu()
}

/* Vorschau beim Darüberfahren (nur mit Maus) — man darf mit dem Zeiger in die
   Box wechseln, um dort zu scrollen; kurze Gnadenfrist dafür. */
function betreten() {
    if (istTelefon.value) return
    clearTimeout(schliessTimer)
    clearTimeout(oeffnenTimer)
    // Kurze Verzögerung: sonst blitzt die Box auf, wenn der Zeiger das Symbol
    // nur überquert, um woandershin zu kommen.
    oeffnenTimer = setTimeout(auf, 120)
}

function verlassen() {
    clearTimeout(oeffnenTimer)
    if (fest.value) return
    clearTimeout(schliessTimer)
    schliessTimer = setTimeout(zu, 180)
}

function boxBetreten() {
    clearTimeout(schliessTimer)
}

function tippen() {
    // Anklicken hält die Box fest; ein zweiter Klick aufs „i" schliesst sie.
    if (fest.value) zu()
    else festhalten()
}

function fokusWeg(e) {
    if (fest.value || drin(e.relatedTarget)) return
    zu()
}

onBeforeUnmount(zu)
</script>

<template>
    <span v-if="zeigen" ref="ausloeser" class="infoTipp" tabindex="0" role="note"
        @mouseenter="betreten" @mouseleave="verlassen" @blur="fokusWeg"
        @click.stop="tippen" @keydown.enter.prevent="tippen" @keydown.space.prevent="tippen" @keydown.esc="zu">
        <Symbol name="info" />

        <Teleport :to="ziel">
            <span v-if="offen" ref="box" class="infoTippBox" :class="{ 'infoTippBox--breit': breit, 'infoTippBox--unten': pos.kippt, 'infoTippBox--fest': fest }"
                :style="{ top: pos.top + 'px', left: pos.left + 'px', maxHeight: pos.maxH + 'px' }"
                @mouseenter="boxBetreten" @mouseleave="verlassen" @pointerdown="festhalten" @click.stop>{{ inhalt }}</span>
        </Teleport>
    </span>
</template>

<style scoped>
/* Neutral, nicht bernstein: Bernstein heisst in dieser App „lies das, bevor du
   dich darauf verlässt" (Info-Tafel, Beta-Marke). Hundert bernsteinfarbene
   Symbole würden dieses Signal ersäufen. */
.infoTipp {
    display: inline-flex;
    align-items: center;
    color: var(--leise);
    font-size: 0.85rem;
    line-height: 1;
    cursor: help;
    outline: none;
    flex: 0 0 auto;
    /* Abstand zum Text davor — an Feldtiteln klebte das „i" am letzten Buchstaben */
    margin-left: 0.3em;
}

.infoTipp:hover,
.infoTipp:focus-visible {
    color: var(--accent);
}

.infoTipp:focus-visible {
    box-shadow: 0 0 0 2px var(--accent);
    border-radius: 50%;
}
</style>

<style>
/* Nicht scoped: die Box hängt per Teleport am Körper und läge sonst ausserhalb
   der Reichweite der Attributauswahl. */
.infoTippBox {
    position: fixed;
    z-index: 2100;
    width: 320px;
    max-width: calc(100vw - 16px);
    transform: translateY(-100%);
    background: var(--panel-hoch);
    border: 1px solid var(--line-stark);
    border-radius: var(--radius-klein);
    box-shadow: var(--schatten);
    padding: 0.7rem 0.85rem;
    color: var(--text);
    /* Bewusst deutlich grösser als der Rest der Oberfläche: das hier ist
       Lerntext zum Durchlesen, nicht ein Kürzel zum kurzen Überfliegen. */
    font-size: 0.98rem;
    font-weight: 400;
    line-height: 1.55;
    /* Ein `\n` in der Übersetzung wird zum Umbruch — kein HTML im Spiel. */
    white-space: pre-line;
    /* Langer Text scrollt in der Box, statt über den Bildschirm zu ragen;
       das Mausrad am Ende soll nicht die Seite darunter mitreissen. */
    overflow-y: auto;
    overscroll-behavior: contain;
    -webkit-overflow-scrolling: touch;
    cursor: auto;
}

/* Angeklickt: dezenter Akzentrand als Zeichen, dass sie stehen bleibt. */
.infoTippBox--fest {
    border-color: var(--accent);
}

.infoTippBox--breit {
    width: 480px;
}

/* Nach unten gekippt: dann keine Verschiebung um die eigene Höhe. */
.infoTippBox--unten {
    transform: none;
}
</style>
