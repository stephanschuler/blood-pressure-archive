package de.g4n.bloodpressurearchive.lernmodus

import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.CancellationException
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

// Alphabet wie in trainingsseite/kopplung.ts; ein anderer Code endet in der Sitzungsprüfung mit 403.
val KOPPLUNG = Regex("/kopplung/([A-HJ-NP-Z2-9]{6})")

private const val ZEITLIMIT_MS = 60_000L
private const val COOKIE = "sitzung"

/** Der Browser nennt einen Code, das Handy fragt „Bist das du?“; nach Ja gilt eine Sitzung, bis [beenden]. */
class Kopplung(private val zeitlimitMs: Long = ZEITLIMIT_MS, private val melden: (code: String?) -> Unit) {
  private var offen: Pair<String, CompletableFuture<Boolean>>? = null
  @Volatile private var sitzung: String? = null

  /** Wartet auf [antworten], höchstens 60 s; eine Kopplung zugleich. */
  fun anfragen(code: String): HttpResponse {
    val zusage = CompletableFuture<Boolean>()
    synchronized(this) {
      if (offen != null) return text(409, "Another coupling is pending")
      offen = code to zusage
      melden(code)
    }
    try {
      val bestaetigt = try {
        zusage.get(zeitlimitMs, TimeUnit.MILLISECONDS)
      } catch (error: TimeoutException) {
        return text(408, "No answer on the phone")
      } catch (error: CancellationException) {
        return text(503, "Learning mode stopped")
      }
      if (!bestaetigt) return text(403, "Coupling rejected")
      val schluessel = ByteArray(32).also(SecureRandom()::nextBytes).joinToString("") { "%02x".format(it) }
      sitzung = schluessel
      return HttpResponse(204, "text/plain", "", mapOf("Set-Cookie" to "$COOKIE=$schluessel; Path=/; Secure; HttpOnly; SameSite=Strict"))
    } finally {
      synchronized(this) {
        offen = null
        melden(null)
      }
    }
  }

  fun antworten(code: String, bestaetigt: Boolean) {
    synchronized(this) { offen?.takeIf { it.first == code }?.second?.complete(bestaetigt) }
  }

  fun hatSitzung(headers: Map<String, String>): Boolean {
    val erwartet = sitzung ?: return false
    val wert = headers["cookie"]?.split(';')?.map { it.trim() }?.firstOrNull { it.startsWith("$COOKIE=") }?.substringAfter('=')
      ?: return false
    return MessageDigest.isEqual(wert.toByteArray(), erwartet.toByteArray())
  }

  fun beenden() {
    synchronized(this) {
      sitzung = null
      offen?.second?.cancel(false)
    }
  }
}
