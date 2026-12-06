package de.g4n.bloodpressurearchive.lernmodus

import android.media.ExifInterface
import android.net.Uri
import android.util.Log
import android.view.WindowManager
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import java.io.File
import java.net.Inet4Address
import java.net.NetworkInterface
import java.util.UUID
import java.util.concurrent.CancellationException
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

// Fest: Chrome merkt sich die Zertifikatsausnahme je Host.
private const val PORT = 8443

// COOP und COEP auf jeder Antwort: Auch Worker-Skripte brauchen sie, sonst endet crossOriginIsolated.
private val ISOLATION = mapOf(
  "Cross-Origin-Opener-Policy" to "same-origin",
  "Cross-Origin-Embedder-Policy" to "require-corp",
)

// Trainingsseite, von buildenv/build-apk.sh in die Assets gebündelt.
private const val SEITE = "trainingsseite"
private val SEITENDATEI = Regex("""/([\w-]+\.(html|js))?""")
private val MIME = mapOf("html" to "text/html; charset=utf-8", "js" to "text/javascript; charset=utf-8")

// Archivfotos bis 2,7 MB; die Grenze hält nur Unfug vom Speicher fern.
private const val KOERPER_MAX = 64L * 1024 * 1024
private const val ZEITLIMIT_S = 120L

// Was exifTime() in src/exif.ts auswertet.
private val EXIF_ZEIT = listOf(
  ExifInterface.TAG_DATETIME_ORIGINAL, ExifInterface.TAG_DATETIME,
  ExifInterface.TAG_OFFSET_TIME_ORIGINAL, ExifInterface.TAG_OFFSET_TIME,
)

private val STAPEL_AB = Regex("""ab=(\d{1,18})""")

/** Was JS auf `onAnfrage` meldet: `json` schon als Text, `datei` als `file://`-URI, bei `temporaer` nach dem Senden gelöscht. */
class Antwort : Record {
  @Field val status: Int = 500
  @Field val json: String? = null
  @Field val datei: String? = null
  @Field val temporaer: Boolean = false
}

class LernmodusModule : Module() {
  private var server: Server? = null
  private var adresse: String? = null
  private val offen = ConcurrentHashMap<String, CompletableFuture<Antwort>>()
  private val kopplung = Kopplung { code -> sendEvent("onKopplung", mapOf("code" to code)) }
  private val tls by lazy { tlsContext(File(appContext.persistentFilesDirectory, "lernmodus.p12")) }
  // Ort wie defaultDatabaseDirectory von expo-sqlite (src/db.ts).
  private val fotos by lazy { Fotos(File(appContext.persistentFilesDirectory, "SQLite/fotos.db")) }

  override fun definition() = ModuleDefinition {
    Name("Lernmodus")
    Events("onZustand", "onAnfrage", "onKopplung")

    Function("adresse") { adresse }

    Function("fingerabdruck") { tls.fingerprint }

    AsyncFunction("start") { start() }

    Function("stop") { stop() }

    // Nicht angenommen nach Zeitlimit oder stop(): Dann sendet und löscht niemand die Datei.
    Function("antworten") { id: String, antwort: Antwort ->
      if (offen[id]?.complete(antwort) != true && antwort.temporaer) antwort.datei?.let { uri -> Uri.parse(uri).path?.let(::File)?.delete() }
    }

    Function("koppeln") { code: String, bestaetigt: Boolean -> kopplung.antworten(code, bestaetigt) }

    Function("exif") { datei: String ->
      val exif = ExifInterface(checkNotNull(Uri.parse(datei).path) { "Invalid file URI $datei" })
      EXIF_ZEIT.mapNotNull { tag -> exif.getAttribute(tag)?.let { tag to it } }.toMap()
    }

    // Nur im Vordergrund: Im Hintergrund hielte niemand den Server im Blick.
    OnActivityEntersBackground { stop() }

    OnDestroy { stop() }
  }

  @Synchronized
  private fun start(): String {
    stop()
    val host = wlanAdresse() ?: throw IllegalStateException("No Wi-Fi address")
    server = startServer(host, PORT, tls.context, ::antworten)
    val adresse = "$host:$PORT"
    this.adresse = adresse
    // Der Archiv-Upload dauert etwa 25 min; ohne das ginge das Display aus und mit ihm der Server.
    bildschirmAn(true)
    sendEvent("onZustand", mapOf("adresse" to adresse))
    return adresse
  }

