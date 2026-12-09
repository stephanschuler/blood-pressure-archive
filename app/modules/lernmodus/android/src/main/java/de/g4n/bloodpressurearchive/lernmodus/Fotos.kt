package de.g4n.bloodpressurearchive.lernmodus

import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

// Byte- statt Anzahlgrenze, Fotos sind verschieden groß.
private const val STAPEL_MAX = 16L * 1024 * 1024

/** Liest `fotos.db` der App mit der SQLite der Plattform; die Bytes laufen nicht durch JS. */
class Fotos(private val datei: File) {
  // Nur lesend: Eine zweite SQLite im selben Prozess sieht die Sperren von expo-sqlite nicht und hielte dessen
  // offenes Journal für liegengeblieben; lesend bricht sie ab, statt zurückzurollen. Der leere Fehlerhandler
  // ersetzt Androids Standard, der die Datei bei vermuteter Beschädigung löscht.
  private fun oeffnen() = SQLiteDatabase.openDatabase(
    datei.path, null, SQLiteDatabase.OPEN_READONLY or SQLiteDatabase.NO_LOCALIZED_COLLATORS,
  ) {}

  fun index(): HttpResponse {
    val liste = JSONArray()
    oeffnen().use { database ->
      database.rawQuery("SELECT id, zeit, sys, dia, puls, length(jpeg) FROM foto ORDER BY id", null).use { cursor ->
        while (cursor.moveToNext()) {
          liste.put(JSONObject()
            .put("id", cursor.getLong(0)).put("zeit", cursor.getString(1))
            .put("sys", cursor.wert(2)).put("dia", cursor.wert(3)).put("puls", cursor.wert(4))
            .put("size", cursor.getLong(5)))
        }
      }
    }
    return HttpResponse(200, "application/json; charset=utf-8", liste.toString())
  }

  /** Fotos ab [ab] bis [STAPEL_MAX], mindestens eins; ohne Foto 204. Hält nie mehr als ein Foto im Speicher. */
  fun stapel(ab: Long): HttpResponse {
    val database = oeffnen()
    try {
      val teile = mutableListOf<Part>()
      var summe = 0L
      database.rawQuery("SELECT id, length(jpeg) FROM foto WHERE id >= ? ORDER BY id", arrayOf("$ab")).use { cursor ->
        while (cursor.moveToNext() && (teile.isEmpty() || summe + cursor.getLong(1) <= STAPEL_MAX)) {
          teile += Part(cursor.getString(0), cursor.getLong(1))
          summe += cursor.getLong(1)
        }
      }
      if (teile.isEmpty()) {
        database.close()
        return HttpResponse(204, "text/plain", ByteArray(0))
      }
      return multipart(teile, "image/jpeg", { teil ->
        database.rawQuery("SELECT jpeg FROM foto WHERE id = ?", arrayOf(teil.name)).use { cursor ->
          check(cursor.moveToNext()) { "Photo ${teil.name} vanished" }
          cursor.getBlob(0)
        }
      }, database::close)
    } catch (error: Exception) {
      database.close()
      throw error
    }
  }
}

private fun Cursor.wert(column: Int): Any = if (isNull(column)) JSONObject.NULL else getInt(column)
