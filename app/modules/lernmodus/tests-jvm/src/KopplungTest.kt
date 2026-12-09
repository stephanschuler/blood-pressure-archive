package de.g4n.bloodpressurearchive.lernmodus

import java.util.Optional
import java.util.concurrent.CompletableFuture
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class KopplungTest {
  // Optional: null nimmt die Queue nicht, melden(null) schließt den Dialog.
  private val gemeldet = LinkedBlockingQueue<Optional<String>>()
  private val kopplung = Kopplung { code -> gemeldet.put(Optional.ofNullable(code)) }

  /** anfragen() blockiert bis zur Antwort: im Hintergrund starten, bis das Handy den Code zeigt. */
  private fun anfragen(code: String, kopplung: Kopplung = this.kopplung): CompletableFuture<HttpResponse> {
    val antwort = CompletableFuture.supplyAsync { kopplung.anfragen(code) }
    assertEquals(code, gemeldet.poll(5, TimeUnit.SECONDS)?.orElse(null))
    return antwort
  }

  private fun CompletableFuture<HttpResponse>.ende() = get(5, TimeUnit.SECONDS).also {
    assertEquals(Optional.empty(), gemeldet.poll(5, TimeUnit.SECONDS), "Dialog geschlossen")
  }

  private fun koppeln(code: String): String {
    val antwort = anfragen(code)
    kopplung.antworten(code, true)
    return antwort.ende().headers.getValue("Set-Cookie").substringBefore(';')
  }

  @Test
  fun `Ja setzt ein Sitzungscookie, danach ist die Kopplung wieder frei`() {
    val antwort = anfragen("K7MPX2")
    kopplung.antworten("K7MPX2", true)
    val ende = antwort.ende()
    assertEquals(204, ende.status)
    val cookie = ende.headers.getValue("Set-Cookie")
    assertTrue(Regex("""sitzung=[0-9a-f]{64}; Path=/; Secure; HttpOnly; SameSite=Strict""").matches(cookie), cookie)
    assertTrue(kopplung.hatSitzung(mapOf("cookie" to cookie.substringBefore(';'))))
    anfragen("ABCDEF").also { kopplung.antworten("ABCDEF", false) }.ende()
  }

  @Test
  fun `Nein ist 403 ohne Sitzung`() {
    val antwort = anfragen("K7MPX2")
    kopplung.antworten("K7MPX2", false)
    val ende = antwort.ende()
    assertEquals(403, ende.status)
    assertFalse("Set-Cookie" in ende.headers)
  }

  @Test
  fun `Antwort mit anderem Code gilt nicht`() {
    val antwort = anfragen("K7MPX2")
    kopplung.antworten("ABCDEF", true)
    assertFalse(antwort.isDone)
    kopplung.antworten("K7MPX2", false)
    assertEquals(403, antwort.ende().status)
  }

  @Test
  fun `zweite Kopplung während einer offenen ist 409`() {
    val antwort = anfragen("K7MPX2")
    assertEquals(409, kopplung.anfragen("ABCDEF").status)
    kopplung.antworten("K7MPX2", false)
    antwort.ende()
  }

  @Test
  fun `ohne Antwort nach dem Zeitlimit 408`() {
    val kurz = Kopplung(zeitlimitMs = 50) { code -> gemeldet.put(Optional.ofNullable(code)) }
    assertEquals(408, anfragen("K7MPX2", kurz).ende().status)
  }

  @Test
  fun `beenden bricht die offene Kopplung mit 503 ab und beendet die Sitzung`() {
    val cookie = koppeln("K7MPX2")
    val antwort = anfragen("ABCDEF")
    kopplung.beenden()
    assertEquals(503, antwort.ende().status)
    assertFalse(kopplung.hatSitzung(mapOf("cookie" to cookie)))
  }

  @Test
  fun `Sitzung nur mit dem Cookie der letzten Kopplung, auch zwischen anderen Cookies`() {
    assertFalse(kopplung.hatSitzung(mapOf("cookie" to "sitzung=")))
    val alt = koppeln("K7MPX2")
    val neu = koppeln("ABCDEF")
    assertFalse(kopplung.hatSitzung(mapOf("cookie" to alt)))
    assertTrue(kopplung.hatSitzung(mapOf("cookie" to "theme=dunkel; $neu; andere=1")))
    assertFalse(kopplung.hatSitzung(mapOf("cookie" to "${neu}0")))
    assertFalse(kopplung.hatSitzung(mapOf("cookie" to "x$neu")))
    assertFalse(kopplung.hatSitzung(emptyMap()))
  }
}
