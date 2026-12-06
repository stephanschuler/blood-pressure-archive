package de.g4n.bloodpressurearchive.lernmodus

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

class MultipartTest {
  private val bytes = mapOf("1" to ByteArray(3) { 7 }, "12" to ByteArray(0), "345" to ByteArray(70_000) { (it % 251).toByte() })
  private val parts = bytes.map { (name, data) -> Part(name, data.size.toLong()) }

  @Test
  fun `announced length matches the body, parts in order with filename`() {
    var closed = 0
    val response = multipart(parts, "image/jpeg", { bytes.getValue(it.name) }, { closed++ })
    val body = response.body.readBytes()
    assertEquals(response.length, body.size.toLong())
    val boundary = response.mimeType.substringAfter("boundary=")
    val text = String(body, Charsets.ISO_8859_1)
    val sections = text.split("--$boundary").drop(1)
    assertEquals("--\r\n", sections.last())
    sections.dropLast(1).zip(bytes.entries).forEach { (section, entry) ->
      val (head, content) = section.split("\r\n\r\n", limit = 2)
      assertEquals("\r\nContent-Disposition: form-data; name=\"${entry.key}\"; filename=\"${entry.key}\"\r\nContent-Type: image/jpeg", head)
      assertEquals(String(entry.value, Charsets.ISO_8859_1) + "\r\n", content)
    }
    response.body.close()
    response.body.close()
    assertEquals(1, closed)
  }

  @Test
  fun `a part with other bytes than announced fails while sending`() {
    val response = multipart(parts, "image/jpeg", { ByteArray(1) }, {})
    assertFailsWith<IllegalStateException> { response.body.readBytes() }
  }
}
