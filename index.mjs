import express from 'express';
import path from 'path'
import { existsSync } from 'fs'
import { initDb, getKnex } from './server/database.js'
import { registriereApiRouten } from './server/api-routes.js'
import { setupBitunixRoutes } from './server/bitunix-api.js'
import { setupSpendenRoutes } from './server/spenden.js'
import { setupTradePopupRoutes } from './server/trade-popups.js'
import { setupBitgetRoutes } from './server/bitget-api.js'
import { setupPionexRoutes } from './server/pionex-api.js'
import { starteBotNettoAbgleich } from './server/bot-netto-abgleich.js'
import { setupBotRoutes } from './server/bots/routen.js'
import { setupBotSteuerungRoutes } from './server/bots/steuerung-routen.js'
import { setupBotPlanerRoutes } from './server/bots/planer-routen.js'
import { setupBotVorlagenRoutes } from './server/bots/vorlagen-routen.js'
import { startBotVerlaufTakt } from './server/bots/verlauf.js'
import { setupBinanceRoutes } from './server/binance-api.js'
import { setupQuellenRoutes } from './server/quellen/routen.js'
import { setupMarginRateRoutes } from './server/margin-rates.js'
import { setupPolygonRoutes } from './server/polygon-api.js'
import { setupDatabentoRoutes } from './server/databento-api.js'
import { setupMarktradarRoutes, stopMarktradar } from './server/marktradar-api.js'
import { setupKalenderRoutes, stopKalender } from './server/marktradar-kalender.js'
import { setupLivetradingRoutes } from './server/livetrading-api.js'
import { setupFremdbuchRoute } from './server/fremdbuch.js'
import { setupChartRoutes } from './server/chart-api.js'
import { setupChartAlarmRoutes, startChartAlarmTakt, stopChartAlarmTakt, warteAufAlarmTakt } from './server/chart-alarme.js'
import { setupChartKiRoutes } from './server/chart-ki.js'
import { setupFlashNewsRoutes } from './server/flash-news.js'
import { setupChartTeilenRoutes } from './server/chart-teilen.js'
import { setupChartFootprintRoutes } from './server/chart-footprint.js'
import { setupChartBuchkarteRoutes } from './server/chart-buchkarte.js'
import { setupSpracheRoutes } from './server/sprache-api.js'
import { setupLageRoutes } from './server/marktradar-lage.js'
import { setupHandelslageRoutes } from './server/handelslage.js'
import { setupNewsRoutes, startNewsTakt, stopNews } from './server/marktradar-news.js'
import { setupNewsProfilRoutes } from './server/news-profil-api.js'
import { setupCryptoquantRoutes, stopCryptoquant } from './server/cryptoquant-api.js'
import { setupBewertungRoutes, stopBewertung } from './server/bewertung-api.js'
import { setupBenachrichtigungsRoutes, startBenachrichtigungsTakt, stopBenachrichtigungen } from './server/benachrichtigungen.js'
import { setupOllamaRoutes } from './server/ollama-api.js'
import { setupAiModelRoutes } from './server/ai-models.js'
import { setupAgentRoutes } from './server/ai-agent.js'
import { setupAiUebersichtRoutes } from './server/ai-uebersicht.js'
import { setupHypeRadarRoutes, startHypeTakt, startWachhundTakt } from './server/hype-radar-api.js'
import { startFruehTakt } from './server/hype-radar/fruehphase.js'
import { startBoersenTakt } from './server/hype-radar/boersenwacht.js'
import { setupCoinRadarRoutes, startCoinRadarTakt, startAktienRadarTakt } from './server/coin-radar-api.js'
import { startErgebnisTakt } from './server/radar-ergebnisse.js'
import { startAbverkaufTakt } from './server/coin-radar/abverkauf.js'
import { startOiArchivTakt, stopOiArchivTakt } from './server/oi-archiv.js'
import { setupUpdateRoutes } from './server/update-api.js'
import { setupRechtlichesRoutes } from './server/rechtliches.js'
import { setupSpeicherRoutes } from './server/speicher-api.js'
import { setupBackupRoutes } from './server/backup-api.js'
import { setupFluxRoutes } from './server/flux-api.js'
import { setupEsp32Routes } from './server/esp32-api.js'
import { setupLiveRecorder, stopLiveRecorder } from './server/live-recorder.js'
import { setupLiqKalibrierungRoutes } from './server/liq-kalibrierung.js'
import { setupStrategyRoutes, ladeAlleRegelStrategien } from './server/strategy-api.js'
import { setupRuleBuilderRoutes } from './server/rule-builder.js'
import { startStrategyEngine, stopStrategyEngine } from './server/strategy-engine.js'
import { setupRanglisteRoutes, startRanglisteTakt, stopRanglisteTakt } from './server/rangliste-api.js'
import { setupPortfolioRoutes } from './server/portfolio/api.js'
import { setupAktienRoutes } from './server/aktien/api.js'
import { setupAktienFavoritenRoutes } from './server/aktien/favoriten.js'
import { setupCoinFavoritenRoutes } from './server/coin-radar/favoriten.js'
import { setupAktienJournalRoutes } from './server/aktien/journal-klasse.js'
import { starteStammTakt } from './server/aktien/stamm.js'
import { setupNewcomerRoutes } from './server/newcomer-radar/api.js'
import { starteNewcomerTakt } from './server/newcomer-radar/lauf.js'
import { startePortfolioTakt, stoppePortfolioTakt } from './server/portfolio/abruf.js'
import { startSicherungsTakt, stoppeSicherungsTakt } from './server/sicherung.js'
import { logError } from './server/logger.js'
import { sessionCookieMiddleware, apiAuthMiddleware, getSessionCookieString, setupAuthRoutes, loadAuthConfig, isAuthEnabled, maybeResetAuthFromEnv, istLoopbackHost, setzeBindungsModus, hostGuardMiddleware, hatGueltigeSession, meldeEinrichtungsCode, herkunftMiddleware, cookieAutomatischErlaubt, isHttps } from './server/auth.js'
import { umgebung, umgebungAn, alteSicherheitsSchalter } from './server/umgebung.js'
import { starteTakte, istTestbetrieb } from './server/testbetrieb.js'
import { migriereAltSchluessel, warneSchwachesSecret } from './server/crypto.js'
import { ALLE_VERSCHLUESSELTEN } from './server/geheimnisse.js'
import { setupTlsOeffentlich, setupTlsRoutes, merkeHostMiddleware, stelleTlsSicher, starteHttps, startTlsTakt, stopTlsTakt } from './server/tls/dienst.js'

