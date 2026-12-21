/**
 * Neustart ohne Aufsicht (Gegenaudit CL-24-2): Der losgelöste Helfer wartet auf das
 * Ende des alten Prozesses und startet dann `index.mjs` neu. Geprüft in einem
 * Wegwerf-Ordner mit einem `index.mjs`, das nur eine Marke schreibt.
 *
 *   node server/__selftest-neustart.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { helferSkript, hatAufsicht } from './neustart.js'

let bestanden = 0
let fehlgeschlagen = 0
function check(name, ok, zusatz = '') {
    if (ok) { bestanden++; console.log(`  ✓ ${name}`) }
    else { fehlgeschlagen++; console.log(`  ✗ ${name}${zusatz ? ' — ' + zusatz : ''}`) }
}

check('systemd gilt als Aufsicht', hatAufsicht({ INVOCATION_ID: 'x' }) === true || fs.existsSync('/.dockerenv'))
check('pm2 gilt als Aufsicht', hatAufsicht({ pm_id: '0' }) === true)
check('ohne Merkmal keine Aufsicht', fs.existsSync('/.dockerenv') || process.env.AT_AUFSICHT === '1' || hatAufsicht({}) === false)

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'at-neustart-'))
try {
    const marke = path.join(tmp, 'gestartet')
    fs.writeFileSync(path.join(tmp, 'index.mjs'), `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(marke)}, String(process.pid))\n`)
    // „alter Server": lebt 1,5 s
    const alt = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 1500)'], { stdio: 'ignore' })
    const log = path.join(tmp, 'neustart.log')
    const aus = fs.openSync(log, 'a')
    spawn(process.execPath, ['-e', helferSkript(alt.pid, tmp, log)], { detached: true, stdio: ['ignore', aus, aus] }).unref()
    await new Promise((r) => setTimeout(r, 700))
    check('startet nicht, solange der alte Prozess lebt', !fs.existsSync(marke))
    const bis = Date.now() + 10000
    while (!fs.existsSync(marke) && Date.now() < bis) await new Promise((r) => setTimeout(r, 200))
    check('startet index.mjs nach dem Ende des alten Prozesses', fs.existsSync(marke), fs.existsSync(log) ? fs.readFileSync(log, 'utf8').slice(-300) : '')
} finally {
    fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(`\n${bestanden} bestanden, ${fehlgeschlagen} fehlgeschlagen`)
process.exit(fehlgeschlagen ? 1 : 0)
