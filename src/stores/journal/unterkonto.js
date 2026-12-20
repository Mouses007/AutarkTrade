/**
 * Bitunix-Unterkonten im Journal: der Filter und der errechnete Kontostand.
 *
 * `gewaehltesUnterkonto`: '' (alle Konten) | 'haupt' | '<UID>', gemerkt in
 * localStorage. Der Filter wirkt nur bei der Börse Bitunix und nur, solange
 * Unterkonten eingetragen sind (Einstellungen › Börsen-API).
 *
 * `unterkonten`: `[{uid, name, betrag, seit}]` vom Server (ohne die UID des
 * Hauptkontos, falls sie im Feld steht). `betrag`/`seit` sind der
 * Ausgangsstand, von dem aus der Kontostand gerechnet wird — Bitunix gibt den
 * Stand eines Unterkontos nicht heraus (`shared/kontostand.js`).
 */
import { ref } from 'vue'
import axios from 'axios'
import { lokal } from '../app/ablage.js'

export const HAUPTKONTO = 'haupt'
export const gewaehltesUnterkonto = ref(lokal('at.journal.unterkonto') || '')
export const unterkonten = ref([])

/** Der Filterwert, der wirklich gilt. */
export function wirksamesUnterkonto(boerse) {
    const wert = gewaehltesUnterkonto.value
    if (!wert || (boerse && boerse !== 'bitunix') || !unterkonten.value.length) return ''
    return wert === HAUPTKONTO || unterkonten.value.some(k => k.uid === wert) ? wert : ''
}

let laeuft = null
export function ladeUnterkonten() {
    if (laeuft) return laeuft
    laeuft = axios.get('/api/bitunix/unterkonten')
        .then(({ data }) => { if (data?.ok && Array.isArray(data.unterkonten)) unterkonten.value = data.unterkonten })
        .catch(() => { /* ohne Bitunix-Zugang: keine Unterkonten */ })
        .finally(() => { laeuft = null })
    return laeuft
}

/** Ausgangsstand neu setzen (gilt ab jetzt); `betrag` leer löscht ihn. */
export async function setzeUnterkontoStand(uid, betrag) {
    const { data } = await axios.put(`/api/bitunix/unterkonten/${encodeURIComponent(uid)}`, { betrag })
    if (!data?.ok) throw new Error(data?.error || 'Fehler')
    uebernimm(data)
}

/** Anzeigename setzen (leer = wieder die UID). */
export async function setzeUnterkontoName(uid, name) {
    const { data } = await axios.put(`/api/bitunix/unterkonten/${encodeURIComponent(uid)}`, { name })
    if (!data?.ok) throw new Error(data?.error || 'Fehler')
    uebernimm(data)
}

function uebernimm(d) {
    unterkonten.value = unterkonten.value.map(k => k.uid === d.uid ? { uid: d.uid, name: d.name || '', betrag: d.betrag, seit: d.seit } : k)
}
