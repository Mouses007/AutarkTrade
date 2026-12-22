package com.autarktrade.widget

import android.app.AlarmManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.view.View
import android.widget.RemoteViews
import androidx.core.content.ContextCompat
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.Constraints
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import com.autarktrade.widget.model.DisplayData
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.TimeUnit

class TradingWidgetProvider : AppWidgetProvider() {

    override fun onUpdate(context: Context, awm: AppWidgetManager, ids: IntArray) {
        for (id in ids) updateWidget(context, awm, id)
        scheduleAlarm(context)
        // ENTPRELLT: onUpdate wird vom System auch bei jeder Paket-Änderung neu gefeuert.
        // Der Expedited-Refresh-Job schaltet aber intern eine WorkManager-Komponente
        // an/aus → das IST eine Paket-Änderung → onUpdate → … Endlosschleife. Darum den
        // Auto-Refresh entprellen; der manuelle Tap (ACTION_REFRESH) läuft weiter sofort.
        triggerRefresh(context)
    }

    // Die eigenen Aktionen (Aktualisieren, Auge, Wecker) laufen über den nicht
    // exportierten WidgetAktionReceiver (SEC-AND-002); hier nur noch die
    // AppWidget-Broadcasts des Systems (onReceive der Basisklasse).

    override fun onEnabled(context: Context) = scheduleAlarm(context)

    override fun onDisabled(context: Context) {
        cancelAlarm(context)
        WorkManager.getInstance(context).cancelUniqueWork(PERIODIC_WORK)
    }

    override fun onDeleted(context: Context, ids: IntArray) {
        for (id in ids) Prefs.clear(context, id)
    }

