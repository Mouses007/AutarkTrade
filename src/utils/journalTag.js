/**
 * Journal-Tag im Browser: Mitternacht der eingestellten Zeitzone (`shared/journalTag.js`).
 * EINE Stelle für alle Wege, die einen Tagesstempel vergeben (Schnell-Import, Live-Pfad,
 * manueller Trade, Bilder) — sonst landete derselbe Trade je nach Weg unter zwei Tagen.
 */
import { zeitzoneAus } from '../../shared/zeitzone.js'
import { journalTagVon, beginnVon, tagIn } from '../../shared/journalTag.js'
import { tradeZeitzone } from '../stores/app/rahmen.js'
import { appEinstellungen } from '../stores/settings.js'

/** Zeitzone des Journals; vor dem Laden der Seite aus den Einstellungen. */
export const journalZone = () => tradeZeitzone.value || zeitzoneAus(appEinstellungen.value?.timeZone)
/** Tagesstempel (Sekunden) eines Zeitpunkts in ms. */
export const journalTag = (ms) => journalTagVon(Number(ms), journalZone())
/** Beginn eines Kalendertags `JJJJ-MM-TT`. */
export const tagesStempel = (datum) => beginnVon(datum, journalZone())
/** Kalendertag `JJJJ-MM-TT` eines Tagesstempels (Sekunden). */
export const tagesDatum = (sek) => tagIn(Number(sek) * 1000, journalZone())