const app = express();
app.disable('x-powered-by')

// Body-Limit nach Vertrauensstufe: die 50 MB braucht es nur für Screenshots
// und Backup-Import — beides Routen HINTER der Session. Für alles ohne
// gültiges Cookie (Login, Fremde im Netz) reichen 100 kB; vorher konnte jeder
// Unangemeldete 50-MB-Bodies schicken, die Express brav parste, bevor die
// Auth-Prüfung überhaupt lief.
const kleinerBody = express.json({ limit: '100kb' })
const grosserBody = express.json({ limit: '50mb' })
app.use((req, res, next) => (hatGueltigeSession(req) ? grosserBody : kleinerBody)(req, res, next))

// Security-Header (ohne zusätzliche Dependency).
//
// Content-Security-Policy seit F2 (Audit A2-21): Skripte nur aus der App
// selbst, kein eval, keine Objekte, keine Einbettung. Eine künftige XSS
// (A2-17/18) kann damit kein eingeschleustes Script mehr ausführen.
// Bewusst weit: Bilder und Verbindungen zu https/wss (Börsen-Streams,
// Databento, Bildersuche) — eine engere Liste bräche bei jeder neuen Quelle
// still eine Kachel. Inline-Styles braucht Vue/ECharts. Im Entwicklungsbetrieb
// (Vite-HMR mit Inline-Skripten und ws:) keine CSP.
const CSP = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    "connect-src 'self' https: wss:",
    "media-src 'self' data: blob: https:",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
].join('; ')
// API-Antworten sind Live-Daten: nie zwischenspeichern, keine ETags. Mit ETag
// fragte der Browser bedingt nach und reichte bei einem nicht vertrauten
// Zertifikat die nackte 304 an die Seite durch („Request failed with status
// code 304", 26.10.2026). Statische Dateien behalten ihre ETags (express.static).
app.set('etag', false)
app.use('/api', (req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next() })

