<script setup>
/**
 * Seitenleiste „Coin Info" (06.12.2026): Infotafel zum offenen Coin —
 * Kurzbeschreibung, Kennzahlen, Allzeithoch/-tief, eine kurze gemessene
 * Einschätzung und, wenn vorhanden, das Fazit der KI-Recherche.
 *
 * Kostenlos beim Öffnen: Stammdaten (`/api/coin-radar/coin-info`, CoinGecko,
 * 24 h Vorrat) und Projekt-Lage (`/api/coin-radar/ansicht/lage`, Warnsignale
 * und eine gespeicherte Recherche). Fehlt das Genesis-Datum, kommt der erste
 * Handelstag aus dem Tagesverlauf (`/api/coin-radar/ansicht/verlauf`, 30 min
 * Vorrat). Die KI-Recherche (Perplexity) kostet und läuft nur per Knopf —
 * dieselbe wie in der Coin-Ansicht, ihr Ergebnis bleibt 24 h für beide.
 * Die ganze Coin-Ansicht öffnet ein Link ins Coin-Radar.
 */
import { ref, computed, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import axios from 'axios'
import { Knopf, Kreisel } from '../basis'
import QuelleAus from '../quellen/QuelleAus.vue'
import RadarQuellen from '../hype/RadarQuellen.vue'
import { useCoinFormat } from '../../composables/useCoinFormat.js'
import { aktieVon } from '../../utils/chart/aktienKontext.js'
import { alterMonate } from '../../utils/coinAnsicht.js'
import { kurzText, einschaetzung, extremwert } from '../../utils/chart/coinInfoTafel.js'

const props = defineProps({
    panel: { type: Object, required: true },
})
const { t } = useI18n()
const { kurs, prozent, usd, gross, datum, anteil } = useCoinFormat()
const aktie = computed(() => aktieVon(props.panel))

const info = ref(undefined)       // Objekt | null (CoinGecko kennt es nicht) | undefined (noch nichts)
const aus = ref(null)
const lage = ref(null)
const ersterTag = ref(null)
const laedt = ref(false)
const fehler = ref('')
const recherche = ref(false)
const rechercheFehler = ref('')
let nr = 0

async function lade() {
    const meine = ++nr
    const symbol = props.panel.symbol
    info.value = undefined; aus.value = null; lage.value = null; ersterTag.value = null
    fehler.value = ''; rechercheFehler.value = ''
    if (!symbol || aktie.value) return
    laedt.value = true
    const [ci, lg] = await Promise.allSettled([
        axios.get('/api/coin-radar/coin-info', { params: { symbol } }),
        axios.get('/api/coin-radar/ansicht/lage', { params: { symbol }, timeout: 30000 }),
    ])
    if (meine !== nr) return
    if (ci.status === 'fulfilled') {
        if (ci.value.data?.aus) aus.value = ci.value.data
        else info.value = ci.value.data?.info ?? null
    } else fehler.value = ci.reason?.response?.data?.error || ci.reason?.message || ''
    if (lg.status === 'fulfilled' && !lg.value.data?.aus) lage.value = lg.value.data
    laedt.value = false
    // Ohne Genesis-Datum: erster Handelstag an der Börse (nur jüngere Coins haben einen).
    if (info.value !== undefined && !info.value?.genesis) {
        try {
            const { data } = await axios.get('/api/coin-radar/ansicht/verlauf', { params: { symbol }, timeout: 30000 })
            if (meine === nr && data?.ersterTag) ersterTag.value = data.ersterTag
        } catch { /* ohne Alter */ }
    }
}
watch(() => props.panel.symbol, lade, { immediate: true })

async function starteRecherche() {
    if (recherche.value) return
    const meine = nr
    recherche.value = true
    rechercheFehler.value = ''
    try {
        const { data } = await axios.post('/api/coin-radar/ansicht/lage/recherche', { symbol: props.panel.symbol }, { timeout: 120000 })
        if (meine === nr && lage.value) lage.value = { ...lage.value, recherche: { ...lage.value.recherche, ergebnis: data } }
    } catch (e) {
        if (meine === nr) rechercheFehler.value = e.response?.data?.error || e.message
    } finally { recherche.value = false }
}

const m = computed(() => info.value?.markt || {})
const beschreibung = computed(() => kurzText(info.value?.beschreibung, 260))
const kategorien = computed(() => (info.value?.kategorien || []).slice(0, 3))
const alter = computed(() => {
    const seit = info.value?.genesis || ersterTag.value
    const mon = alterMonate(seit)
    if (mon == null) return null
    const wie = mon < 24 ? t('chart.coinInfo.alterMonate', { n: mon }, mon) : t('chart.coinInfo.alterJahre', { n: Math.floor(mon / 12) }, Math.floor(mon / 12))
    return { datum: datum(seit), wie, art: info.value?.genesis ? 'genesis' : 'handel' }
})
const umlaufText = computed(() => {
    const um = m.value.umlauf, max = m.value.hoechst ?? m.value.gesamt
    if (!um) return '—'
    if (m.value.hoechstUnbegrenzt) return `${gross(um)} · ${t('chart.coinInfo.unbegrenzt')}`
    return max && max >= um ? `${gross(um)} / ${gross(max)} (${anteil((um / max) * 100, 0)})` : gross(um)
})
const kennzahlen = computed(() => [
    { id: 'rang', wert: info.value?.marketCapRang ? '#' + info.value.marketCapRang : '—' },
    { id: 'kurs', wert: m.value.preisUsd ? kurs(m.value.preisUsd) + ' $' : '—' },
    { id: 'marktkap', wert: usd(m.value.marktkapUsd) },
    { id: 'fdv', wert: usd(m.value.fdvUsd) },
    { id: 'umsatz', wert: usd(m.value.umsatz24hUsd) },
    { id: 'umlauf', wert: umlaufText.value },
])
const leistung = computed(() => [
    { id: 't7', wert: m.value.aenderung7dPct },
    { id: 't30', wert: m.value.aenderung30dPct },
    { id: 'j1', wert: m.value.aenderung1jPct },
].filter((x) => x.wert != null))
const ath = computed(() => extremwert(m.value.preisUsd, m.value.athUsd, m.value.athAm))
const atl = computed(() => extremwert(m.value.preisUsd, m.value.atlUsd, m.value.atlAm))
const punkte = computed(() => einschaetzung(info.value, lage.value, { ersterTag: ersterTag.value }))
const fazit = computed(() => lage.value?.recherche?.ergebnis?.fazit || '')
const fazitAm = computed(() => lage.value?.recherche?.ergebnis?.erstelltAm || null)
const rechercheMoeglich = computed(() => Boolean(lage.value?.recherche?.moeglich))
const ansichtUrl = computed(() => '/coin-radar?symbol=' + encodeURIComponent(props.panel.symbol || ''))
</script>

<template>
    <div class="coinInfo">
        <div v-if="aktie" class="leise">{{ t('chart.coinInfo.nurKrypto') }}</div>
        <div v-else-if="laedt" class="mitte"><Kreisel :groesse="22" :titel="t('chart.coinInfo.laedt')" /></div>
        <QuelleAus v-else-if="aus" :aus="aus" klein />
        <div v-else-if="fehler" class="schlecht">{{ fehler }}</div>
        <div v-else-if="info === null" class="leise">{{ t('chart.coinInfo.unbekannt') }}</div>

        <template v-else-if="info">
            <!-- Kopf -->
            <div class="kopf">
                <div class="name"><strong>{{ info.name }}</strong> <span class="leise">{{ info.symbol }}</span></div>
                <div v-if="kategorien.length" class="chips">
                    <span v-for="k in kategorien" :key="k" class="chip">{{ k }}</span>
                </div>
            </div>
            <p v-if="beschreibung" class="beschreibung">{{ beschreibung }}</p>

            <!-- Kennzahlen -->
            <div class="raster">
                <div v-if="alter" class="feld breit">
                    <span class="lab">{{ t('chart.coinInfo.k.' + alter.art) }}</span>
                    <span class="wert">{{ alter.datum }} <span class="leise">· {{ alter.wie }}</span></span>
                </div>
                <div v-for="k in kennzahlen" :key="k.id" class="feld" :class="{ breit: k.id === 'umlauf' }">
                    <span class="lab">{{ t('chart.coinInfo.k.' + k.id) }}</span>
                    <span class="wert">{{ k.wert }}</span>
                </div>
            </div>

            <!-- Allzeithoch / -tief -->
            <div class="extreme">
                <div v-if="ath" class="extrem">
                    <span class="lab">{{ t('chart.coinInfo.ath') }}</span>
                    <span class="wert">{{ kurs(ath.wert) }} $</span>
                    <span class="leise">{{ datum(ath.am) }}<template v-if="ath.abstandPct != null"> · <span :class="ath.abstandPct < 0 ? 'schlecht' : 'gut'">{{ prozent(ath.abstandPct, 0) }}</span></template></span>
                </div>
                <div v-if="atl" class="extrem">
                    <span class="lab">{{ t('chart.coinInfo.atl') }}</span>
                    <span class="wert">{{ kurs(atl.wert) }} $</span>
                    <span class="leise">{{ datum(atl.am) }}<template v-if="atl.abstandPct != null"> · <span class="gut">{{ prozent(atl.abstandPct, 0) }}</span></template></span>
                </div>
            </div>
            <div v-if="leistung.length" class="leistung">
                <span v-for="l in leistung" :key="l.id">{{ t('chart.coinInfo.l.' + l.id) }} <b :class="l.wert < 0 ? 'schlecht' : 'gut'">{{ prozent(l.wert, 0) }}</b></span>
            </div>

            <!-- Einschätzung -->
            <div class="block">
                <div class="blockTitel">{{ t('chart.coinInfo.einschaetzung') }}</div>
                <ul v-if="punkte.length" class="punkte">
                    <li v-for="p in punkte" :key="p.id" :class="p.ton">{{ t('chart.coinInfo.punkt.' + p.id, p.werte) }}</li>
                </ul>
                <div v-else class="leise">{{ t('chart.coinInfo.keinePunkte') }}</div>
                <div v-if="lage && !lage.warnAnzahl && lage.eintraege?.length" class="leise klein">{{ t('chart.coinInfo.keineWarnung') }}</div>
            </div>

            <div class="block">
                <div class="blockTitel">{{ t('chart.coinInfo.ki') }}<small v-if="fazitAm" class="leise"> · {{ datum(fazitAm) }}</small></div>
                <p v-if="fazit" class="fazit" data-ki-generiert="true">{{ fazit }}</p>
                <template v-else>
                    <Knopf v-if="rechercheMoeglich" klein symbol="suche" :laedt="recherche" @click="starteRecherche">
                        <template v-if="!recherche">{{ t('chart.coinInfo.recherche') }}</template>
                    </Knopf>
                    <div v-else class="leise klein">{{ t('chart.coinInfo.ohneRecherche') }}</div>
                </template>
                <div v-if="rechercheFehler" class="schlecht klein">{{ rechercheFehler }}</div>
            </div>

            <a class="link" :href="ansichtUrl">{{ t('chart.coinInfo.ganzeAnsicht') }} →</a>
            <RadarQuellen :quellen="['coingecko']" />
        </template>
    </div>
</template>

<style scoped>
.coinInfo {
    display: flex;
    flex-direction: column;
    gap: 10px;
    overflow-y: auto;
    min-height: 0;
    height: 100%;
    font-size: 14px;
    line-height: 1.45;
}

.mitte { display: flex; justify-content: center; padding: 20px 0; }
.leise { color: var(--muted); }
.klein { font-size: 12.5px; }
.gut { color: var(--good); }
.schlecht { color: var(--bad); }

.kopf { display: flex; flex-direction: column; gap: 4px; }
.name { font-size: 16px; }
.chips { display: flex; flex-wrap: wrap; gap: 4px; }
.chip {
    padding: 1px 8px;
    border-radius: var(--radius-pille);
    background: var(--panel-soft);
    color: var(--muted);
    font-size: 12px;
}
.beschreibung { margin: 0; color: var(--text); }

.raster {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 6px;
}
.feld {
    display: flex;
    flex-direction: column;
    padding: 6px 8px;
    border-radius: 6px;
    background: var(--panel-soft);
    min-width: 0;
}
.feld.breit { grid-column: 1 / -1; }
.lab { color: var(--muted); font-size: 12px; }
.wert { font-weight: 600; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }

.extreme { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
.extrem {
    display: flex;
    flex-direction: column;
    padding: 6px 8px;
    border-radius: 6px;
    border: 1px solid var(--line);
    font-variant-numeric: tabular-nums;
}
.extrem .leise { font-size: 12.5px; }

.leistung { display: flex; flex-wrap: wrap; gap: 4px 14px; font-size: 13px; color: var(--muted); }
.leistung b { font-variant-numeric: tabular-nums; }

.block { display: flex; flex-direction: column; gap: 4px; }
.blockTitel { font-size: 12px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; color: var(--muted); }
.punkte { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 4px; }
.punkte li { padding: 4px 8px; border-left: 3px solid var(--line); border-radius: 3px; background: var(--panel-soft); }
.punkte li.gut { border-left-color: var(--good); }
.punkte li.warn { border-left-color: var(--warn, #e0a83c); }
.punkte li.schlecht { border-left-color: var(--bad); }
.fazit { margin: 0; padding: 6px 8px; border-left: 3px solid var(--accent); border-radius: 3px; background: var(--panel-soft); }
.link { color: var(--accent); text-decoration: none; font-size: 13px; }
.link:hover { text-decoration: underline; }
</style>
