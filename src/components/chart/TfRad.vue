<script setup>
/*
 * Zeiteinheit am Handy: ein Knopf links neben den Coin-Tabs, der ein Scrollrad aufklappt
 * (statt der Knopfreihe in der Kopfleiste — die frass eine ganze Zeile).
 *
 * Das Rad zeigt nur die FAVORITEN. In der Mitte liegt ein festes grünes Feld: was man
 * dorthin scrollt, wird gewählt, sobald das Rad steht — der Chart wechselt, das Rad
 * bleibt offen (zu: Tipp daneben oder auf das grüne Feld). Ein Tipp auf eine andere
 * Zeile dreht sie in die Mitte. Welche Zeiteinheiten Favoriten sind, legt der Stift
 * unten fest (dieselben wie am PC und im Vollbild, `chartTfFavoriten` im Browser).
 */
import { ref, computed, nextTick, onMounted, onBeforeUnmount } from 'vue'
import { useI18n } from 'vue-i18n'
import { INTERVALLE, INTERVALLE_SICHTBAR } from '../../utils/chart/kerzenQuelle.js'
import { Symbol } from '../basis'

const props = defineProps({
    interval: { type: String, required: true },
    gesperrt: { type: Object, default: () => new Set() },   // Set der Zeiteinheiten, die die Kursquelle nicht kennt
})
const emit = defineEmits(['waehle'])
const { t } = useI18n()

const offen = ref(false)
const bearbeiten = ref(false)
const wurzel = ref(null)
const rad = ref(null)
const mitte = ref(props.interval)      // was gerade im grünen Feld liegt

const FAV_SCHLUESSEL = 'chartTfFavoriten'
function leseFavoriten() {
    try {
        const roh = JSON.parse(localStorage.getItem(FAV_SCHLUESSEL) || 'null')
        const gueltig = Array.isArray(roh) ? roh.filter((i) => INTERVALLE.includes(i)) : []
        if (gueltig.length) return gueltig
    } catch { /* kaputt oder kein Speicher */ }
    return [...INTERVALLE_SICHTBAR]
}
const favoriten = ref(leseFavoriten())
function schalteFavorit(i) {
    const an = favoriten.value.includes(i)
    if (an && favoriten.value.length <= 1) return
    favoriten.value = an ? favoriten.value.filter((x) => x !== i) : [...favoriten.value, i]
    try { localStorage.setItem(FAV_SCHLUESSEL, JSON.stringify(favoriten.value)) } catch { /* kein Speicher */ }
}
// Im Rad: die Favoriten — und die aktuelle Zeiteinheit, falls sie (am PC gewählt) keiner ist;
// sonst läge beim Öffnen etwas anderes im grünen Feld und der Chart spränge um.
const imRad = computed(() => INTERVALLE.filter((i) => favoriten.value.includes(i) || i === props.interval))

function zeileVon(i) { return rad.value?.querySelector(`[data-tf="${i}"]`) }
function zurMitte(i, weich = false) {
    const el = zeileVon(i)
    if (!el || !rad.value) return
    rad.value.scrollTo({ top: el.offsetTop - (rad.value.clientHeight - el.offsetHeight) / 2, behavior: weich ? 'smooth' : 'auto' })
}
function inDerMitte() {
    const r = rad.value
    if (!r) return null
    const m = r.scrollTop + r.clientHeight / 2
    let best = null, abstand = Infinity
    for (const el of r.querySelectorAll('[data-tf]')) {
        const d = Math.abs(el.offsetTop + el.offsetHeight / 2 - m)
        if (d < abstand) { abstand = d; best = el.dataset.tf }
    }
    return best
}
// Gewählt wird erst, wenn das Rad steht — nicht jede Zeile, die beim Drehen durch die Mitte läuft.
let stehtUhr = null
function gescrollt() {
    const i = inDerMitte()
    if (i) mitte.value = i
    clearTimeout(stehtUhr)
    stehtUhr = setTimeout(() => {
        const j = inDerMitte()
        if (j && j !== props.interval && !props.gesperrt.has(j)) emit('waehle', j)
    }, 180)
}
function getippt(i) {
    if (i === mitte.value) { offen.value = false; return }
    zurMitte(i, true)
}

async function umschalten() {
    offen.value = !offen.value
    bearbeiten.value = false
    if (!offen.value) return
    favoriten.value = leseFavoriten()
    mitte.value = props.interval
    await nextTick()
    zurMitte(props.interval)
}
async function schalteBearbeiten() {
    bearbeiten.value = !bearbeiten.value
    if (bearbeiten.value) return
    mitte.value = props.interval
    await nextTick()
    zurMitte(props.interval)
}
function draussen(e) { if (offen.value && wurzel.value && !wurzel.value.contains(e.target)) offen.value = false }
onMounted(() => document.addEventListener('pointerdown', draussen))
onBeforeUnmount(() => { document.removeEventListener('pointerdown', draussen); clearTimeout(stehtUhr) })
</script>