app.use(function sicherheitsKoepfe(req, res, next) {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('Referrer-Policy', 'no-referrer')
    if (process.env.NODE_ENV !== 'dev') res.setHeader('Content-Security-Policy', CSP)
    // HSTS nur über HTTPS sinnvoll (sonst ignoriert / kontraproduktiv im LAN) —
    // direkt über den eigenen HTTPS-Server oder hinter einem Proxy (isHttps).
    if (isHttps(req)) {
        res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains')
    }
    next()
})

// DNS-Rebinding-Schutz: eine fremde Domain, die auf 127.0.0.1 zeigt, kommt mit
// lokaler Peer-IP an — erkennbar ist sie nur am Host-Header. Vor ALLEN Routen,
// auch vor dem ESP32-Endpunkt (der Guard lässt Anfragen ohne Host-Header durch).
app.use(hostGuardMiddleware)
// Namen, unter denen die App aufgerufen wird, fürs HTTPS-Zertifikat vorschlagen
// (nur was der Host-Schutz durchlässt; aufgenommen wird erst nach Bestätigung).
app.use(merkeHostMiddleware)

// ESP32 display endpoint — registered BEFORE auth middleware (uses own key-based auth)
setupEsp32Routes(app)
// Das CA-Zertifikat ist öffentlich: ein Gerät braucht es, BEVOR es der App
// vertrauen und sich anmelden kann (/api/tls/ca.crt, /api/tls/ca, /api/esp32/ca).
setupTlsOeffentlich(app)

// Security: Session cookie + API auth
app.use(sessionCookieMiddleware)
// Ändernde Anfragen fremder Herkunft abweisen (Audit SEC-SRV-002) — NACH den
// ESP32-Routen mit eigenem Schlüssel, damit Display/Widget ausgenommen sind.
app.use('/api', herkunftMiddleware)
app.use('/api', apiAuthMiddleware)

const port = umgebung('PORT') || process.env.PORT || 8080;
const host = umgebung('HOST') || '127.0.0.1'; // Default: nur lokal erreichbar
const VITE_STANDARDPORT = 39482 // im Entwicklungsbetrieb, überschreibbar mit AT_VITE_PORT

// Wird im Entwicklungsbetrieb gesetzt; der Server unten hängt die
// WebSocket-Weiterleitung daran, sobald er lauscht.
let viteProxy = null

