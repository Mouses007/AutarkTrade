/**
 * Selbsttest für das flache git beim Kunden (Audit A3-28, F4).
 *
 *   node server/__selftest-update-flach.mjs
 *
 * Warum: Installation und Update holten mit `git fetch … master` die ganze
 * Historie, samt dem Ausgangsstand des Forks, auf jeden Kundenrechner. Geprüft wird
 * an Wegwerf-Repos im Temp-Ordner (kein Netz, `file://`):
 *   - ein flacher Fetch allein lässt die alte Historie eines vollen Klons stehen
 *     (darum gibt es `macheFlach`);
 *   - nach `macheFlach` sind nur noch HEAD und der Rollback-Commit da, die alten
 *     Objekte sind weg, der Rollback funktioniert;
 *   - dasselbe nach einer neuen Wurzel (Orphan-Commit, scripts/historie-neu-wurzeln.sh);
 *   - die Shell-Fassung `paketquelle_flach` macht dasselbe;
 *   - kein `git fetch`/`git clone` in den Liefer-Skripten ohne `--depth 1`;
 *   - geholt wird das gemeldete Release-Tag, nicht master-HEAD (Audit FUN-S3-002):
 *     `holeRelease` und die Shell-Fassung `paketquelle_holen` landen auf v1.10.0,
 *     auch wenn master schon unfertige Commits trägt; passt die Fassung nicht, geht
 *     es zurück.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFileSync } from 'child_process'
import { fileURLToPath } from 'url'

const wurzel = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

let bestanden = 0
let fehler = 0
function pruefe(name, bedingung, zusatz = '') {
    if (bedingung) { bestanden++; return }
    fehler++
    console.error(`  ✗ ${name}${zusatz ? ' — ' + zusatz : ''}`)
}

try {
    execFileSync('git', ['--version'], { stdio: 'ignore' })
} catch {
    console.log('git fehlt — Test übersprungen')
    process.exit(0)
}

const { macheFlach, holeRelease, TAG_MUSTER, ROLLBACK_REF, FETCH_FLACH, entwicklerkopie, rollbackPunkt } = await import('./update-flach.js')

const env = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@t',
}
// macheFlach ruft git ohne eigene Umgebung — für den Test dieselbe setzen
Object.assign(process.env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' })

const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const gibtEs = (cwd, obj) => { try { git(cwd, 'cat-file', '-e', obj); return true } catch { return false } }
const zahl = (cwd) => Number(git(cwd, 'rev-list', '--all', '--count'))

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'at-flach-'))
try {
    // Quelle mit drei Commits; der erste trägt einen Inhalt, der später verschwinden muss
    const quelle = path.join(tmp, 'quelle')
    fs.mkdirSync(quelle)
    git(quelle, 'init', '-q', '-b', 'master')
    fs.writeFileSync(path.join(quelle, 'alt.txt'), 'Altstand, darf beim Kunden nicht liegen\n')
    git(quelle, 'add', '.'); git(quelle, 'commit', '-q', '-m', 'Wurzel alt')
    const altBlob = git(quelle, 'rev-parse', 'HEAD:alt.txt')
    const altWurzel = git(quelle, 'rev-parse', 'HEAD')
    git(quelle, 'rm', '-q', 'alt.txt')
    fs.writeFileSync(path.join(quelle, 'a.txt'), '1\n')
    git(quelle, 'add', '.'); git(quelle, 'commit', '-q', '-m', 'zwei')
    fs.writeFileSync(path.join(quelle, 'a.txt'), '2\n')
    git(quelle, 'add', '.'); git(quelle, 'commit', '-q', '-m', 'drei')
    git(quelle, 'tag', 'v1')
    const url = 'file://' + quelle

    console.log('Neuinstallation: flacher Fetch')
    const neu = path.join(tmp, 'neu')
    fs.mkdirSync(neu)
    git(neu, 'init', '-q'); git(neu, 'remote', 'add', 'origin', url)
    git(neu, 'fetch', ...FETCH_FLACH, 'origin', 'master')
    pruefe('nur ein Commit geholt', zahl(neu) === 1, String(zahl(neu)))
    pruefe('Altstand nicht geholt', !gibtEs(neu, altBlob))
    pruefe('keine Tags', git(neu, 'tag') === '')

    console.log('Alter voller Klon: Update')
    const kunde = path.join(tmp, 'kunde')
    git(tmp, 'clone', '-q', url, kunde)
    pruefe('Ausgangslage: voller Klon hat den Altstand', gibtEs(kunde, altBlob) && zahl(kunde) === 3)
    fs.writeFileSync(path.join(quelle, 'a.txt'), '3\n')
    git(quelle, 'add', '.'); git(quelle, 'commit', '-q', '-m', 'vier')
    const vorher = git(kunde, 'rev-parse', 'HEAD')
    git(kunde, 'fetch', ...FETCH_FLACH, url, 'master')
    git(kunde, 'reset', '-q', '--hard', 'FETCH_HEAD')
    pruefe('flacher Fetch allein lässt den Altstand stehen', gibtEs(kunde, altBlob))
    const f1 = macheFlach(kunde, { rollback: vorher })
    pruefe('danach nur HEAD + Rollback-Commit', f1.commits === 2, String(f1.commits))
    pruefe('Altstand entfernt', !gibtEs(kunde, altBlob))
    pruefe('alte Wurzel entfernt', !gibtEs(kunde, altWurzel))
    pruefe('origin/* und Tags entfernt', f1.geloescht.includes('refs/remotes/origin/master') && f1.geloescht.includes('refs/tags/v1'))
    pruefe('Repo ist flach', git(kunde, 'rev-parse', '--is-shallow-repository') === 'true')
    pruefe('Rollback-Referenz zeigt auf den Stand davor', git(kunde, 'rev-parse', ROLLBACK_REF) === vorher)
    git(kunde, 'checkout', vorher, '--', '.')
    pruefe('Rollback stellt den alten Stand her', fs.readFileSync(path.join(kunde, 'a.txt'), 'utf8') === '2\n')
    git(kunde, 'reset', '-q', '--hard', 'HEAD')
    pruefe('Arbeitsstand unverändert', fs.readFileSync(path.join(kunde, 'a.txt'), 'utf8') === '3\n')
    { let f = ''; try { git(kunde, 'fsck', '--no-progress') } catch (e) { f = String(e.stderr || e.message) } pruefe('git fsck sauber', !f, f) }

    console.log('Entwicklerkopie erkennen (Gegenaudit O1)')
    pruefe('Auslieferung nach dem Update ist keine Entwicklerkopie', entwicklerkopie(kunde).length === 0, entwicklerkopie(kunde).join(', '))
    pruefe('Rollback-Punkt aus der Referenz (überlebt den Neustart)', rollbackPunkt(kunde) === vorher)
    const frisch = path.join(tmp, 'frisch')
    git(tmp, 'clone', '-q', url, frisch)
    pruefe('frischer voller Klon ist keine Entwicklerkopie', entwicklerkopie(frisch).length === 0, entwicklerkopie(frisch).join(', '))
    fs.writeFileSync(path.join(frisch, 'package-lock.json'), '{}\n')
    git(frisch, 'add', 'package-lock.json'); git(frisch, 'commit', '-q', '-m', 'lock'); git(frisch, 'update-ref', 'refs/remotes/origin/master', 'HEAD')
    fs.writeFileSync(path.join(frisch, 'package-lock.json'), '{"neu":1}\n')
    pruefe('umgeschriebene package-lock.json allein zählt nicht', entwicklerkopie(frisch).length === 0, entwicklerkopie(frisch).join(', '))
    const dev = path.join(tmp, 'dev')
    git(tmp, 'clone', '-q', url, dev)
    fs.writeFileSync(path.join(dev, 'a.txt'), 'lokal\n')
    git(dev, 'commit', '-q', '-am', 'unveröffentlicht')
    const vorRefs = git(dev, 'for-each-ref')
    pruefe('unveröffentlichter Commit wird erkannt', entwicklerkopie(dev).some((g) => /nicht auf der Gegenstelle/.test(g)))
    git(dev, 'branch', 'feature')
    pruefe('zweiter Zweig wird erkannt', entwicklerkopie(dev).some((g) => /lokale Zweige/.test(g)))
    git(dev, 'worktree', 'add', '-q', path.join(tmp, 'dev-wt'), '-b', 'wt-zweig')
    pruefe('zweiter Worktree wird erkannt', entwicklerkopie(dev).some((g) => /Worktrees/.test(g)))
    pruefe('…auch aus dem Worktree heraus', entwicklerkopie(path.join(tmp, 'dev-wt')).some((g) => /Worktrees/.test(g)))
    fs.writeFileSync(path.join(dev, 'a.txt'), 'ungesichert\n')
    pruefe('geänderte versionierte Datei wird erkannt', entwicklerkopie(dev).some((g) => /geänderte/.test(g)))
    git(dev, 'stash', '-q')
    pruefe('Stash wird erkannt', entwicklerkopie(dev).some((g) => /Stash/.test(g)))
    pruefe('die Prüfung selbst ändert keine Referenz', git(dev, 'for-each-ref').split('\n').filter((z) => !/refs\/(heads\/(feature|wt-zweig)|stash)/.test(z)).join('\n') === vorRefs)

    console.log('Neue Wurzel in der Quelle (Orphan mit gleichem Baum)')
    const baum = git(quelle, 'rev-parse', 'master^{tree}')
    const wurzelNeu = git(quelle, 'commit-tree', baum, '-m', 'neue Wurzel')
    git(quelle, 'update-ref', 'refs/heads/master', wurzelNeu)
    git(quelle, 'tag', '-d', 'v1')
    const vorher2 = git(kunde, 'rev-parse', 'HEAD')
    git(kunde, 'fetch', ...FETCH_FLACH, url, 'master')
    git(kunde, 'reset', '-q', '--hard', 'FETCH_HEAD')
    const f2 = macheFlach(kunde, { rollback: vorher2 })
    pruefe('HEAD ist die neue Wurzel', git(kunde, 'rev-parse', 'HEAD') === wurzelNeu)
    pruefe('neue Wurzel + Rollback', f2.commits === 2, String(f2.commits))
    const f3 = macheFlach(kunde, { rollback: null })
    pruefe('ohne Rollback: genau ein Commit', f3.commits === 1, String(f3.commits))
    pruefe('Rollback-Referenz weg', !(() => { try { git(kunde, 'rev-parse', '-q', '--verify', ROLLBACK_REF); return true } catch { return false } })())
    pruefe('Baum unverändert', git(kunde, 'rev-parse', 'HEAD^{tree}') === baum)

    console.log('Shell: Ablauf von update.sh an einem alten Klon nach der neuen Wurzel')
    const alt = path.join(tmp, 'alt')
    fs.mkdirSync(alt)
    git(alt, 'init', '-q', '-b', 'master')
    git(alt, 'remote', 'add', 'origin', url)
    git(alt, 'config', 'remote.origin.fetch', 'refs/heads/*:refs/remotes/origin/*') // ohne „+“: kein erzwungenes Nachführen
    git(quelle, 'update-ref', 'refs/heads/master', altWurzel)
    git(alt, 'fetch', '-q', 'origin', 'master')
    git(alt, 'reset', '-q', '--hard', 'origin/master')
    git(quelle, 'update-ref', 'refs/heads/master', wurzelNeu)
    execFileSync('bash', ['-c', `. "${path.join(wurzel, 'scripts/paketquelle.sh')}" && { paketquelle_holen 2>/dev/null || true; } && git reset -q --hard FETCH_HEAD && paketquelle_flach`],
        { cwd: alt, env, stdio: ['ignore', 'pipe', 'pipe'] })
    pruefe('update.sh-Ablauf landet auf der neuen Wurzel', git(alt, 'rev-parse', 'HEAD') === wurzelNeu)
    pruefe('update.sh-Ablauf: ein Commit, Altstand weg', zahl(alt) === 1 && !gibtEs(alt, altBlob))

    console.log('Shell: paketquelle_flach')
    const sh = path.join(tmp, 'sh')
    git(tmp, 'clone', '-q', 'file://' + kunde, sh) // irgendein Klon mit Remote-Zweigen
    git(sh, 'branch', 'nebenbei')
    execFileSync('bash', ['-c', `. "${path.join(wurzel, 'scripts/paketquelle.sh')}" && paketquelle_flach`], { cwd: sh, env, stdio: ['ignore', 'pipe', 'pipe'] })
    pruefe('Shell: ein Commit, eine Referenz', zahl(sh) === 1 && git(sh, 'for-each-ref', '--format=%(refname)') === 'refs/heads/master',
        git(sh, 'for-each-ref', '--format=%(refname)'))

    console.log('Release-Tag statt master (FUN-S3-002)')
    const rel = path.join(tmp, 'rel')
    fs.mkdirSync(rel)
    const fassung = (cwd, v) => { fs.writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ version: v }) + '\n') }
    git(rel, 'init', '-q', '-b', 'master')
    fassung(rel, '1.0.0'); git(rel, 'add', '.'); git(rel, 'commit', '-q', '-m', '1.0.0'); git(rel, 'tag', 'v1.0.0')
    const relUrl = 'file://' + rel
    const rk = path.join(tmp, 'rk')
    fs.mkdirSync(rk)
    git(rk, 'init', '-q', '-b', 'master'); git(rk, 'remote', 'add', 'origin', relUrl)
    git(rk, 'fetch', ...FETCH_FLACH, relUrl, 'refs/tags/v1.0.0'); git(rk, 'reset', '-q', '--hard', 'FETCH_HEAD')
    fassung(rel, '1.9.0'); git(rel, 'add', '.'); git(rel, 'commit', '-q', '-m', '1.9.0'); git(rel, 'tag', 'v1.9.0')
    fassung(rel, '1.10.0'); git(rel, 'add', '.'); git(rel, 'commit', '-q', '-m', '1.10.0'); git(rel, 'tag', '-a', '-m', 'Release', 'v1.10.0')
    const v110 = git(rel, 'rev-parse', 'v1.10.0^{commit}')
    fassung(rel, '2.0.0-rc.1'); git(rel, 'add', '.'); git(rel, 'commit', '-q', '-m', 'rc'); git(rel, 'tag', 'v2.0.0-rc.1')
    fs.writeFileSync(path.join(rel, 'wip.txt'), 'unfertig\n')
    fassung(rel, '2.0.0-wip'); git(rel, 'add', '.'); git(rel, 'commit', '-q', '-m', 'WIP')

    const vorRel = git(rk, 'rev-parse', 'HEAD')
    holeRelease(rk, { url: relUrl, tag: 'v1.10.0', fassung: '1.10.0', zurueck: vorRel, env })
    pruefe('holeRelease landet auf dem gemeldeten Tag', git(rk, 'rev-parse', 'HEAD') === v110, git(rk, 'log', '-1', '--format=%s'))
    pruefe('kein unfertiger master-Stand', !fs.existsSync(path.join(rk, 'wip.txt')))
    pruefe('holeRelease legt keine Tags an', git(rk, 'tag') === '')
    const fr = macheFlach(rk, { rollback: vorRel })
    pruefe('nach holeRelease: macheFlach mit Rollback', fr.commits === 2, String(fr.commits))
    git(rk, 'checkout', vorRel, '--', '.')
    pruefe('nach holeRelease: Rollback stellt 1.0.0 her', JSON.parse(fs.readFileSync(path.join(rk, 'package.json'), 'utf8')).version === '1.0.0')
    git(rk, 'reset', '-q', '--hard', 'HEAD')

    // Gemeldete Fassung passt nicht zum Tag: zurück auf den Stand davor
    git(rel, 'tag', 'v1.11.0', 'v1.10.0^{commit}')
    const vorFalsch = git(rk, 'rev-parse', 'HEAD')
    let falsch = ''
    try { holeRelease(rk, { url: relUrl, tag: 'v1.11.0', fassung: '1.11.0', zurueck: vorFalsch, env }) } catch (e) { falsch = e.message }
    pruefe('falsche Fassung wird abgewiesen', /1\.10\.0 statt 1\.11\.0/.test(falsch), falsch)
    pruefe('… und auf den Stand davor zurückgesetzt', git(rk, 'rev-parse', 'HEAD') === vorFalsch)
    git(rel, 'tag', '-d', 'v1.11.0')
    for (const t of ['master', 'v1.0.0;rm -rf x', '../v1.0.0', 'v1.0', '', null, 'refs/tags/v1.0.0', 'v1.0.0 x']) {
        pruefe(`Tag-Muster weist ${JSON.stringify(t)} ab`, !TAG_MUSTER.test(String(t ?? '')))
    }
    for (const t of ['v4.3.4', '4.3.4', 'v2.0.0-rc.1']) pruefe(`Tag-Muster nimmt ${t}`, TAG_MUSTER.test(t))
    let ungueltig = ''
    try { holeRelease(rk, { url: relUrl, tag: 'master', fassung: '2.0.0-wip', env }) } catch (e) { ungueltig = e.message }
    pruefe('holeRelease holt kein master', /ungültig/.test(ungueltig) && git(rk, 'rev-parse', 'HEAD') === vorFalsch, ungueltig)

    console.log('Shell: paketquelle_holen nimmt das neueste Release-Tag')
    const rs = path.join(tmp, 'rs')
    fs.mkdirSync(rs)
    git(rs, 'init', '-q', '-b', 'master'); git(rs, 'remote', 'add', 'origin', relUrl)
    const ziel = execFileSync('bash', ['-c', `. "${path.join(wurzel, 'scripts/paketquelle.sh')}" && paketquelle_ziel`],
        { cwd: rs, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
    pruefe('paketquelle_ziel: v1.10.0 (nicht v1.9.0, keine Vorabversion)', ziel === 'refs/tags/v1.10.0', ziel)
    execFileSync('bash', ['-c', `. "${path.join(wurzel, 'scripts/paketquelle.sh')}" && paketquelle_holen 2>/dev/null && git reset -q --hard FETCH_HEAD && paketquelle_flach`],
        { cwd: rs, env, stdio: ['ignore', 'pipe', 'pipe'] })
    pruefe('Shell landet auf v1.10.0, ohne WIP', git(rs, 'rev-parse', 'HEAD') === v110 && !fs.existsSync(path.join(rs, 'wip.txt')))
    let shFehler = false
    try {
        execFileSync('bash', ['-c', `. "${path.join(wurzel, 'scripts/paketquelle.sh')}" && git remote set-url origin file://${tmp}/gibtsnicht && paketquelle_holen`],
            { cwd: rs, env, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch { shFehler = true }
    pruefe('Shell: Quelle unerreichbar → Fehler statt stillem master', shFehler)
} finally {
    fs.rmSync(tmp, { recursive: true, force: true })
}

console.log('Liefer-Skripte holen nur flach')
const dateien = ['server/update-api.js', 'install.sh', 'install-mac.command', 'install.bat', 'update.sh',
    'update-mac.command', 'update.bat', 'setup-remote.sh', 'scripts/paketquelle.sh', 'README.md']
for (const datei of dateien) {
    const zeilen = fs.readFileSync(path.join(wurzel, datei), 'utf8').split(/\r?\n/)
    zeilen.forEach((z, i) => {
        if (/^\s*(#|::|REM|\*|\/\/)/.test(z) || /echo|step:/.test(z)) return
        if (!/\bgit (fetch|clone|pull)\b/.test(z)) return
        pruefe(`${datei}:${i + 1} flach`, /--depth 1|FETCH_FLACH/.test(z), z.trim())
    })
}
const api = fs.readFileSync(path.join(wurzel, 'server/update-api.js'), 'utf8')
pruefe('update-api ruft macheFlach mit dem Rollback-Punkt', /macheFlach\(PROJECT_ROOT, \{ rollback: preUpdateCommit \}\)/.test(api))
pruefe('update-api holt das gemeldete Tag (holeRelease mit remoteTag)', /holeRelease\(PROJECT_ROOT,[\s\S]{0,80}tag: stand\.remoteTag/.test(api))
pruefe('update-api holt nicht master', !/\bmaster['`]?\s*[\],`]/.test(api.split('\n').filter(z => /git|FETCH/.test(z) && !/^\s*(\/\/|\*)/.test(z)).join('\n')))
for (const datei of ['update.bat', 'install.bat']) {
    pruefe(`${datei} holt AT_ZIEL statt master`, /git fetch --depth 1 --no-tags origin [%!]AT_ZIEL[%!]/.test(fs.readFileSync(path.join(wurzel, datei), 'utf8')))
}
pruefe('setup-remote.sh holt das Release-Tag', /--branch "\$AT_ZWEIG"/.test(fs.readFileSync(path.join(wurzel, 'setup-remote.sh'), 'utf8')))
for (const datei of ['update.sh', 'update-mac.command']) {
    pruefe(`${datei} macht flach`, /^\s*paketquelle_flach\b/m.test(fs.readFileSync(path.join(wurzel, datei), 'utf8')))
}
// Nach der neuen Wurzel ist origin/master kein Vorspulen; wird das Nachführen
// abgewiesen, setzte `reset --hard origin/master` still auf den alten Stand zurück.
for (const datei of ['update.sh', 'update-mac.command', 'update.bat', 'setup-remote.sh']) {
    const text = fs.readFileSync(path.join(wurzel, datei), 'utf8')
    pruefe(`${datei} setzt auf FETCH_HEAD`, /^\s*git reset --hard FETCH_HEAD\s*$/m.test(text) && !/^\s*git reset --hard origin\/master/m.test(text))
}
for (const datei of ['update.sh', 'update-mac.command', 'update.bat']) {
    const text = fs.readFileSync(path.join(wurzel, datei), 'utf8')
    const sperre = text.search(/entwicklerkopie/)
    pruefe(`${datei} prüft auf Entwicklerkopie vor dem Zurücksetzen`, sperre >= 0 && sperre < text.search(/git reset --hard FETCH_HEAD/))
}
{
    const text = fs.readFileSync(path.join(wurzel, 'server/update-api.js'), 'utf8')
    pruefe('Update-Knopf prüft auf Entwicklerkopie vor holeRelease', text.indexOf('entwicklerkopie(PROJECT_ROOT)') > 0 && text.indexOf('entwicklerkopie(PROJECT_ROOT)') < text.indexOf('holeRelease(PROJECT_ROOT'))
    pruefe('Rollback mit reset --hard statt checkout -- .', /git reset --hard \$\{punkt\}/.test(text) && !/git checkout \$\{preUpdateCommit\} -- \./.test(text))
}
pruefe('update.bat macht flach', /call scripts\\paketquelle-flach\.bat/.test(fs.readFileSync(path.join(wurzel, 'update.bat'), 'utf8')))

console.log(`\n${bestanden} bestanden, ${fehler} fehlgeschlagen`)
if (fehler) process.exit(1)
