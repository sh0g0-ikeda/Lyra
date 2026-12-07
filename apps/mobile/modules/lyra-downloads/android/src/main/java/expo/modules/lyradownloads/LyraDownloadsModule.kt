package expo.modules.lyradownloads

import android.database.sqlite.SQLiteFullException
import android.content.ContentValues
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.system.ErrnoException
import android.system.OsConstants
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.IOException
import java.io.OutputStream

class LyraDownloadsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("LyraDownloads")

    // AsyncFunction runs on Expo's worker queue; copying never blocks the UI thread.
    AsyncFunction("savePdfToDownloads") { sourceUri: String, filename: String ->
      try {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
          throw IOException("Downloads requires Android 10")
        }
        val context = appContext.reactContext ?: throw IOException("App unavailable")
        val resolver = context.contentResolver
        val collection = MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
        PdfDownloadWriter.save(sourceUri, filename, arrayOf(context.cacheDir, context.filesDir),
          object : PdfDownloadWriter.Destination {
            override fun create(filename: String): String {
              val values = ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, filename)
                put(MediaStore.MediaColumns.MIME_TYPE, "application/pdf")
                put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                put(MediaStore.MediaColumns.IS_PENDING, 1)
              }
              return resolver.insert(collection, values)?.toString()
                ?: throw IOException("Downloads unavailable")
            }

            override fun open(uri: String): OutputStream =
              resolver.openOutputStream(Uri.parse(uri), "w")
                ?: throw IOException("Downloads unavailable")

            override fun publish(uri: String) {
              val values = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
              if (resolver.update(Uri.parse(uri), values, null, null) != 1) {
                throw IOException("Downloads publication failed")
              }
            }

            override fun delete(uri: String) {
              resolver.delete(Uri.parse(uri), null, null)
            }
          })
      } catch (error: Exception) {
        // Keep native paths/provider details out of JS and user-visible error messages.
        val full = generateSequence<Throwable>(error) { it.cause }.take(16).any {
          it is SQLiteFullException ||
            (it is ErrnoException && it.errno == OsConstants.ENOSPC) ||
            it.message?.contains("ENOSPC", ignoreCase = true) == true ||
            it.message?.contains("No space left", ignoreCase = true) == true
        }
        val code = if (full) "STORAGE_FULL" else "DOWNLOAD_INTERRUPTED"
        throw CodedException(code, code, null)
      }
    }
  }
}
