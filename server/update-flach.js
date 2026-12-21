/**
 * Flaches git beim Kunden (Audit A3-28, F4).
 *
 * Installation und Update holen den Stand mit `git fetch --depth 1` — beim Kunden
 * soll nur der ausgelieferte Stand liegen, nicht die Entstehungsgeschichte des Repos.
 * Ein flacher Fetch allein genügt aber nicht für einen Klon, der schon die ganze
 * Historie hat: liegt der Vorgänger des geholten Commits lokal vor, ist der neue
 * Commit gar nicht flach, und alte Commits bleiben über Zweige, `origin/*`, Tags und
 * das Reflog erreichbar. `macheFlach` räumt das auf:
 *
 *   1. alle Referenzen ausser dem aktuellen Zweig löschen (`refs/remotes/*`,
 *      `refs/tags/*`, andere Zweige, `refs/stash`) — die Rollback-Referenz bleibt;
 *   2. HEAD und den Rollback-Commit in `.git/shallow` eintragen, also als Commits
 *      ohne Vorgänger behandeln (so markiert git selbst die Grenze eines flachen Klons);
 *   3. Reflog leeren und `git gc --prune=now` — alles, was nicht mehr erreichbar ist,
 *      verschwindet aus `.git/objects`.
 *
 * Der Rollback-Commit (Stand vor dem Update) bleibt unter `ROLLBACK_REF` erreichbar,
 * sonst würde ihn Schritt 3 mitnehmen und `/api/update/rollback` liefe ins Leere.
 *
 * `holeRelease` holt dabei das gemeldete Release-Tag, nicht master (Audit FUN-S3-002):
 * Die Update-Prüfung meldet `releases/latest` (z. B. v1.1.0), Docker baut aus Tags —
 * master-HEAD kann danach schon unfertige Commits tragen. Nach dem reset muss die
 * Fassung in package.json der gemeldeten entsprechen, sonst geht es zurück.
 *
 * Nur git, kein Netz. Selbsttest: `server/__selftest-update-flach.mjs`.
 */
import { execFileSync } from 'child_process'
import { readFileSync, writeFileSync } from 'fs'
import path from 'path'

export const ROLLBACK_REF = 'refs/autarktrade/rollback'

/** Argumente für `git fetch`: genau ein Commit, keine Tags. */
export const FETCH_FLACH = ['--depth', '1', '--no-tags']

/**
 * Erlaubte Release-Tags: `v1.2.3` bzw. `1.2.3`, optional mit Zusatz (`-rc.1`). Mehr
 * nicht — der Name geht als Refspec an git und kommt aus einer Netzantwort.
 */
export const TAG_MUSTER = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/

function git(cwd, args, opts = {}) {
    return execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 120000, stdio: ['ignore', 'pipe', 'pipe'], ...opts }).trim()
}

/**
 * Ist `cwd` eine Entwicklerkopie statt einer Auslieferung (Gegenaudit O1)?
 * `holeRelease` + `macheFlach` sind für die Kundeninstallation gebaut: sie setzen
 * den Baum hart zurück und löschen jede fremde Referenz. In einer Entwicklerkopie
 * vernichtete das Zweige, Stashes, Tags und — aus einem zweiten Worktree gestartet —
 * sogar master samt unveröffentlichten Commits. Eine Auslieferung hat genau einen
 * Worktree, höchstens einen lokalen Zweig, keinen Stash, keine geänderten
 * versionierten Dateien und keinen Commit vor der Gegenstelle.
 * @returns {string[]} Gründe; leer = Auslieferung, das Update darf laufen
 */
export function entwicklerkopie(cwd) {
    const gruende = []
    const versuche = (args) => { try { return git(cwd, args, { timeout: 15000 }) } catch { return null } }
    const baeume = versuche(['worktree', 'list', '--porcelain'])
    const zahlBaeume = baeume == null ? 0 : (baeume.match(/^worktree /gm) || []).length
    if (zahlBaeume > 1) gruende.push(`${zahlBaeume} Worktrees`)
    const zweige = (versuche(['for-each-ref', '--format=%(refname)', 'refs/heads']) || '').split('\n').filter(Boolean)
    if (zweige.length > 1) gruende.push(`${zweige.length} lokale Zweige`)
    if (versuche(['rev-parse', '-q', '--verify', 'refs/stash'])) gruende.push('Stash vorhanden')
    // package-lock.json schreibt der `npm install`-Rückfall auch bei Kunden um
    const geaendert = versuche(['status', '--porcelain', '--untracked-files=no', '--', '.', ':(exclude)package-lock.json'])
    if (geaendert) gruende.push(`${geaendert.split('\n').length} geänderte versionierte Datei(en)`)
    // Commits vor der Gegenstelle — nur wenn es überhaupt eine gibt: nach `macheFlach`
    // hat die Auslieferung keine Remote-Referenzen mehr, dann sagte das nichts.
    if ((versuche(['for-each-ref', '--count=1', '--format=%(refname)', 'refs/remotes']) || '').trim()) {
        const vor = Number(versuche(['rev-list', '--count', 'HEAD', '--not', '--remotes']) || 0)
        if (vor > 0) gruende.push(`${vor} Commit(s) nicht auf der Gegenstelle`)
    }
    return gruende
}

