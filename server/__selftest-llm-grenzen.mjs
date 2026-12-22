/**
 * Selbsttest: Zeitgrenze über den Antwortkörper und Verbrauch je Versuch
 * (Gegenaudit CL-23-1, K4). Ein lokaler Server auf 127.0.0.1 spielt den Anbieter,
 * Wegwerf-SQLite für die Verbrauchszeilen.
 *
 * Aufruf: node server/__selftest-llm-grenzen.mjs
 */
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'

const datei = path.join(os.tmpdir(), `at-llm-grenzen-${process.pid}.db`)
process.env.DB_FILE = datei
process.env.AT_DB_FILE = datei
const { initDb, getKnex } = await import('./database.js')
const { callLLMJson, fetchMitTimeout } = await import('./llm.js')

let ok = 0, fehl = 0
const p = (name, bed, zusatz = '') => {
    if (bed) { ok++; console.log(`  ✓ ${name}`) } else { fehl++; console.error(`  ✗ ${name}${zusatz ? ' — ' + zusatz : ''}`) }
}
let modus = 'ok', rufe = 0
const antwort = (text, grund = 'stop') => JSON.stringify({ choices: [{ message: { content: text }, finish_reason: grund }], usage: { prompt_tokens: 1000, completion_tokens: 200 } })
const server = http.createServer((req, res) => {
    rufe++
    req.resume()
    res.writeHead(200, { 'content-type': 'application/json' })
    if (modus === 'stockt') { res.write('{"choices":'); return }
    if (modus === 'tropft') { const t = setInterval(() => res.write(' '), 40); res.on('close', () => clearInterval(t)); return }
    if (modus === 'spaet') { res.write(' '); setTimeout(() => res.end(antwort('{"a":1}')), 300); return }
    if (modus === 'leerDannStockt') { if (rufe === 1) res.end(antwort('', 'length')); else res.write(' '); return }
    res.end(antwort('{"a":1}'))
})
try {
    await initDb()
    await new Promise((r) => server.listen(0, '127.0.0.1', r))
    const cfg = { provider: 'openrouter', model: 'anthropic/claude-haiku-5.5', apiKey: 'x', maxTokens: 100, temperature: 0, endpunkt: `http://127.0.0.1:${server.address().port}/` }
    const lauf = async (extra = {}) => {
        const ab = Date.now(); rufe = 0
        try { return { r: await callLLMJson(cfg, { system: 's', user: 'u', timeoutMs: 250, ...extra }), ms: Date.now() - ab } } catch (e) { return { e, ms: Date.now() - ab } }
    }
    for (const m of ['stockt', 'tropft']) {
        modus = m
        const x = await lauf()
        p(`Körper ${m}: bricht an der Grenze ab`, x.e && /Zeitüberschreitung/.test(x.e.message) && x.ms < 1500, `${x.ms} ms, ${x.e?.message}`)
    }
    modus = 'spaet'
    const lang = await fetchMitTimeout(cfg.endpunkt, {}, 200, 2000)
    p('eigene Gesamtgrenze: Kopf rechtzeitig, langer Körper kommt an', (await lang.json()).choices?.length === 1)
    modus = 'ok'
    p('normale Antwort unverändert', (await lauf({ zweck: 'test-ok' })).r?.json?.a === 1)

    modus = 'leerDannStockt'
    const k4 = await lauf({ zweck: 'test-k4' })
    await new Promise((r) => setTimeout(r, 200))
    const zeilen = await getKnex()('ai_usage').where('funktion', 'test-k4')
    p('leer am Deckel, dann Zeitüberschreitung: der bezahlte Erstversuch ist gebucht', !!k4.e && rufe === 2 && zeilen.length === 1 && Number(zeilen[0].promptTokens) === 1000, `${zeilen.length} Zeilen`)
    p('… und der Fehler trägt seine Kosten für das Tagesbudget', k4.e.kostenUsd > 0 && Math.abs(k4.e.kostenUsd - 0.0002) < 1e-9, String(k4.e.kostenUsd))
    p('normaler Aufruf bucht genau eine Zeile', (await getKnex()('ai_usage').where('funktion', 'test-ok')).length === 1)
} finally {
    server.closeAllConnections?.(); server.close()
    try { await getKnex().destroy() } catch { /* egal */ }
    for (const e of ['', '-wal', '-shm']) fs.rmSync(datei + e, { force: true })
}
console.log(`\n${ok} bestanden, ${fehl} fehlgeschlagen`)
process.exit(fehl ? 1 : 0)
