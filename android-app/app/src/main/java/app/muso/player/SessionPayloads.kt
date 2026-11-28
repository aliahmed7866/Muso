package app.muso.player

import android.os.SystemClock
import org.json.JSONObject
import java.util.UUID

/** Both components run in this process. Keep large queues out of Binder bundles. */
object SessionPayloads {
    private data class Entry(val value: JSONObject, val created: Long)
    private val entries = linkedMapOf<String, Entry>()
    @Synchronized fun put(value: JSONObject): String {
        val now = SystemClock.elapsedRealtime()
        entries.entries.removeAll { now - it.value.created > 60_000 }
        check(entries.size < 16) { "Player is busy. Please try again." }
        val token = UUID.randomUUID().toString()
        entries[token] = Entry(value, now)
        return token
    }
    @Synchronized fun take(token: String): JSONObject = entries.remove(token)?.value ?: error("Playback request expired. Please retry.")
    @Synchronized fun discard(token: String) { entries.remove(token) }
}
