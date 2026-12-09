package de.g4n.bloodpressurearchive.lernmodus

import java.io.File
import java.math.BigInteger
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.SecureRandom
import java.security.Signature
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.security.spec.ECGenParameterSpec
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SSLContext

private const val ALIAS = "lernmodus"

// Protects nothing: the file lives in the app's private storage.
private val PASSWORD = "lernmodus".toCharArray()

private const val DAY = 24 * 60 * 60 * 1000L

/** [fingerprint]: start of the certificate's SHA-256 fingerprint, as Chrome's certificate viewer shows it. */
class Tls(val context: SSLContext, val fingerprint: String)

/** TLS with the self-signed certificate in [file]; created once if missing, then kept. */
fun tlsContext(file: File): Tls {
  val store = KeyStore.getInstance("PKCS12")
  if (file.exists()) {
    file.inputStream().use { store.load(it, PASSWORD) }
  } else {
    store.load(null, null)
    val (key, certificate) = createCertificate()
    store.setKeyEntry(ALIAS, key, PASSWORD, arrayOf(certificate))
    // A file cut short by a kill would fail every later start.
    val temporaryFile = File(file.path + ".tmp")
    temporaryFile.outputStream().use { store.store(it, PASSWORD) }
    check(temporaryFile.renameTo(file)) { "Cannot move $temporaryFile to $file" }
  }
  val keyManagers = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm()).apply { init(store, PASSWORD) }
  val context = SSLContext.getInstance("TLS").apply { init(keyManagers.keyManagers, null, null) }
  return Tls(context, fingerprint(store.getCertificate(ALIAS).encoded))
}

// 8 of 32 bytes: a forged certificate would have to match 64 bits.
fun fingerprint(encodedCertificate: ByteArray): String =
  MessageDigest.getInstance("SHA-256").digest(encodedCertificate).take(8).joinToString(" ") { "%02X".format(it) }

/** EC P-256, SHA256withECDSA, X.509 v3 without extensions, encoded by hand, without BouncyCastle. */
fun createCertificate(): Pair<PrivateKey, X509Certificate> {
  val keys = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()
  val now = System.currentTimeMillis()
  val toBeSigned = sequence(
    der(0xA0, der(0x02, byteArrayOf(2))),
    der(0x02, BigInteger(63, SecureRandom()).setBit(62).toByteArray()),
    ECDSA_SHA256,
    NAME,
    // A day back: the Mac's clock may run behind the phone's.
    sequence(utcTime(Date(now - DAY)), utcTime(Date(now + 20 * 365 * DAY))),
    NAME,
    keys.public.encoded,
  )
  val signature = Signature.getInstance("SHA256withECDSA").run { initSign(keys.private); update(toBeSigned); sign() }
  val encoded = sequence(toBeSigned, ECDSA_SHA256, der(0x03, byteArrayOf(0) + signature))

  val certificate = CertificateFactory.getInstance("X.509").generateCertificate(encoded.inputStream()) as X509Certificate
  certificate.verify(keys.public)
  certificate.checkValidity()
  return keys.private to certificate
}

private val ECDSA_SHA256 = sequence(oid(0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x04, 0x03, 0x02))

private val NAME = sequence(der(0x31, sequence(oid(0x55, 0x04, 0x03), der(0x0C, "Blood Pressure Archive".toByteArray()))))

private fun oid(vararg bytes: Int) = der(0x06, ByteArray(bytes.size) { index -> bytes[index].toByte() })

private fun utcTime(date: Date) = der(
  0x17,
  SimpleDateFormat("yyMMddHHmmss'Z'", Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(date).toByteArray(),
)

private fun sequence(vararg parts: ByteArray) = der(0x30, *parts)

private fun der(tag: Int, vararg parts: ByteArray): ByteArray {
  val body = parts.fold(ByteArray(0)) { all, part -> all + part }
  val bodySize = body.size
  val length = when {
    bodySize < 0x80 -> byteArrayOf(bodySize.toByte())
    bodySize < 0x100 -> byteArrayOf(0x81.toByte(), bodySize.toByte())
    else -> byteArrayOf(0x82.toByte(), (bodySize shr 8).toByte(), bodySize.toByte())
  }
  return byteArrayOf(tag.toByte()) + length + body
}
