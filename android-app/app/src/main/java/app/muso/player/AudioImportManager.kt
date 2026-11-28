package app.muso.player

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import android.util.AtomicFile
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.UUID
import java.util.concurrent.Executors

/** Imports belong to the application, not a WebView promise or Activity instance. */
object AudioImportManager {
    private val executor = Executors.newSingleThreadExecutor()
    private var folder: File? = null
    private var state = JSONObject().put("phase", "idle")
    @Volatile private var stopRequested = false
    private val active = setOf("choosing", "importing")

    @Synchronized fun initialize(context: Context) {
        if (folder != null) return
        folder = File(context.applicationContext.filesDir, "audio-import").apply { mkdirs() }
        state = try { JSONObject(String(AtomicFile(File(folder!!, "status.json")).readFully(), Charsets.UTF_8)) }
        catch (_: Exception) { JSONObject().put("phase", "idle") }
        if (state.optString("phase") in active) {
            state.put("phase", "interrupted").put("message", "Import interrupted. Choose the files again; songs already saved will be skipped.")
        }
        // Only our own incomplete copies are removed, never downloader work.
        File(context.filesDir, "library/imports").listFiles()?.filter { it.name.startsWith("phone-") }?.forEach { it.delete() }
        persist()
    }
    @Synchronized private fun persist() {
        val file = AtomicFile(File(folder!!, "status.json"))
        val stream = file.startWrite()
        try { stream.write(state.toString().toByteArray()); file.finishWrite(stream) }
        catch (error: Exception) { file.failWrite(stream); throw error }
    }
    @Synchronized fun status(): JSONObject = JSONObject(state.toString())
    @Synchronized fun beginPicker() {
        check(state.optString("phase") !in active) { "An audio import is already open" }
        state = JSONObject().put("phase", "choosing").put("job", UUID.randomUUID().toString())
            .put("saved", 0).put("duplicates", 0).put("completed", 0).put("total", 0).put("errors", JSONArray())
            .put("message", "Choose audio files from your phone…")
        persist()
    }
    @Synchronized fun dismiss() {
        check(state.optString("phase") !in active) { "Wait for the import to finish" }
        state = JSONObject().put("phase", "idle"); persist()
    }
    @Synchronized fun cancel() {
        if (state.optString("phase") != "importing") return
        stopRequested = true
        state.put("stopping", true).put("message", "Stopping import. Songs already saved will be kept…")
        persist()
    }
    @Synchronized fun failed(error: Exception) {
        state.put("phase", "error").put("message", error.message ?: "Could not import audio. Choose the files again to retry safely.")
        persist()
    }
    @Synchronized fun select(context: Context, uris: List<Uri>) {
        // ActivityResult can return to a new Activity, including after process death.
        check(state.optString("phase") != "importing") { "An import is already running" }
        if (uris.isEmpty()) {
            state.put("phase", "idle").put("message", "File selection cancelled."); persist(); return
        }
        stopRequested = false
        state = JSONObject().put("phase", "importing").put("job", UUID.randomUUID().toString())
            .put("saved", 0).put("duplicates", 0).put("completed", 0).put("total", uris.size)
            .put("errors", JSONArray()).put("message", "Preparing your audio…")
        persist()
        val app = context.applicationContext
        executor.execute {
            try {
                val backend = EmbeddedEngine.start(app).get()
                for (uri in uris) {
                    if (stopRequested) break
                    var stopped = false
                    var file: File? = null
                    try {
                        val name = app.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
                            if (it.moveToFirst()) it.getString(0) else null
                        } ?: uri.lastPathSegment ?: "audio"
                        val ext = name.substringAfterLast('.', "").lowercase(java.util.Locale.ROOT)
                        require(ext in setOf("mp3", "m4a", "flac", "wav", "ogg", "opus", "aac")) { "Unsupported audio: $name" }
                        synchronized(this) { state.put("message", "Importing $name…") }
                        val imports = File(app.filesDir, "library/imports").apply { mkdirs() }
                        file = File(imports, "phone-${UUID.randomUUID()}.$ext")
                        (app.contentResolver.openInputStream(uri) ?: error("Could not open $name")).use { input ->
                            file.outputStream().use { output ->
                                val buffer = ByteArray(65536); var total = 0L
                                while (true) {
                                    if (stopRequested) throw java.util.concurrent.CancellationException()
                                    val count = input.read(buffer)
                                    if (count < 0) break
                                    total += count
                                    require(total <= 512L * 1024 * 1024) { "$name exceeds the 512 MB limit" }
                                    check(imports.usableSpace > count + 32L * 1024 * 1024) { "Free up storage, then choose the files again" }
                                    output.write(buffer, 0, count)
                                }
                            }
                        }
                        val result = JSONObject(backend.callAttr("import_file", file.absolutePath, name).toString())
                        synchronized(this) {
                            val key = if (result.optBoolean("duplicate")) "duplicates" else "saved"
                            state.put(key, state.optInt(key) + 1)
                        }
                    } catch (_: java.util.concurrent.CancellationException) {
                        stopped = true
                    } catch (error: Exception) {
                        synchronized(this) { state.getJSONArray("errors").put(error.message ?: "Could not import audio") }
                    } finally {
                        file?.delete()
                        synchronized(this) { if (!stopped) state.put("completed", state.optInt("completed") + 1); persist() }
                    }
                }
                synchronized(this) {
                    state.put("phase", if (stopRequested) "cancelled" else "done").put("stopping", false)
                        .put("message", if (stopRequested) "Import stopped. Your saved songs are safe. Choose the remaining files whenever you're ready." else "Audio import finished.")
                    persist()
                }
            } catch (error: Exception) { failed(error) }
        }
    }
}
