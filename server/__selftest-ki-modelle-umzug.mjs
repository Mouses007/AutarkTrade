/**
 * Selbsttest: abgekündigte KI-Modelle in gespeicherten Wahlen ersetzen.
 *
 *   node server/__selftest-ki-modelle-umzug.mjs
 */
import { ersetzeModelle } from './migrationen/ki-modelle-2026-12.js'

let ok = 0, fehl = 0
const p = (name, bed, detail) => { if (bed) { ok++; console.log(`  \x1b[32m✓\x1b[0m ${name}`) } else { fehl++; console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${detail}` : ''}`) } }

p('Kimi K2.6 → K3.1 Pro', ersetzeModelle('kimi-k2.6') === 'kimi-k3.1-pro')
p('Kimi K2.7-code → K3.1 Pro', ersetzeModelle('["kimi-k2.7-code","kimi-k3"]') === '["kimi-k3.1-pro","kimi-k3"]')
p('JSON einer Aufgaben-Wahl', ersetzeModelle('{"strategie-baukasten":"anthropic/claude-fable-5-1"}') === '{"strategie-baukasten":"anthropic/claude-fable-5-2"}')
p('Hype-Rolle', ersetzeModelle('{"research":{"provider":"moonshot","modell":"kimi-k2.6"}}') === '{"research":{"provider":"moonshot","modell":"kimi-k3.1-pro"}}')
p('Aufgaben-Wahl Moonshot', ersetzeModelle('{"x":"moonshot/kimi-k2.6"}') === '{"x":"moonshot/kimi-k3.1-pro"}')
p('Transcribe', ersetzeModelle('gpt-4o-mini-transcribe') === 'gpt-transcribe')
p('OpenRouter-Kennung bleibt', ersetzeModelle('moonshotai/kimi-k2.6') === 'moonshotai/kimi-k2.6')
p('Ähnliche Namen bleiben', ersetzeModelle('kimi-k2.65 gpt-4o-transcribe claude-fable-5-1x') === 'kimi-k2.65 gpt-4o-transcribe claude-fable-5-1x')
p('Zweiter Lauf ändert nichts', ersetzeModelle(ersetzeModelle('kimi-k2.6 claude-fable-5-1')) === 'kimi-k3.1-pro claude-fable-5-2')
p('Leeres und null bleiben', ersetzeModelle('') === '' && ersetzeModelle(null) === null)

console.log(`\n${ok} bestanden, ${fehl} fehlgeschlagen`)
if (fehl) process.exit(1)