  @Synchronized
  private fun stop() {
    kopplung.beenden()
    val laufend = server ?: return
    server = null
    adresse = null
    laufend.stop()
    offen.values.forEach { it.cancel(false) }
    bildschirmAn(false)
    sendEvent("onZustand", mapOf("adresse" to null))
  }

  private fun antworten(request: HttpRequest): HttpResponse {
    val response = try {
      val datei = SEITENDATEI.matchEntire(request.path)
      val code = KOPPLUNG.matchEntire(request.path)?.groupValues?.get(1)
      when {
        request.method == "GET" && datei != null -> seitendatei(datei.groupValues[1].ifEmpty { "index.html" })
        request.method == "POST" && code != null -> kopplung.anfragen(code)
        // Vor dem Lesen des Körpers: Ohne Sitzung landet keine Datei im Cache.
        !kopplung.hatSitzung(request.headers) -> text(403, "No session")
        request.method == "GET" && request.path == "/fotos/index" -> fotos.index()
        request.method == "GET" && request.path == "/fotos/batch" ->
          STAPEL_AB.matchEntire(request.query.orEmpty())?.let { fotos.stapel(it.groupValues[1].toLong()) }
            ?: text(400, "Expected ?ab=<id>")
        else -> weiterreichen(request)
      }
    } catch (error: Exception) {
      Log.e("Lernmodus", "${request.method} ${request.path} failed", error)
      text(500, "Internal error")
    }
    return HttpResponse(response.status, response.mimeType, response.body, response.length, response.headers + ISOLATION)
  }

  private fun seitendatei(name: String): HttpResponse {
    val assets = appContext.reactContext?.assets ?: throw IllegalStateException("No React context")
    val bytes = try {
      assets.open("$SEITE/$name").use { it.readBytes() }
    } catch (error: java.io.FileNotFoundException) {
      return text(404, "Not found")
    }
    return HttpResponse(200, MIME[name.substringAfterLast('.')] ?: "application/octet-stream", bytes)
  }

  // Bytes bleiben in Kotlin: JS bekommt den Körper als Datei und antwortet mit JSON oder einem Dateipfad.
  private fun weiterreichen(request: HttpRequest): HttpResponse {
    if (request.bodyLength > KOERPER_MAX) return text(413, "Request body too large")
    val koerper = if (request.bodyLength > 0) File.createTempFile("anfrage", null, appContext.cacheDirectory) else null
    val id = UUID.randomUUID().toString()
    val zusage = CompletableFuture<Antwort>()
    offen[id] = zusage
    try {
      koerper?.let(request::copyBodyTo)
      sendEvent("onAnfrage", mapOf(
        "id" to id, "method" to request.method, "path" to request.path, "query" to request.query,
        "headers" to request.headers, "datei" to koerper?.let { Uri.fromFile(it).toString() },
      ))
      val antwort = try {
        zusage.get(ZEITLIMIT_S, TimeUnit.SECONDS)
      } catch (error: TimeoutException) {
        return text(504, "No answer from app")
      } catch (error: CancellationException) {
        return text(503, "Learning mode stopped")
      }
      antwort.datei?.let { uri ->
        // Geöffnet vor dem Löschen im finally: Antwortet JS mit dem Körper selbst, bleibt er so lesbar.
        val datei = File(checkNotNull(Uri.parse(uri).path) { "Invalid file URI $uri" })
        val laenge = datei.length()
        val inhalt = datei.inputStream()
        // Der offene Strom liest weiter, bis NanoHTTPD ihn schließt; der Platz wird erst dann frei.
        if (antwort.temporaer) datei.delete()
        return HttpResponse(antwort.status, "application/octet-stream", inhalt, laenge)
      }
      return HttpResponse(antwort.status, "application/json; charset=utf-8", antwort.json ?: "")
    } finally {
      offen.remove(id)
      koerper?.delete()
    }
  }

  private fun bildschirmAn(an: Boolean) {
    val activity = appContext.currentActivity ?: return
    val flag = WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
    activity.runOnUiThread { if (an) activity.window.addFlags(flag) else activity.window.clearFlags(flag) }
  }

  private fun wlanAdresse(): String? =
    NetworkInterface.getNetworkInterfaces()?.toList().orEmpty()
      .filter { it.isUp && it.name.startsWith("wlan") }
      .flatMap { it.inetAddresses.toList() }
      .firstOrNull { it is Inet4Address && !it.isLoopbackAddress }
      ?.hostAddress
}
