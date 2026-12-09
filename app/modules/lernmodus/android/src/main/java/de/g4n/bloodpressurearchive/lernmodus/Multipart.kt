package de.g4n.bloodpressurearchive.lernmodus

import java.io.ByteArrayInputStream
import java.io.InputStream
import java.io.SequenceInputStream
import java.util.Enumeration
import java.util.UUID

class Part(val name: String, val length: Long)

/**
 * multipart/form-data with a fixed length, split by `Response.formData()` in the browser. [read] runs per part
 * while sending, so only one part is in memory at a time; [onClose] runs once the server is done with the body.
 */
fun multipart(parts: List<Part>, type: String, read: (Part) -> ByteArray, onClose: () -> Unit): HttpResponse {
  val boundary = UUID.randomUUID().toString()
  // Without filename, formData() decodes the part as a UTF-8 string and binary bytes are lost.
  fun head(part: Part) =
    "--$boundary\r\nContent-Disposition: form-data; name=\"${part.name}\"; filename=\"${part.name}\"\r\nContent-Type: $type\r\n\r\n"
      .toByteArray()
  val crlf = "\r\n".toByteArray()
  val tail = "--$boundary--\r\n".toByteArray()
  val length = parts.sumOf { head(it).size + it.length + crlf.size } + tail.size
  val chunks = parts.asSequence().flatMap { part ->
    sequence {
      yield(head(part))
      val bytes = read(part)
      check(bytes.size.toLong() == part.length) { "Part ${part.name} has ${bytes.size} bytes, announced ${part.length}" }
      yield(bytes)
      yield(crlf)
    }
  }.plus(tail).map { ByteArrayInputStream(it) }.iterator()
  val body = object : SequenceInputStream(object : Enumeration<InputStream> {
    override fun hasMoreElements() = chunks.hasNext()
    override fun nextElement() = chunks.next()
  }) {
    private var closed = false

    // super.close() would pull every remaining part just to close it. NanoHTTPD closes twice.
    override fun close() {
      if (!closed) onClose()
      closed = true
    }
  }
  return HttpResponse(200, "multipart/form-data; boundary=$boundary", body, length)
}
