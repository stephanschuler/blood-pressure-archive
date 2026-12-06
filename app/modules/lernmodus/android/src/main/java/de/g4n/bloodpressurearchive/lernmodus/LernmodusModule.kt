package de.g4n.bloodpressurearchive.lernmodus

import android.view.WindowManager
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.net.Inet4Address
import java.net.NetworkInterface

// Fest: Chrome merkt sich die Zertifikatsausnahme je Host.
private const val PORT = 8443

// Belege für Schritt 2, ohne DevTools abzulesen: Training braucht WebGPU, Worker mit geteiltem
// Speicher (crossOriginIsolated) und OPFS als Foto-Cache. Kein `$` im Skript: Kotlin setzt sonst ein.
private const val TESTSEITE = """<!doctype html>
<html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Lern-Modus</title>
<h1>Lern-Modus</h1>
<p>Verbindung zum Handy steht.</p>
<ul id="belege" style="font: 16px monospace; list-style: none; padding: 0"></ul>
<script>
const belege = document.getElementById('belege');
async function pruefen(name, probe) {
  let ok, text;
  try { [ok, text] = await probe(); } catch (e) { [ok, text] = [false, String(e)]; }
  const li = document.createElement('li');
  li.textContent = (ok ? '\u2705 ' : '\u274C ') + name + ': ' + text;
  belege.append(li);
}
(async () => {
  await pruefen('isSecureContext', () => [isSecureContext, String(isSecureContext)]);
  await pruefen('crossOriginIsolated', () => [crossOriginIsolated, String(crossOriginIsolated)]);
  await pruefen('WebGPU-Adapter', async () => {
    if (!navigator.gpu) return [false, 'navigator.gpu fehlt'];
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) return [false, 'requestAdapter() liefert null'];
    return [true, [adapter.info?.vendor, adapter.info?.architecture].filter(Boolean).join(' ') || 'vorhanden'];
  });
  await pruefen('OPFS', async () => {
    const ordner = await navigator.storage.getDirectory();
    const datei = await ordner.getFileHandle('probe', { create: true });
    const schreiben = await datei.createWritable();
    await schreiben.write('ok');
    await schreiben.close();
    const gelesen = await (await datei.getFile()).text();
    await ordner.removeEntry('probe');
    const { quota } = await navigator.storage.estimate();
    return [gelesen === 'ok', 'schreiben und lesen ' + (gelesen === 'ok' ? 'geht' : 'scheitert') + ', Kontingent ' + Math.round(quota / 1e6) + ' MB'];
  });
})();
</script>
</html>"""

// COOP und COEP auf jeder Antwort: Auch Worker-Skripte brauchen sie, sonst endet crossOriginIsolated.
private val ISOLATION = mapOf(
  "Cross-Origin-Opener-Policy" to "same-origin",
  "Cross-Origin-Embedder-Policy" to "require-corp",
)

class LernmodusModule : Module() {
  private var server: Server? = null
  private var adresse: String? = null
  private val tls by lazy { tlsContext(File(appContext.persistentFilesDirectory, "lernmodus.p12")) }

  override fun definition() = ModuleDefinition {
    Name("Lernmodus")
    Events("onZustand")

    Function("adresse") { adresse }

    Function("fingerabdruck") { tls.fingerprint }

    AsyncFunction("start") { start() }

    Function("stop") { stop() }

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
    val laufend = server ?: return
    server = null
    adresse = null
    laufend.stop()
    bildschirmAn(false)
    sendEvent("onZustand", mapOf("adresse" to null))
  }

  private fun antworten(request: HttpRequest): HttpResponse =
    if (request.method == "GET" && request.path == "/") HttpResponse(200, "text/html; charset=utf-8", TESTSEITE, ISOLATION)
    else HttpResponse(404, "text/plain", "Not found", ISOLATION)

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