    companion object {
        const val ACTION_REFRESH = "com.autarktrade.widget.ACTION_REFRESH"
        const val ACTION_TOGGLE_BALANCE = "com.autarktrade.widget.ACTION_TOGGLE_BALANCE"
        const val ACTION_TOGGLE_SPRACHE = "com.autarktrade.widget.ACTION_TOGGLE_SPRACHE"
        const val ACTION_ALARM = "com.autarktrade.widget.ACTION_ALARM"
        const val EXTRA_BROKER = "broker"
        private const val PERIODIC_WORK = "trading_refresh_periodic"
        private const val ONESHOT_WORK = "trading_refresh_oneshot"
        private const val REFRESH_INTERVAL_MS = 15 * 60 * 1000L
        // Ab drei verpassten Abrufintervallen gilt der Stand als veraltet (FUN-GER-001).
        private const val VERALTET_AB_MS = 3 * REFRESH_INTERVAL_MS
        // Mindestabstand zwischen Auto-Refreshes (onUpdate/Alarm) — Loop-Schutz.
        private const val AUTO_REFRESH_DEBOUNCE_MS = 5_000L

        private fun alarmIntent(context: Context): PendingIntent {
            val i = Intent(context, WidgetAktionReceiver::class.java).setAction(ACTION_ALARM)
            return PendingIntent.getBroadcast(
                context, 99, i, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        }

        /** Plant den nächsten Auto-Refresh in 15 min. setAndAllowWhileIdle feuert auch
         *  im Doze (eine Wiederholung pro ~9–15 min) — zuverlässiger als WorkManager-
         *  Periodic, ohne Notification/Extra-Berechtigung. One-shot → bei jedem Feuern neu. */
        fun scheduleAlarm(context: Context) {
            val am = context.getSystemService(AlarmManager::class.java) ?: return
            am.setAndAllowWhileIdle(
                AlarmManager.RTC_WAKEUP,
                System.currentTimeMillis() + REFRESH_INTERVAL_MS,
                alarmIntent(context)
            )
        }

        fun cancelAlarm(context: Context) {
            val am = context.getSystemService(AlarmManager::class.java) ?: return
            am.cancel(alarmIntent(context))
            // Wecker aus Versionen bis 4.1.0-26 zielte noch auf den Provider.
            val alt = Intent(context, TradingWidgetProvider::class.java).setAction(ACTION_ALARM)
            PendingIntent.getBroadcast(context, 99, alt, PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE)
                ?.let { am.cancel(it); it.cancel() }
        }

        /** Zeigt sofort den Lade-Spinner + "Aktualisiere…" (Tap-Feedback). */
        fun setRefreshing(context: Context, awm: AppWidgetManager, id: Int) {
            val rv = RemoteViews(context.packageName, R.layout.widget_main)
            rv.setViewVisibility(R.id.btn_refresh, View.GONE)
            rv.setViewVisibility(R.id.refreshing, View.VISIBLE)
            rv.setTextViewText(R.id.updated, context.getString(R.string.w_refreshing))
            awm.partiallyUpdateAppWidget(id, rv)
        }


        /** Zeichnet alle Widgets neu (ohne Netz) — nach einem Schalter, der für alle gilt. */
        fun updateAll(context: Context) {
            val awm = AppWidgetManager.getInstance(context)
            for (id in awm.getAppWidgetIds(ComponentName(context, TradingWidgetProvider::class.java)))
                updateWidget(context, awm, id)
        }

        /** Builds + pushes the RemoteViews for one widget instance (header, KPIs, list adapter). */
        fun updateWidget(context: Context, awm: AppWidgetManager, id: Int) {
            val rv = RemoteViews(context.packageName, R.layout.widget_main)

            // Collection-Items DIREKT einbetten (RemoteCollectionItems, API 31+) — kein
            // RemoteViewsService/Binding (das auf Pixel/Android 14+ durch App-Freezing
            // minutenlang verzögert wurde → Liste lud nicht). Items kommen aus dem Cache.
            rv.setRemoteAdapter(R.id.list, WidgetRows.build(context, id))
            rv.setEmptyView(R.id.list, R.id.empty)

            // Klick-Template für die Listen-Items: jede Zeile ergänzt es per Fill-In —
            // Coin-Zeile mit Symbol (→ Chart im Browser), Börsenkopf nur mit Börse (→ Kopf
            // umschalten). Ziel ist WidgetKlickActivity, weil ein Broadcast den Browser nicht
            // starten dürfte. MUTABLE, damit der Fill-In die Daten ergänzen kann.
            val klickTemplate = Intent(context, WidgetKlickActivity::class.java)
                .setData(Uri.parse("tradingwidget://klick/$id"))
            rv.setPendingIntentTemplate(
                R.id.list,
                PendingIntent.getActivity(
                    context, id, klickTemplate,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
                )
            )

            // Refresh button → expliziter Broadcast an den nicht exportierten Aktions-Empfänger.
            val refreshIntent = Intent(context, WidgetAktionReceiver::class.java)
                .setAction(ACTION_REFRESH)
            rv.setOnClickPendingIntent(
                R.id.btn_refresh,
                PendingIntent.getBroadcast(
                    context, id, refreshIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
            )

            // Eye toggle → broadcast (Saldo zensieren/zeigen), trägt die Widget-id mit.
            val eyeIntent = Intent(context, WidgetAktionReceiver::class.java)
                .setAction(ACTION_TOGGLE_BALANCE)
                .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id)
                .setData(Uri.parse("tradingwidget://eye/$id"))
            rv.setOnClickPendingIntent(
                R.id.btn_eye,
                PendingIntent.getBroadcast(
                    context, id, eyeIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
            )
            rv.setImageViewResource(
                R.id.btn_eye,
                if (Prefs.hideBalance(context, id)) R.drawable.ic_eye_off else R.drawable.ic_eye
            )
            // Lautsprecher → Sprachausgabe der Chart-Alarme an/aus. Gilt fürs ganze Gerät
            // (Prefs.spracheAn, derselbe Schalter wie in der App), daher ohne Widget-id.
            val spracheIntent = Intent(context, WidgetAktionReceiver::class.java)
                .setAction(ACTION_TOGGLE_SPRACHE)
            rv.setOnClickPendingIntent(
                R.id.btn_sprache,
                PendingIntent.getBroadcast(
                    context, 0, spracheIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
            )
            rv.setImageViewResource(
                R.id.btn_sprache,
                if (Prefs.spracheAn(context)) R.drawable.ic_sprache else R.drawable.ic_sprache_aus
            )
            // Refresh-Ruhezustand (Spinner aus) — setRefreshing() schaltet ihn beim Tap an.
            rv.setViewVisibility(R.id.refreshing, View.GONE)
            rv.setViewVisibility(R.id.btn_refresh, View.VISIBLE)

            // Title tap → (re)open the config screen for this widget.
            val cfg = Intent(context, WidgetConfigActivity::class.java).apply {
                putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                data = Uri.parse("tradingwidget://config/$id")
            }
            rv.setOnClickPendingIntent(
                R.id.title,
                PendingIntent.getActivity(
                    context, id, cfg,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
            )

            // Glocke im Titel, solange Chart-Alarme gemeldet werden.
            rv.setViewVisibility(R.id.alarm_an, if (Prefs.alarmeAn(context)) View.VISIBLE else View.GONE)

            applyHeader(context, rv, id)
            awm.updateAppWidget(id, rv)
        }

        /** Sets KPI texts + "updated/offline" line from the cached payload. */
        private fun applyHeader(context: Context, rv: RemoteViews, id: Int) {
            if (!Prefs.isConfigured(context, id)) {
                rv.setTextViewText(R.id.empty, context.getString(R.string.w_tap_config))
                rv.setTextViewText(R.id.updated, "")
                rv.setTextViewText(R.id.kpi_broker, "")
                setKpi(context, rv, R.id.kpi_balance, "–", null)
                setKpi(context, rv, R.id.kpi_today, "–", null)
                setKpi(context, rv, R.id.kpi_total, "–", null)
                setKpi(context, rv, R.id.kpi_winrate, "–", null)
                return
            }

            rv.setTextViewText(R.id.empty, context.getString(R.string.w_no_positions))

            val json = Prefs.cachedJson(context, id)
            if (json != null) {
                val d = try { DisplayData.parse(json) } catch (e: Exception) { null }
                if (d != null && d.ausfall.isNotBlank()) rv.setTextViewText(R.id.empty, context.getString(R.string.w_unbekannt, d.ausfall))
                if (d != null && d.brokers.isNotEmpty()) {
                    val broker = resolveBroker(context, id, d)
                    val k = d.brokers[broker]!!
                    rv.setTextViewText(R.id.kpi_broker, brokerLabel(broker))

                    val balText = if (Prefs.hideBalance(context, id)) "••••"
                                  else k.balance?.let { fmt(it, 0) + " $" } ?: "–"
                    setKpi(context, rv, R.id.kpi_balance, balText, null)
                    setKpi(context, rv, R.id.kpi_total, signed(k.totalPnL, 0), k.totalPnL)

                    if (broker == "pionex") {
                        // Bots: „Heute/WinRate" sind hier wenig aussagekräftig → ausblenden,
                        // nur Saldo + Gesamt-PnL zeigen.
                        setKpi(context, rv, R.id.kpi_today, "–", null)
                        setKpi(context, rv, R.id.kpi_winrate, "–", null)
                    } else {
                        setKpi(context, rv, R.id.kpi_today, signed(k.todayPnL, 0), k.todayPnL)
                        setKpi(context, rv, R.id.kpi_winrate, fmt(k.winRate, 0) + "%", null)
                    }
                }
            }

            // Zeit der letzten erfolgreichen Aktualisierung. Liegt sie mehr als drei
            // Abrufintervalle zurück (FUN-GER-001), steht sie rot mit Alter da — sonst
            // sähen Stunden alte Positionen und PnL aktuell aus. Ein einzelner Fehlschlag
            // bleibt still (verwirrte nur), das Alter zählt.
            val ts = Prefs.updatedAt(context, id)
            val jetzt = System.currentTimeMillis()
            val heute = ts > 0 && SimpleDateFormat("yyyyMMdd", Locale.ROOT).format(Date(ts)) ==
                SimpleDateFormat("yyyyMMdd", Locale.ROOT).format(Date(jetzt))
            val tstr = when {
                ts <= 0 -> "–"
                heute -> SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date(ts))
                else -> SimpleDateFormat("dd.MM. HH:mm", Locale.getDefault()).format(Date(ts))
            }
            if (ts > 0 && jetzt - ts > VERALTET_AB_MS) {
                rv.setTextViewText(R.id.updated, context.getString(R.string.w_veraltet, tstr, alterText(jetzt - ts)))
                rv.setTextColor(R.id.updated, ContextCompat.getColor(context, R.color.loss))
            } else {
                rv.setTextViewText(R.id.updated, context.getString(R.string.w_updated, tstr))
                rv.setTextColor(R.id.updated, ContextCompat.getColor(context, R.color.text_muted))
            }
        }

        /** „12 min", „3 h", „2 Tg" — grob genug für einen Blick. */
        private fun alterText(ms: Long): String {
            val min = ms / 60_000
            return when {
                min < 90 -> "$min min"
                min < 48 * 60 -> "${min / 60} h"
                else -> "${min / (24 * 60)} Tg"
            }
        }

        /** Welche Börse oben gezeigt wird: getippte (transient) → Default-Config → Primär → erste. */
        private fun resolveBroker(context: Context, id: Int, d: DisplayData): String {
            val sel = Prefs.selectedBroker(context, id)
            if (sel != null && d.brokers.containsKey(sel)) return sel
            val def = Prefs.defaultBroker(context, id)
            if (def != "auto" && d.brokers.containsKey(def)) return def
            if (d.brokers.containsKey(d.primaryBroker)) return d.primaryBroker
            return d.brokers.keys.first()
        }

        private fun brokerLabel(b: String): String = when (b.lowercase(Locale.ROOT)) {
            "bitunix" -> "Bitunix"
            "bitget"  -> "Bitget"
            "pionex"  -> "Pionex"
            else      -> b.replaceFirstChar { it.uppercase() }
        }

        private fun setKpi(context: Context, rv: RemoteViews, viewId: Int, text: String, signFor: Double?) {
            rv.setTextViewText(viewId, text)
            if (signFor != null) {
                val c = if (signFor >= 0) R.color.profit else R.color.loss
                rv.setTextColor(viewId, ContextCompat.getColor(context, c))
            } else {
                rv.setTextColor(viewId, ContextCompat.getColor(context, R.color.text_primary))
            }
        }

        fun enqueuePeriodic(context: Context) {
            val req = PeriodicWorkRequestBuilder<RefreshWorker>(15, TimeUnit.MINUTES)
                .setConstraints(
                    Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
                )
                .build()
            WorkManager.getInstance(context)
                .enqueueUniquePeriodicWork(PERIODIC_WORK, ExistingPeriodicWorkPolicy.KEEP, req)
        }

        // Einmaliger Refresh (Tap / Add / Save) — BEWUSST OHNE Netz-Constraint:
        // sonst wartet der Job bei fehlendem/instabilem Netz (z.B. VPN-Wechsel auf
        // dem Pixel) ewig und der Spinner dreht endlos. Ohne Constraint läuft er
        // sofort, der Fetch hat selbst 10s Timeout, und updateWidget setzt den
        // Spinner danach IMMER zurück (zeigt sonst „⚠ offline").
        fun triggerRefresh(context: Context, force: Boolean = false) {
            // Entprellung: Auto-Refreshes (onUpdate/Alarm) nur zulassen, wenn der letzte
            // Auto-Refresh länger als AUTO_REFRESH_DEBOUNCE_MS her ist. Bricht die
            // onUpdate→Expedited-Work→PackageChanged→onUpdate-Schleife (~1×/s), ohne
            // legitime Refreshes (Widget-Add, 15-min-Alarm, Tap=force) zu behindern.
            val now = System.currentTimeMillis()
            if (!force && now - Prefs.lastAutoRefresh(context) < AUTO_REFRESH_DEBOUNCE_MS) {
                android.util.Log.d("TJWidget", "Auto-Refresh entprellt")
                return
            }
            Prefs.setLastAutoRefresh(context, now)
            val req = OneTimeWorkRequestBuilder<RefreshWorker>()
                .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
                .build()
            WorkManager.getInstance(context)
                .enqueueUniqueWork(ONESHOT_WORK, ExistingWorkPolicy.REPLACE, req)
        }

        private fun fmt(v: Double, dec: Int) = String.format(Locale.GERMAN, "%,.${dec}f", v)
        private fun signed(v: Double, dec: Int): String {
            val sign = if (v >= 0) "+" else ""
            return sign + String.format(Locale.US, "%.${dec}f", v)
        }
    }
}
