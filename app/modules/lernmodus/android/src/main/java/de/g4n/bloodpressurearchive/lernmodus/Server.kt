package de.g4n.bloodpressurearchive.lernmodus

import fi.iki.elonen.NanoHTTPD
import java.io.ByteArrayInputStream
import java.io.EOFException
import java.io.File
import java.io.InputStream
import javax.net.ssl.SSLContext

class HttpRequest(
  val method: String,
  val path: String,
  val query: String?,
  val headers: Map<String, String>,
  val bodyLength: Long,
  private val input: InputStream,
) {
  private var remaining = bodyLength
  val consumed get() = remaining == 0L

  fun copyBodyTo(file: File) = file.outputStream().use { output ->
    val buffer = ByteArray(64 * 1024)
    while (remaining > 0) {
      val bytesRead = input.read(buffer, 0, minOf(buffer.size.toLong(), remaining).toInt())
      if (bytesRead < 0) throw EOFException("Request body ended early")
      output.write(buffer, 0, bytesRead)
      remaining -= bytesRead
    }
  }
}

class HttpResponse(
  val status: Int,
  val mimeType: String,
  val body: InputStream,
  val length: Long,
  val headers: Map<String, String> = emptyMap(),
) {
  constructor(status: Int, mimeType: String, body: ByteArray, headers: Map<String, String> = emptyMap()) :
    this(status, mimeType, ByteArrayInputStream(body), body.size.toLong(), headers)

  constructor(status: Int, mimeType: String, body: String, headers: Map<String, String> = emptyMap()) :
    this(status, mimeType, body.toByteArray(), headers)
}

fun text(status: Int, text: String) = HttpResponse(status, "text/plain; charset=utf-8", text)

interface Server {
  fun stop()
}

// Tauschstelle: Nur diese Datei kennt NanoHTTPD 2.3.1, seit 2016 ungepflegt. Ersatz wäre ein
// eigener Server auf SSLServerSocket; er muss nur startServer() erfüllen.
fun startServer(host: String, port: Int, tls: SSLContext, handle: (HttpRequest) -> HttpResponse): Server {
  val server = object : NanoHTTPD(host, port), Server {
    override fun serve(session: IHTTPSession): Response {
      val length = session.headers["content-length"]?.toLongOrNull()?.coerceAtLeast(0) ?: 0
      val request = HttpRequest(session.method.name, session.uri, session.queryParameterString, session.headers, length, session.inputStream)
      val response = handle(request)
      // 2.3.1 lacks some codes (504 among them); without a fallback the connection would just drop.
      val status = Response.Status.lookup(response.status) ?: object : Response.IStatus {
        override fun getRequestStatus() = response.status
        override fun getDescription() = "${response.status}"
      }
      return newFixedLengthResponse(status, response.mimeType, response.body, response.length).apply {
        response.headers.forEach(::addHeader)
        // Ungelesener Körper stünde sonst als nächste Anfrage auf der Verbindung.
        if (!request.consumed) closeConnection(true)
      }
    }

    // 2.3.1 gzips text/* and JSON as a chunked body, even on 204: Chrome reads those bytes as the start of
    // the next response on the connection, and that fetch() fails.
    override fun useGzipWhenAccepted(response: Response) = false

    override fun stop() = super<NanoHTTPD>.stop()
  }
  server.makeSecure(tls.serverSocketFactory, null)
  server.start(NanoHTTPD.SOCKET_READ_TIMEOUT, true)
  return server
}