/** Rollback-Punkt aus der dauerhaften Referenz (überlebt den Neustart, Gegenaudit CL-24-1). */
export function rollbackPunkt(cwd) {
    try { return git(cwd, ['rev-parse', '-q', '--verify', `${ROLLBACK_REF}^{commit}`], { timeout: 5000 }) || null } catch { return null }
}

/**
 * @param {string} cwd Projektordner mit `.git`
 * @param {{rollback?: string|null}} [opt] Commit, der für den Rollback erhalten bleibt
 * @returns {{commits: number, geloescht: string[]}} Zahl der danach erreichbaren Commits, gelöschte Referenzen
 */
export function macheFlach(cwd, { rollback = null } = {}) {
    const kopf = git(cwd, ['rev-parse', 'HEAD'])
    let zweig = null
    try { zweig = git(cwd, ['symbolic-ref', '-q', 'HEAD']) } catch { /* abgekoppelter HEAD */ }

    if (rollback) {
        try {
            git(cwd, ['cat-file', '-e', `${rollback}^{commit}`])
            git(cwd, ['update-ref', ROLLBACK_REF, rollback])
        } catch {
            rollback = null
        }
    }

    const behalten = new Set([zweig, rollback ? ROLLBACK_REF : null].filter(Boolean))
    const geloescht = []
    for (const ref of git(cwd, ['for-each-ref', '--format=%(refname)']).split('\n').filter(Boolean)) {
        if (behalten.has(ref)) continue
        git(cwd, ['update-ref', '--no-deref', '-d', ref])
        geloescht.push(ref)
    }
    if (!rollback) {
        try { git(cwd, ['update-ref', '-d', ROLLBACK_REF]) } catch { /* gab es nicht */ }
    }

    const grenze = [...new Set([kopf, rollback].filter(Boolean))]
    const gitDir = path.resolve(cwd, git(cwd, ['rev-parse', '--git-dir']))
    writeFileSync(path.join(gitDir, 'shallow'), grenze.join('\n') + '\n')

    git(cwd, ['reflog', 'expire', '--expire=now', '--all'])
    git(cwd, ['gc', '--prune=now', '--quiet'])

    const commits = Number(git(cwd, ['rev-list', '--all', '--count']))
    return { commits, geloescht }
}

function fassungIn(cwd) {
    try { return JSON.parse(readFileSync(path.join(cwd, 'package.json'), 'utf8')).version || null } catch { return null }
}

/**
 * Das gemeldete Release holen und auschecken: `git fetch --depth 1 --no-tags <url>
 * refs/tags/<tag>` + `reset --hard FETCH_HEAD`. Passt die Fassung in package.json
 * danach nicht zu `fassung`, wird auf `zurueck` (Stand vor dem Update) zurückgesetzt
 * und ein Fehler geworfen — installiert wird nur, was gemeldet war.
 *
 * @param {string} cwd Projektordner mit `.git`
 * @param {{url: string, tag: string, fassung: string, zurueck?: string|null, env?: object}} opt
 * @returns {{fetch: string, reset: string}} Ausgaben der beiden git-Schritte
 */
export function holeRelease(cwd, { url, tag, fassung, zurueck = null, env }) {
    if (!TAG_MUSTER.test(String(tag || ''))) throw new Error(`Release-Tag ungültig: ${JSON.stringify(tag)}`)
    const opts = env ? { env } : {}
    const fetch = git(cwd, ['fetch', ...FETCH_FLACH, url, `refs/tags/${tag}`], opts)
    const reset = git(cwd, ['reset', '--hard', 'FETCH_HEAD'])
    const ist = fassungIn(cwd)
    if (ist !== fassung) {
        if (zurueck) git(cwd, ['reset', '--hard', zurueck])
        throw new Error(`Release ${tag} trägt Fassung ${ist ?? 'unbekannt'} statt ${fassung}` +
            (zurueck ? ' — auf den Stand davor zurückgesetzt' : ''))
    }
    return { fetch, reset }
}