async function starteServer() {
    // Initialize database (Knex — SQLite or PostgreSQL)
    console.log('[start] Datenbank')
    await initDb()

    // Schlüssel-Altbestand bereinigen (F2, A2-08/A2-09): Maschinen-Seed →
    // Secret-Datei, Klartext → verschlüsselt, '[REDACTED]' → leer.
    try {
        const z = await migriereAltSchluessel(getKnex(), ALLE_VERSCHLUESSELTEN)
        if (z.umgeschluesselt || z.verschluesselt || z.geleert) {
            console.log(`[start] Schlüssel: ${z.umgeschluesselt} umgeschlüsselt, ${z.verschluesselt} verschlüsselt, ${z.geleert} geleert`)
        }
    } catch (e) {
        logError('start', 'Schlüssel-Migration fehlgeschlagen', e)
    }

    // Kurzes AT_SECRET laut melden (Audit SEC-SRV-007) — nur warnen: eine
    // andere Ableitung machte die gespeicherten Schlüssel unlesbar.
    warneSchwachesSecret()

    // Sicherheitsschalter unter altem Namen laut melden (Audit A2-30): sie
    // wirken weiter, solange AT_X fehlt, aber niemand soll es übersehen.
    for (const alt of alteSicherheitsSchalter()) {
        console.warn(`[AUTH] ⚠️  Alter Schalter aktiv: ${alt} — bitte auf den AT_-Namen umstellen oder entfernen.`)
    }
    if (umgebungAn('TRUST_PROXY') && !umgebung('TRUSTED_PROXY')) {
        console.log('[AUTH] AT_TRUST_PROXY=1 ohne AT_TRUSTED_PROXY: X-Forwarded-For zählt nur von den Compose-Namen caddy/autarktrade-caddy.')
    }

    // HTTPS: eigene CA beim ersten Start anlegen, Server-Zertifikat prüfen
    // (auch im Testbetrieb — es geht nichts hinaus). Wirft nie: ohne
    // Zertifikat läuft eben nur HTTP.
    await stelleTlsSicher()

    // Notfall-Reset per AT_RESET_AUTH=1 (vor dem Laden), dann Auth-Konfig laden
    await maybeResetAuthFromEnv()
    await loadAuthConfig()

    // Netzbetrieb ohne Passwort-Gate heisst: jeder im Netz bekommt beim ersten
    // Seitenaufruf das Session-Cookie und damit Broker-Schlüssel, Live-Handel,
    // Backup und Update-Knopf. Das war bisher nur eine Warnung im Log, die man
    // im Container-Betrieb nie sieht — deshalb jetzt Abbruch.
    //
    // Der Container zählt dabei NICHT als „lokal": AT_HOST=0.0.0.0 ist dort
    // zwar Voraussetzung fürs Port-Mapping, aber das Compose-Default published
    // den Port auf allen Host-Interfaces — jeder im LAN wäre drin. Abbrechen
    // darf der Container trotzdem nicht (eine frische Installation könnte das
    // Passwort sonst nie setzen). Er startet stattdessen GESPERRT: ohne
    // Passwort werden keine Session-Cookies mehr verteilt
    // (sessionCookieMiddleware prüft offenerBetriebErlaubt), die API antwortet
    // 401, und das Frontend verlangt zuerst „Passwort festlegen"
    // (setupRequired in /api/auth/status; das erste Passwort darf ohne Session
    // gesetzt werden). Bestehende Geräte bleiben angemeldet, weil das Token
    // aus AT_SECRET abgeleitet ist. Wer bewusst offen fahren will:
    // AT_ALLOW_INSECURE=1.
    const inDocker = existsSync('/.dockerenv')
    setzeBindungsModus(istLoopbackHost(host))
    if (!istLoopbackHost(host) && !isAuthEnabled() && !umgebungAn('ALLOW_INSECURE')) {
        if (inDocker) {
            console.warn('\n  ⚠️  Netzbindung ohne Passwortschutz (Container).')
            console.warn('      Der Dienst startet GESPERRT: erst nach „Passwort festlegen" im')
            console.warn('      Browser ist die API nutzbar. Bewusst offen: AT_ALLOW_INSECURE=1\n')
            meldeEinrichtungsCode()
        } else {
            console.error('\n  ⛔  ABBRUCH: Der Dienst soll im Netzwerk lauschen (AT_HOST=' + host + '),')
            console.error('      aber der Passwortschutz ist nicht aktiv. Dann hätte jeder im Netz')
            console.error('      vollen Zugriff auf API-Schlüssel, Handel und Backup.')
            console.error('      → Passwortschutz in den Einstellungen aktivieren (dazu einmal lokal')
            console.error('        starten: AT_HOST=127.0.0.1), oder')
            console.error('      → bewusst offen betreiben: AT_ALLOW_INSECURE=1\n')
            process.exit(1)
        }
    }

    // Setup API routes
    console.log('[start] Routen')
    setupAuthRoutes(app);
    registriereApiRouten(app);
    setupBitunixRoutes(app);
    setupBitgetRoutes(app);
    setupPionexRoutes(app);
    // Bot-Trades im Journal einmalig exakt aus Pionex nachrechnen (nur lesend bei Pionex, nie im Testbetrieb)
    starteBotNettoAbgleich();
    setupBotPlanerRoutes(app);
    setupBotVorlagenRoutes(app);
    setupBotSteuerungRoutes(app);
    setupBotRoutes(app);
    setupQuellenRoutes(app);
    setupSpendenRoutes(app);
    // Bewertungs-Popup: was neu ist und was quittiert, steht in der DB
    setupTradePopupRoutes(app);
    setupBinanceRoutes(app);
    setupMarginRateRoutes(app);
    setupPolygonRoutes(app);
    setupDatabentoRoutes(app);
    setupMarktradarRoutes(app);
    // Eigene Datei statt in setupMarktradarRoutes: das Lagebild greift auf die
    // Kachel-Funktionen zu — die umgekehrte Richtung wäre ein Ringschluss
    setupLageRoutes(app);
    setupKalenderRoutes(app);
    // Nach dem Kalender: die Termin-Kachel des Live-Fensters liest über
    // `leseKalender` mit, statt eine zweite Abfrage aufzubauen.
    setupLivetradingRoutes(app);
    setupChartRoutes(app);
    setupChartAlarmRoutes(app);
    setupChartKiRoutes(app);
    setupFlashNewsRoutes(app);
    setupChartTeilenRoutes(app);
    setupChartFootprintRoutes(app);
    setupChartBuchkarteRoutes(app);
    setupSpracheRoutes(app);
    // Fremde Orderbücher zum Vergleich — bewusst NICHT in die Karte gemischt,
    // die Begründung steht im Kopf von server/fremdbuch.js.
    setupFremdbuchRoute(app);
    // Nach dem Live-Fenster und aus demselben Grund wie das Lagebild in einer
    // eigenen Datei: die Handelslage liest die Kachel-Funktionen des
    // Marktradars UND den Kalender mit — als Teil eines der beiden Module
    // wäre es ein Ringschluss.
    setupHandelslageRoutes(app);
    setupNewsRoutes(app);
    setupNewsProfilRoutes(app);
    // ETF-Bestände: eigene Datei, weil sie als einzige Radar-Quelle einen
    // Schlüssel braucht — und nach dem Marktradar, dessen Cache sie mitbenutzt.
    setupCryptoquantRoutes(app);
    setupBewertungRoutes(app);
    setupBenachrichtigungsRoutes(app);
    setupOllamaRoutes(app);
    setupAiModelRoutes(app);
    setupAgentRoutes(app);
    setupAiUebersichtRoutes(app);
    setupHypeRadarRoutes(app);
    setupCoinRadarRoutes(app);
    setupUpdateRoutes(app);
    setupRechtlichesRoutes(app);
    setupSpeicherRoutes(app);
    // HTTPS: Status, Namen, Erneuern, neue CA (server/tls/dienst.js)
    setupTlsRoutes(app);
    // Betriebsart für die Oberfläche (Banner „Testbetrieb", gesperrte Automatiken)
    app.get('/api/system/modus', (req, res) => {
        res.json({ testbetrieb: istTestbetrieb() })
    });
    setupBackupRoutes(app);
    await setupFluxRoutes(app);
    setupLiveRecorder(app);
    // Gemessene Hebelverteilung aus den Aufzeichnungen — NACH dem Recorder,
    // weil sie dessen Leselogik benutzt.
    setupLiqKalibrierungRoutes(app);
    setupStrategyRoutes(app);
    setupRuleBuilderRoutes(app);
    setupRanglisteRoutes(app);
    setupPortfolioRoutes(app);
    setupAktienRoutes(app);
    setupAktienFavoritenRoutes(app);
    setupCoinFavoritenRoutes(app);
    setupAktienJournalRoutes(app);
    setupNewcomerRoutes(app);
    // Eigene Regelstrategien aus der DB in die Registry holen — sie sind ab
    // jetzt von eingebauten nicht mehr zu unterscheiden.
    await ladeAlleRegelStrategien();
    console.log(" -> Alle Routen eingerichtet")

    // Hintergrund-Takte. Im Testbetrieb (AT_TESTBETRIEB=1, server/testbetrieb.js)
    // startet KEINER davon — die Testinstanz läuft gegen eine Kopie der
    // Live-DB und wäre dort der einzige Bewerber um jede Führung.
    starteTakte([
        ['News', startNewsTakt],
        ['Hype', startHypeTakt],
        ['Wachhund', startWachhundTakt],
        ['Frühphase', startFruehTakt],
        ['Börsenwacht', startBoersenTakt],
        ['Coin-Radar', startCoinRadarTakt],
        ['Ergebnis', startErgebnisTakt],
        ['Abverkauf', startAbverkaufTakt],
        // 1-Minuten-Open-Interest für die Liquidationskarte — Binance bietet kein
        // 1m-OI, die feinste Historie ist 5m; deshalb pollt der Takt selbst.
        ['OI-Archiv', startOiArchivTakt],
        // Chart-Alarme: prüft nur, wenn es aktive gibt, und nur in einem Prozess
        // (Führung über db-claim) — NAS und Testcontainer teilen eine Datenbank.
        ['Chart-Alarm', startChartAlarmTakt],
        ['Benachrichtigungen', startBenachrichtigungsTakt],
        // HTTPS-Zertifikat: täglich prüfen/erneuern, Wechsel anderer Prozesse nachladen.
        ['TLS', startTlsTakt],
        // Bot-Seite: alle 15 min ein Schnappschuss je laufendem Pionex-Bot.
        ['Bot-Verlauf', startBotVerlaufTakt],
    ]);

    // Strategie-Engine: der Takt läuft immer, gearbeitet wird nur für Instanzen,
    // die in der DB als aktiv markiert sind. Ein Neustart nimmt den Betrieb
    // damit genau dort wieder auf, wo er unterbrochen wurde.
    //
    // ABSCHALTBAR mit AT_NO_ENGINE=1. Nötig, weil der Guard gegen doppelte
    // Läufe prozesslokal ist: zeigen zwei Prozesse auf dieselbe Datenbank —
    // etwa ein Entwicklungsserver neben dem Produktivcontainer — takten BEIDE
    // dieselben Instanzen und können dasselbe Setup gleichzeitig ausführen.
    // Für Oberflächenarbeit an einer laufenden Papier-Datenbank ist das der
    // sichere Weg. (Die dauerhafte Lösung wäre eine Sperre in der Datenbank.)
    if (umgebungAn('NO_ENGINE') || istTestbetrieb()) {
        console.log(" -> Strategie-Engine deaktiviert (" + (istTestbetrieb() ? 'Testbetrieb' : 'AT_NO_ENGINE=1') + ")")
    } else {
        startStrategyEngine();
    }

    // Der Takt der Coin-Rangliste läuft AUCH mit AT_NO_ENGINE=1: er handelt
    // nicht, sondern rechnet nur — und der Entwicklungsrechner ist genau die
    // Maschine, an der jemand sitzt und einen Lauf startet. Dass trotzdem nur
    // einer arbeitet, sichert die Führungssperre in der Datenbank.
    starteTakte([['Rangliste', startRanglisteTakt]]);

    // Spot-Portfolio (Testzweig): Takt alle 15 min, im Testbetrieb aus wie
    // jeder Takt — dort holt die Seite beim Öffnen selbst nach, wenn der
    // letzte Abruf älter als 15 min ist (`stores/portfolio.js`).
    starteTakte([['Portfolio', startePortfolioTakt]]);

    // Instrument-Stamm der Aktien: alle 12 h die Symbol-Listen der Handelsplätze,
    // nur mit eingeschaltetem Aktien-Modus (`server/aktien/stamm.js`).
    starteTakte([['Aktien-Stamm', starteStammTakt]]);
    // Newcomer-Radar: einmal am Tag Kurse und Noten aller Aktien-Titel (`server/newcomer-radar/lauf.js`).
    starteTakte([['Newcomer', starteNewcomerTakt]]);
    // Aktien-Radar nach US-Börsenzeit (nach Eröffnung, vor Schluss) — ab Werk aus (`coin-radar/aktien-zeitplan.js`).
    starteTakte([['Aktien-Radar', startAktienRadarTakt]]);

    // Tägliche Sicherung (Audit FUN-BAK-001): SQLite per VACUUM INTO, PostgreSQL
    // als JSON-Export, 14 Tage. Ziel AT_SICHERUNG_ORDNER; im Container ohne
    // eingebundenen Ordner aus. Ein Prozess je DB (Anspruch), im Testbetrieb keiner.
    starteTakte([['Sicherung', startSicherungsTakt]]);

    const entwicklung = process.env.NODE_ENV === 'dev'
    if (entwicklung) {
        // Vite ZUERST starten, dann den Proxy auf den Port richten, den es
        // wirklich bekommen hat.
        //
        // Vorher stand hier eine feste Zahl auf beiden Seiten. Läuft schon ein
        // zweiter Entwicklungsserver auf derselben Maschine, weicht Vite auf
        // einen freien Port aus — der Proxy zeigte aber weiter auf den festen.
        // Ergebnis: der eigene Server lieferte die Oberfläche der FREMDEN
        // Vite-Instanz aus, samt totem WebSocket und leerem Inhalt. Der Fehler
        // sieht wie ein kaputtes Frontend aus und ist keiner.
        const Vite = await import('vite')
        const gewuenscht = Number(umgebung('VITE_PORT')) || VITE_STANDARDPORT
        const vite = await Vite.createServer({ server: { port: gewuenscht } });
        await vite.listen();
        const vitePort = vite.httpServer?.address()?.port || gewuenscht
        if (vitePort !== gewuenscht) {
            console.log(` -> Vite weicht auf Port ${vitePort} aus (${gewuenscht} belegt)`)
        }
        console.log(` -> Running vite dev server (Port ${vitePort})`);

        const { default: Proxy } = await import('http-proxy')
        const proxy = Proxy.createProxyServer({ target: { host: 'localhost', port: vitePort } })

        // Inject session cookie into proxied responses (Vite dev server) —
        // außer wenn das Passwort-Gate aktiv ist (dann nur nach Login) ODER
        // der Dienst im Netz lauscht, ohne dass offener Betrieb erlaubt ist.
        // Dieselbe Regel wie sessionCookieMiddleware (Audit SEC-SRV-014): bis
        // 26.10.2026 prüfte der Haken nur das Gate und verteilte mit
        // NODE_ENV=dev und AT_HOST=0.0.0.0 das Cookie an jeden im LAN.
        proxy.on('proxyRes', (proxyRes, req) => {
            if (!cookieAutomatischErlaubt()) return
            const existing = proxyRes.headers['set-cookie'] || []
            const arr = Array.isArray(existing) ? existing : [existing].filter(Boolean)
            arr.push(getSessionCookieString(req))
            proxyRes.headers['set-cookie'] = arr
        })

        proxy.on('error', (err, req, res) => {
            console.error('Vite proxy error:', err.message)
            if (!res.headersSent) {
                res.writeHead(502, { 'Content-Type': 'text/plain' })
            }
            res.end('Vite dev server nicht erreichbar. Läuft "npm run dev"?')
        })

        app.use(function zuVite(req, res, next) {
            if (req.url.startsWith('/api/')) next()
            else proxy.web(req, res)
        })

        // Vites heisses Neuladen läuft über einen WebSocket. Ohne diese
        // Weiterleitung endet er am Express-Server, der Browser meldet
        // „WebSocket connection failed" und man muss jede Änderung von Hand
        // neu laden — im Entwicklungsbetrieb genau das, was HMR abnehmen soll.
        viteProxy = proxy
    } else {
        // Production: static files.
        // Vite hasht die Asset-Namen inhaltsbasiert — gleicher Name heisst
        // gleicher Inhalt, die Dateien dürfen also unbegrenzt gecacht werden.
        // Ohne die Regel revalidierte der Browser jedes Bundle bei jedem
        // Seitenaufruf (max-age=0 → eine 304-Runde je Datei). index.html
        // bleibt bewusst ohne Langzeit-Cache, sonst käme ein Deploy nie an.
        app.use('/assets', express.static('dist/assets', { maxAge: '1y', immutable: true }));
        const einstieg = path.resolve('dist', 'index.html')
        app.use(express.static('dist'))
        // Jede andere Adresse gehört dem Router im Browser.
        app.get('*', (_req, res) => res.sendFile(einstieg))
        console.log('[start] Oberfläche aus dist/')
    }

    // Central error handler — catches unhandled errors from async route handlers
    app.use((err, req, res, _next) => {
        console.error(`[ERROR] ${req.method} ${req.url}:`, err.message || err)
        if (!res.headersSent) {
            const status = err.status || 500
            // 500er nicht mit internen Details nach außen geben; 4xx-Meldungen sind gewollt
            res.status(status).json({ error: status >= 500 ? 'Interner Serverfehler' : (err.message || 'Fehler') })
        }
    })

    // Start listening
    console.log('[start] Lauschen')
    await new Promise((resolve, reject) => {
        const server = app.listen(port, host, () => {
            console.log(` -> AutarkTrade started on http://${host}:${port}`)
            if (istLoopbackHost(host)) {
                console.log(' -> Server is only accessible locally (set AT_HOST=0.0.0.0 to allow network access)')
            } else if (!isAuthEnabled()) {
                // Hierher kommt man nur im Container (Erreichbarkeit regelt
                // dort das Port-Mapping) oder mit AT_ALLOW_INSECURE=1 — der
                // Startcheck oben bricht sonst ab.
                console.warn('\n  ⚠️  WARNUNG: Server ist im Netzwerk erreichbar (AT_HOST=' + host + '),')
                console.warn('      aber das Passwort-Gate ist NICHT aktiv. Jeder, der den Port erreicht,')
                console.warn('      hat vollen Zugriff auf Schlüssel, Handel und Backup.')
                console.warn('      → Passwortschutz in den Einstellungen aktivieren.\n')
            }
            resolve()
        });
        // Vites heisses Neuladen braucht den WebSocket-Upgrade — ohne diese
        // Zeile endet er hier statt bei Vite, und jede Änderung müsste von Hand
        // neu geladen werden.
        server.on('upgrade', (req, socket, head) => {
            if (viteProxy) viteProxy.ws(req, socket, head)
            else socket.destroy()
        })

        server.on('error', reject)
    })

    // HTTPS neben HTTP, dieselbe App (AT_TLS_PORT, Vorgabe 8443; `aus` schaltet
    // ab). HTTP bleibt für ESP32-Displays und alte Klienten. Ein belegter Port
    // hält den Start nicht auf.
    await starteHttps(app, {
        host,
        upgrade: (req, socket, head) => {
            if (viteProxy) viteProxy.ws(req, socket, head)
            else socket.destroy()
        },
    })

    // Beim Beenden die angefangene Aufzeichnungs-Stunde noch wegschreiben,
    // sonst geht sie beim Container-Neustart verloren.
    let shuttingDown = false

    async function fahreHerunter(grund, code = 0) {
        if (shuttingDown) return
        shuttingDown = true
        console.log(`\n${grund} — fahre herunter…`)
        try { await stopLiveRecorder() } catch (e) { /* trotzdem beenden */ }
        // Laufende Strategie-Durchgänge auslaufen lassen, damit keine
        // halb gebuchte Papierposition zurückbleibt.
        try { await stopStrategyEngine() } catch (e) { /* trotzdem beenden */ }
        // Ein laufender Rangliste-Lauf braucht kein Auslaufen: jeder Coin
        // ist einzeln gesichert, der nächste Start nimmt ihn wieder auf.
        try { stopRanglisteTakt() } catch (e) { /* trotzdem beenden */ }
        try { stoppePortfolioTakt() } catch (e) { /* trotzdem beenden */ }
        try { stoppeSicherungsTakt() } catch (e) { /* trotzdem beenden */ }
        try { stopTlsTakt() } catch (e) { /* trotzdem beenden */ }
        try { stopOiArchivTakt() } catch (e) { /* trotzdem beenden */ }
        try { stopChartAlarmTakt(); await warteAufAlarmTakt() } catch (e) { /* trotzdem beenden */ }
        try { stopMarktradar() } catch (e) { /* trotzdem beenden */ }
        try { stopKalender(); stopNews(); stopBenachrichtigungen(); stopCryptoquant(); stopBewertung() } catch (e) { /* trotzdem beenden */ }
        process.exit(code)
    }

    for (const signal of ['SIGTERM', 'SIGINT']) {
        process.on(signal, () => fahreHerunter(signal, 0))
    }

    /*
     * Unbehandelte Fehler: laut protokollieren statt still sterben.
     *
     * Bis zum Audit vom 28.08.2026 gab es im ganzen Projekt keinen dieser
     * beiden Auffänger. Eine einzige abgelehnte Zusage in einem
     * WebSocket-Handler beendete damit den Prozess — und mit ihm den
     * 30-Minuten-Liquidationsring, sämtliche Caches, alle laufenden
     * SSE-Ströme und bis zu 30 s ungeschriebene Aufzeichnungspuffer. Der
     * Container startete neu, aber stumm: im Log stand nichts, was den
     * Zusammenhang erklärt hätte.
     *
     * Die beiden Fälle werden BEWUSST verschieden behandelt:
     *
     *   unhandledRejection — weiterlaufen. Das ist der häufige Fall (ein
     *     Abruf einer Drittanbieter-Schnittstelle ohne `.catch`), und der
     *     Prozess ist dabei in aller Regel in Ordnung. Ihn deswegen zu
     *     beenden richtet mehr Schaden an als der Fehler selbst. Ab Node 15
     *     wäre der Standard sonst genau das.
     *
     *   uncaughtException — geordnet beenden. Hier ist der Zustand des
     *     Prozesses unbekannt, weiterzulaufen wäre geraten. Aber der Weg
     *     hinaus ist derselbe wie bei SIGTERM, damit die angefangene
     *     Aufzeichnungsstunde nicht verloren geht.
     */
    process.on('unhandledRejection', (grund) => {
        const fehler = grund instanceof Error ? grund : new Error(String(grund))
        logError('prozess', 'Unbehandelte Rejection — der Dienst läuft weiter', fehler.stack || fehler.message)
    })

    process.on('uncaughtException', (fehler) => {
        logError('prozess', 'Unbehandelte Ausnahme — fahre geordnet herunter', fehler?.stack || String(fehler))
        fahreHerunter('uncaughtException', 1)
    })

    console.log("\n AutarkTrade ready!")
}

starteServer().catch(err => {
    console.error('\n STARTUP FAILED:', err.message || err)
    process.exit(1)
})