<template>
    <div ref="wurzel" class="tfRad">
        <button type="button" class="knopf" :class="{ an: offen }" aria-haspopup="listbox" :aria-expanded="offen"
            :title="t('chart.zeiteinheit')" :aria-label="t('chart.zeiteinheit') + ': ' + interval" @click="umschalten">
            {{ interval }} <Symbol name="runter" :groesse="12" />
        </button>
        <div v-if="offen" class="aufklapp">
            <!-- Favoriten festlegen: alle Zeiteinheiten mit Stern -->
            <div v-if="bearbeiten" class="liste">
                <button v-for="i in INTERVALLE" :key="i" type="button" class="favZeile" :class="{ an: favoriten.includes(i) }"
                    :disabled="favoriten.includes(i) && favoriten.length <= 1" :aria-pressed="favoriten.includes(i)"
                    :title="t(favoriten.includes(i) ? 'chart.tfFavoritWeg' : 'chart.tfFavoritHinzu')" @click="schalteFavorit(i)">
                    <span>{{ i }}</span><Symbol name="stern" :gefuellt="favoriten.includes(i)" />
                </button>
            </div>
            <div v-else class="radRahmen">
                <div class="feld" aria-hidden="true"></div>
                <div ref="rad" class="rad" role="listbox" :aria-label="t('chart.zeiteinheit')" @scroll.passive="gescrollt">
                    <button v-for="i in imRad" :key="i" type="button" class="zeile" :data-tf="i" role="option"
                        :class="{ mitte: i === mitte, gesperrt: gesperrt.has(i) }" :aria-selected="i === interval"
                        :title="gesperrt.has(i) ? t('chart.quelle.tfFehlt') : ''" @click="getippt(i)">{{ i }}</button>
                </div>
            </div>
            <button type="button" class="fuss" :class="{ an: bearbeiten }" :aria-pressed="bearbeiten" @click="schalteBearbeiten">
                <Symbol :name="bearbeiten ? 'haken' : 'stern'" :groesse="13" /> {{ t(bearbeiten ? 'chart.tfRad.fertig' : 'chart.tfRad.favoriten') }}
            </button>
        </div>
    </div>
</template>

<style scoped>
.tfRad {
    position: relative;
    flex: 0 0 auto;
}

.knopf {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-width: 46px;
    justify-content: center;
    padding: 4px 8px;
    border: 1px solid var(--accent-rand);
    border-radius: var(--radius-klein);
    background: var(--accent-flaeche);
    color: var(--accent);
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
}

.aufklapp {
    position: absolute;
    top: calc(100% + 4px);
    left: 0;
    z-index: 45;
    width: 112px;
    border: 1px solid var(--line-stark);
    border-radius: 10px;
    background: var(--panel);
    box-shadow: var(--schatten);
    overflow: hidden;
}

/* Rad: fünf Zeilen sichtbar, die mittlere liegt im grünen Feld; oben und unten läuft es aus. */
.radRahmen {
    --zeile: 40px;
    position: relative;
    height: calc(var(--zeile) * 5);
}

.feld {
    position: absolute;
    left: 8px;
    right: 8px;
    top: calc(var(--zeile) * 2);
    height: var(--zeile);
    border: 1px solid var(--accent);
    border-radius: 8px;
    background: var(--accent-flaeche);
    pointer-events: none;
}

.rad {
    position: relative;
    height: 100%;
    padding: calc(var(--zeile) * 2) 0;
    overflow-y: auto;
    scroll-snap-type: y mandatory;
    scrollbar-width: none;
    overscroll-behavior: contain;
    -webkit-mask-image: linear-gradient(to bottom, transparent, #000 32%, #000 68%, transparent);
    mask-image: linear-gradient(to bottom, transparent, #000 32%, #000 68%, transparent);
}

.rad::-webkit-scrollbar {
    display: none;
}

.zeile {
    display: block;
    width: 100%;
    height: var(--zeile);
    border: none;
    background: transparent;
    color: var(--muted);
    font-size: 15px;
    text-align: center;
    scroll-snap-align: center;
    cursor: pointer;
}

.zeile.mitte {
    color: var(--accent);
    font-size: 17px;
    font-weight: 700;
}

.zeile.gesperrt {
    opacity: 0.35;
}

.liste {
    max-height: 200px;
    overflow-y: auto;
    padding: 4px;
}

.favZeile {
    display: flex;
    align-items: center;
    justify-content: space-between;
    width: 100%;
    padding: 7px 10px;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: var(--muted);
    font-size: 14px;
    cursor: pointer;
}

.favZeile.an {
    color: var(--text);
}

.favZeile.an :deep(svg) {
    color: var(--warn);
}

.favZeile:disabled {
    opacity: 0.6;
}

.fuss {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    width: 100%;
    padding: 7px 4px;
    border: none;
    border-top: 1px solid var(--line);
    background: transparent;
    color: var(--muted);
    font-size: 11px;
    cursor: pointer;
}

.fuss.an {
    color: var(--accent);
}
</style>
