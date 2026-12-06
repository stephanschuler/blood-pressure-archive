package de.g4n.bloodpressurearchive.lernmodus

import fi.iki.elonen.NanoHTTPD
import javax.net.ssl.SSLContext

class HttpRequest(val method: String, val path: String, val headers: Map<String, String>)

class HttpResponse(val status: Int, val mimeType: String, val body: String, val headers: Map<String, String> = emptyMap())

interface Server {
  fun stop()
}

// Tauschstelle: Nur diese Datei kennt NanoHTTPD 2.3.1, seit 2016 ungepflegt. Ersatz wäre ein
// eigener Server auf SSLServerSocket; er muss nur startServer() erfüllen.
fun startServer(host: String, port: Int, tls: SSLContext, handle: (HttpRequest) -> HttpResponse): Server {
  val server = object : NanoHTTPD(host, port), Server {
    override fun serve(session: IHTTPSession): Response {
      val response = handle(HttpRequest(session.method.name, session.uri, session.headers))
      val status = checkNotNull(Response.Status.lookup(response.status)) { "Unknown HTTP status ${response.status}" }
      return newFixedLengthResponse(status, response.mimeType, response.body).apply { response.headers.forEach(::addHeader) }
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
