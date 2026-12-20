<script setup>
/**
 * Errechnete Stände der Bitunix-Unterkonten, getrennt vom Kontostand des
 * Hauptkontos. Bitunix gibt sie nicht heraus; gerechnet wird ab einem Stand,
 * den der Nutzer festlegt und hier jederzeit korrigieren kann
 * (`shared/kontostand.js` `unterkontoStand`).
 */
import { computed, ref, onMounted, nextTick, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import dayjs from '../../utils/journal/zeit.js'
import { gewaehlteBoerse } from '../../stores/filters.js'
import { tradeZeitzone } from '../../stores/ui.js'
import { incomingPositions } from '../../stores/journal/offenePositionen.js'
import { unterkontoErgebnisse } from '../../stores/accountBalance.js'
import { unterkonten, ladeUnterkonten, setzeUnterkontoStand, setzeUnterkontoName } from '../../stores/journal/unterkonto.js'
import { unterkontoStand } from '../../../shared/kontostand.js'
import { formGeld2 } from '../../utils/journal/format.js'
import Symbol from '@/components/basis/Symbol.vue'
import Dialog from '@/components/basis/Dialog.vue'
import Knopf from '@/components/basis/Knopf.vue'
import { lokalListe, lokalSchreiben } from '../../stores/app/ablage.js'
import InfoTipp from '@/components/InfoTipp.vue'

const { t } = useI18n()
onMounted(ladeUnterkonten)

const sichtbar = computed(() => (gewaehlteBoerse.value || 'bitunix') === 'bitunix' && unterkonten.value.length > 0)
const zeilen = computed(() => unterkonten.value.map((k) => {
    const stand = unterkontoStand({
        uid: k.uid,
        konto: k.betrag == null ? null : k,
        ergebnisse: unterkontoErgebnisse.value[k.uid],
        positionen: incomingPositions,
    })
    return {
        uid: k.uid,
        name: k.name || '',
        stand,
        seit: stand ? dayjs.unix(k.seit).tz(tradeZeitzone.value || 'Europe/Brussels').format('DD.MM.YYYY HH:mm') : '',
    }
}))

/**
 * Einmal je Unterkonto und Gerät: der Hinweis, dass Bitunix weder den Stand
 * noch Überträge zwischen den Konten liefert. Ohne ihn hält man die
 * errechnete Zahl für abgeglichen.
 */
const GESEHEN = 'at.journal.unterkontoHinweis'
const neuOffen = ref(false)
const neue = ref([])
watch(() => sichtbar.value && unterkonten.value.map(k => k.uid).join(','), (liste) => {
    if (!liste) return
    const gesehen = new Set(lokalListe(GESEHEN))
    const frisch = unterkonten.value.filter(k => !gesehen.has(k.uid))
    if (!frisch.length) return
    neue.value = frisch.map(k => k.name || k.uid)
    neuOffen.value = true
}, { immediate: true })
function hinweisGelesen() {
    neuOffen.value = false
    lokalSchreiben(GESEHEN, [...new Set([...lokalListe(GESEHEN), ...unterkonten.value.map(k => k.uid)])].join(','))
}

const offenUid = ref('')
const eingabe = ref('')
const nameEingabe = ref('')
const fehler = ref('')
const speichert = ref(false)
const feld = ref(null)

async function bearbeite(z) {
    offenUid.value = z.uid
    eingabe.value = z.stand ? z.stand.aktuell.toFixed(2) : ''
    nameEingabe.value = z.name
    fehler.value = ''
    await nextTick()
    const el = Array.isArray(feld.value) ? feld.value[0] : feld.value
    el?.focus()
    el?.select()
}
function schliesse() {
    offenUid.value = ''
    fehler.value = ''
}
/**
 * `betrag === null` entfernt den Stand. Ein leeres oder unverändertes
 * Betragsfeld lässt ihn stehen (nur der Name wird gespeichert) — sonst finge
 * die Rechnung bei jeder Umbenennung neu an.
 */
async function speichere(uid, betrag) {
    if (speichert.value) return
    const z = zeilen.value.find(x => x.uid === uid)
    let neuerStand
    if (betrag === null) {
        neuerStand = null
    } else if (String(betrag).trim() !== '' && String(betrag).trim() !== (z?.stand ? z.stand.aktuell.toFixed(2) : '')) {
        const wert = Number(String(betrag).trim().replace(',', '.'))
        if (!Number.isFinite(wert) || wert < 0) {
            fehler.value = t('journalKonto.fehler')
            return
        }
        // Eingetragen wird der Stand JETZT, also samt offenem Ergebnis; die
        // Rechnung zählt das offene Ergebnis wieder dazu.
        // …und was die offene Position schon gekostet hat (Gebühr, Funding)
        const leer = unterkontoStand({ uid, konto: { betrag: 0, seit: 0 }, ergebnisse: [], positionen: incomingPositions })
        const offen = leer.unrealisiert + leer.offenVerbucht
        // Kleiner als das offene Ergebnis kann der Stand nicht sein: nicht
        // stillschweigend auf 0 klemmen, das verfälschte die Rechnung.
        if (wert - offen < 0) {
            fehler.value = t('journalKonto.fehler')
            return
        }
        neuerStand = wert - offen
    }
    speichert.value = true
    try {
        if (betrag !== null && nameEingabe.value.trim() !== (z?.name || '')) await setzeUnterkontoName(uid, nameEingabe.value)
        if (neuerStand !== undefined) await setzeUnterkontoStand(uid, neuerStand)
        schliesse()
    } catch (e) {
        fehler.value = e?.response?.data?.error || t('journalKonto.fehler')
    } finally {
        speichert.value = false
    }
}
const vorzeichen = (x) => (x >= 0 ? '+' : '')
</script>

<template>
    <div v-if="sichtbar" class="uk">
        <div class="uk-titel">
            <span>{{ t('journalKonto.karteTitel') }}</span>
            <span class="uk-marke">{{ t('journalKonto.errechnet') }}</span>
            <InfoTipp schluessel="journalKonto.hinweis" />
        </div>
        <div v-for="z in zeilen" :key="z.uid" class="uk-konto">
            <div class="uk-zeile">
                <span class="uk-uid" :class="{ zahl: !z.name }" :title="z.uid">{{ z.name || z.uid }}</span>
                <span v-if="z.stand" class="uk-wert zahl at-fett">{{ formGeld2(z.stand.aktuell) }}</span>
                <span v-else class="uk-leer">{{ t('journalKonto.ohneStand') }}</span>
                <button type="button" class="uk-stift" :title="t(z.stand ? 'journalKonto.aendern' : 'journalKonto.festlegen')"
                    :aria-label="t(z.stand ? 'journalKonto.aendern' : 'journalKonto.festlegen')" @click="offenUid === z.uid ? schliesse() : bearbeite(z)">
                    <Symbol name="stift" :groesse="14" />
                </button>
            </div>
            <div v-if="z.stand && offenUid !== z.uid" class="uk-seit">
                {{ t('journalKonto.seit', { datum: z.seit, n: z.stand.trades, pnl: vorzeichen(z.stand.realisiert + z.stand.unrealisiert) + formGeld2(z.stand.realisiert + z.stand.unrealisiert) }) }}
            </div>
            <form v-if="offenUid === z.uid" class="uk-form" @submit.prevent="speichere(z.uid, eingabe)">
                <label class="uk-label" :for="'ukn-' + z.uid">{{ t('journalKonto.name', { uid: z.uid }) }}</label>
                <input :id="'ukn-' + z.uid" v-model="nameEingabe" type="text" maxlength="40" class="at-feld klein" autocomplete="off" @keydown.esc="schliesse">
                <label class="uk-label" :for="'uk-' + z.uid">{{ t('journalKonto.eingabe') }}</label>
                <input :id="'uk-' + z.uid" ref="feld" v-model="eingabe" type="text" inputmode="decimal" class="at-feld klein" autocomplete="off" @keydown.esc="schliesse">
                <div v-if="fehler" class="at-schlecht uk-fehler">{{ fehler }}</div>
                <div class="uk-knoepfe">
                    <button type="submit" class="uk-knopf haupt" :disabled="speichert">{{ t('journalKonto.speichern') }}</button>
                    <button type="button" class="uk-knopf" @click="schliesse">{{ t('journalKonto.abbrechen') }}</button>
                    <button v-if="z.stand" type="button" class="uk-knopf" :disabled="speichert" @click="speichere(z.uid, null)">{{ t('journalKonto.entfernen') }}</button>
                </div>
            </form>
        </div>
        <Dialog :model-value="neuOffen" :titel="t('journalKonto.neuTitel')" breite="34rem" @zu="hinweisGelesen">
            <p class="uk-neu">{{ t('journalKonto.neuKonto', { konten: neue.join(', ') }, neue.length) }}</p>
            <p class="uk-neu">{{ t('journalKonto.neuStand') }}</p>
            <p class="uk-neu">{{ t('journalKonto.neuUebertrag') }}</p>
            <template #fuss><Knopf art="haupt" @click="hinweisGelesen">{{ t('journalKonto.neuOk') }}</Knopf></template>
        </Dialog>
    </div>
</template>

<style scoped>
.uk-neu {
    margin: 0 0 0.7rem;
    font-size: 0.92rem;
    line-height: 1.5;
}

.uk {
    margin-top: 0.7rem;
    padding-top: 0.6rem;
    border-top: 1px solid var(--line);
    font-size: 0.85rem;
}

.uk-titel {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    margin-bottom: 0.3rem;
    font-size: 0.72rem;
    font-weight: 700;
    letter-spacing: 0.07em;
    text-transform: uppercase;
    color: var(--muted);
}

.uk-marke {
    padding: 0 0.35rem;
    border: 1px solid var(--line);
    border-radius: var(--radius-klein);
    font-weight: 500;
    letter-spacing: 0;
    text-transform: none;
}

.uk-konto + .uk-konto {
    margin-top: 0.35rem;
}

.uk-zeile {
    display: flex;
    align-items: center;
    gap: 0.5rem;
}

.uk-uid {
    color: var(--muted);
}

.uk-wert,
.uk-leer {
    margin-left: auto;
}

.uk-leer,
.uk-seit {
    font-size: 0.76rem;
    color: var(--muted);
}

.uk-stift {
    display: inline-flex;
    padding: 0.2rem;
    border: 1px solid var(--line);
    border-radius: var(--radius-klein);
    background: var(--panel-soft);
    color: var(--muted);
    cursor: pointer;
}

.uk-stift:hover {
    color: var(--accent);
    border-color: var(--accent-rand);
}

.uk-form {
    display: grid;
    gap: 0.3rem;
    margin-top: 0.3rem;
}

.uk-label,
.uk-fehler {
    font-size: 0.76rem;
}

.uk-label {
    color: var(--muted);
}

.uk-knoepfe {
    display: flex;
    flex-wrap: wrap;
    gap: 0.35rem;
}

.uk-knopf {
    padding: 0.2rem 0.55rem;
    border: 1px solid var(--line);
    border-radius: var(--radius-klein);
    background: var(--panel-soft);
    color: var(--text);
    font-size: 0.8rem;
    cursor: pointer;
}

.uk-knopf.haupt {
    border-color: var(--accent-rand);
    color: var(--accent);
}

.uk-knopf:disabled {
    cursor: wait;
    opacity: 0.6;
}
</style>
