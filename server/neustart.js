/**
 * Server nach Update, Rollback oder DB-Wechsel neu starten (Gegenaudit CL-24-2).
 *
 * Bis 21.12.2026 endete jeder dieser Wege mit `process.exit(0)` und dem Kommentar
 * „systemd / process manager will restart". Nativ unter Linux/macOS richtet die
 * Installation keinen solchen ein (`start-linux.sh` startet `node index.mjs &`):
 * Der Server blieb aus, und die Oberfläche wartete ins Leere. Ausserdem umging
 * `exit` das geordnete Herunterfahren (angefangene Rekorder-Stunde, Engine-Lauf).
 *
 * Jetzt: SIGTERM an sich selbst — das läuft durch `fahreHerunter` in index.mjs.
 * Ohne Aufsicht (kein Docker, kein systemd, kein pm2) startet vorher ein losgelöster
 * Helfer, der wartet, bis dieser Prozess weg ist, und dann `node index.mjs` neu
 * startet; Ausgabe nach `logs/neustart.log`. Windows hat eigene Skripte.
 */
import { spawn } from 'child_process'
import { existsSync, mkdirSync, openSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { umgebungAn } from './umgebung.js'

const WURZEL = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

/** Startet jemand den Prozess nach dem Beenden wieder? */
export function hatAufsicht(env = process.env) {
    return existsSync('/.dockerenv')
        || !!env.INVOCATION_ID            // systemd
        || env.pm_id !== undefined        // pm2
        || umgebungAn('AUFSICHT')         // AT_AUFSICHT=1: eigener Aufpasser
}

/** Quelltext des Helfers: wartet auf das Ende von `pid`, startet dann index.mjs. */
export function helferSkript(pid, wurzel, log) {
    return `
const { spawn } = require('child_process'); const fs = require('fs');
const lebt = () => { try { process.kill(${Number(pid)}, 0); return true } catch { return false } };
const start = Date.now();
const warte = () => {
    if (lebt() && Date.now() - start < 120000) return setTimeout(warte, 500);
    const aus = fs.openSync(${JSON.stringify(log)}, 'a');
    spawn(process.execPath, ['index.mjs'], { cwd: ${JSON.stringify(wurzel)}, detached: true, stdio: ['ignore', aus, aus] }).unref();
};
warte();`
}

/**
 * @param {string} grund für das Log
 * @param {{verzoegerungMs?: number}} [opt] Zeit, damit die HTTP-Antwort noch rausgeht
 */
export function starteNeu(grund, { verzoegerungMs = 1500 } = {}) {
    setTimeout(() => {
        console.log(`\n🔄 ${grund} — Server wird neu gestartet…`)
        if (process.platform !== 'win32' && !hatAufsicht()) {
            try {
                const ordner = path.join(WURZEL, 'logs')
                mkdirSync(ordner, { recursive: true })
                const log = path.join(ordner, 'neustart.log')
                const aus = openSync(log, 'a')
                spawn(process.execPath, ['-e', helferSkript(process.pid, WURZEL, log)],
                    { cwd: WURZEL, detached: true, stdio: ['ignore', aus, aus] }).unref()
                console.log(` -> ohne Aufsicht: Neustart-Helfer gestartet, Ausgabe in ${log}`)
            } catch (e) {
                console.warn(` -> Neustart-Helfer nicht gestartet (${e.message}) — Server bitte von Hand starten`)
            }
        }
        process.kill(process.pid, 'SIGTERM')
    }, verzoegerungMs)
}
