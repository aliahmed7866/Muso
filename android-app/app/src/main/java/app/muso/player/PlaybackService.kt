package app.muso.player

import android.app.PendingIntent
import android.content.Intent
import android.media.audiofx.Equalizer
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.SystemClock
import android.os.Looper
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.Timeline
import java.util.UUID
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import androidx.media3.session.SessionCommand
import androidx.media3.session.SessionError
import androidx.media3.session.SessionResult
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

@UnstableApi
class PlaybackService : MediaSessionService() {
    companion object {
        const val COMMAND = "app.muso.player.CONTROL"
        // Main-thread lifecycle count lets recovery tests wait for actual teardown,
        // rather than the earlier removal of Android's running-service record.
        internal var activeInstances = 0
            private set
    }
    private lateinit var player: ExoPlayer
    private lateinit var session: MediaSession
    private val handler = Handler(Looper.getMainLooper())
    private var equalizer: Equalizer? = null
    private var sound = JSONObject()
    private var shuffled = false
    private var autoContinue = false
    private var continuationPending = false
    private var continuationGeneration = 0L
    private var nextContinuationCheck = 0L
    private var destroyed = false
    private var sleepUntil = 0L
    private var sleepAfterSong = false
    private var errorMessage = ""
    private var counted = false
    private var playedMs = 0L
    private var lastPosition = 0L
    private var ticks = 0
    private var restoring = false
    private val incarnation = UUID.randomUUID().toString()
    private var timelineRevision = 0L
    private val timelineKey: String get() = "$incarnation:$timelineRevision"
    private var cachedIds: JSONArray? = null
    private var savedQueue: String? = null
    private var queueDirty = true
    private val queuePrefs by lazy { getSharedPreferences("native-queue", MODE_PRIVATE) }
    private val prefs by lazy { getSharedPreferences("native-playback", MODE_PRIVATE) }
    private val tick = object : Runnable {
        override fun run() {
            if (sleepUntil > 0 && System.currentTimeMillis() >= sleepUntil) {
                player.pause(); sleepUntil = 0; persist()
            }
            val position = player.currentPosition
            val difference = position - lastPosition
            if (player.isPlaying && difference in 1..2000) playedMs += difference
            lastPosition = position
            val threshold = if (player.duration > 0) minOf(5000L, player.duration / 2) else 5000L
            if (!counted && player.isPlaying && playedMs >= threshold) {
                counted = true
                player.currentMediaItem?.mediaId?.let { id ->
                    EmbeddedEngine.io.execute { runCatching { EmbeddedEngine.start(this@PlaybackService).get().callAttr("played", id) } }
                }
            }
            extendQueue()
            if (++ticks % 10 == 0) persist()
            handler.postDelayed(this, 500)
        }
    }

    override fun onCreate() {
        super.onCreate()
        activeInstances++
        player = ExoPlayer.Builder(this).build().apply {
            setAudioAttributes(AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build(), true)
            setHandleAudioBecomingNoisy(true)
            setWakeMode(C.WAKE_MODE_LOCAL)
        }
        player.addListener(object : Player.Listener {
            override fun onTimelineChanged(timeline: Timeline, reason: Int) {
                timelineRevision++; cachedIds = null; savedQueue = null; queueDirty = true
                nextContinuationCheck = 0
            }
            override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
                nextContinuationCheck = 0
                if (!restoring) { counted = false; playedMs = 0; lastPosition = 0; errorMessage = "" }
                persist()
            }
            override fun onAudioSessionIdChanged(audioSessionId: Int) {
                equalizer?.release()
                equalizer = runCatching { Equalizer(0, audioSessionId) }.getOrNull()
                applySound()
            }
            override fun onPlayerError(error: PlaybackException) {
                errorMessage = "This audio could not be played. Try another song or import the file again."
                persist()
            }
            override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
                if (!playWhenReady && reason == Player.PLAY_WHEN_READY_CHANGE_REASON_END_OF_MEDIA_ITEM && sleepAfterSong) {
                    sleepAfterSong = false; player.pauseAtEndOfMediaItems = false
                }
                persist()
            }
            override fun onPositionDiscontinuity(oldPosition: Player.PositionInfo, newPosition: Player.PositionInfo, reason: Int) {
                lastPosition = player.currentPosition
            }
        })
        val launch = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        session = MediaSession.Builder(this, player).setBitmapLoader(MusoArtwork).setSessionActivity(launch).setCallback(object : MediaSession.Callback {
            override fun onConnect(session: MediaSession, controller: MediaSession.ControllerInfo): MediaSession.ConnectionResult {
                if (controller.packageName != packageName && !controller.isTrusted) return MediaSession.ConnectionResult.reject()
                val commands = MediaSession.ConnectionResult.DEFAULT_SESSION_COMMANDS.buildUpon()
                if (controller.packageName == packageName) commands.add(SessionCommand(COMMAND, Bundle.EMPTY))
                return MediaSession.ConnectionResult.AcceptedResultBuilder(session).setAvailableSessionCommands(commands.build()).build()
            }
            override fun onCustomCommand(session: MediaSession, controller: MediaSession.ControllerInfo, command: SessionCommand, args: Bundle): ListenableFuture<SessionResult> {
                if (controller.packageName != packageName || command.customAction != COMMAND) return Futures.immediateFuture(SessionResult(SessionError.ERROR_PERMISSION_DENIED))
                return try {
                    val token = args.getString("payload")
                    val request = if (token != null) SessionPayloads.take(token) else JSONObject(args.getString("json") ?: "{}")
                    handle(request)
                    val state = snapshot(request.optString("knownTimeline") != timelineKey)
                    Futures.immediateFuture(SessionResult(SessionResult.RESULT_SUCCESS, Bundle().apply {
                        if (token != null) putString("payload", SessionPayloads.put(state)) else putString("json", state.toString())
                    }))
                } catch (_: Exception) { Futures.immediateFuture(SessionResult(SessionError.ERROR_BAD_VALUE)) }
            }
        }).build()
        restore()
        handler.post(tick)
    }

    // Keep the stored title intact. A prefix belongs on a separate artist line
    // only when it exactly matches the artist and has a spaced separator.
    private fun playerTitle(title: String, artist: String): String {
        if (!title.startsWith(artist, ignoreCase = true)) return title
        val tail = title.substring(artist.length)
        return if (tail.startsWith(" - ") || tail.startsWith(" – ") || tail.startsWith(" — "))
            tail.drop(3).trim().ifBlank { title } else title
    }

    private fun parseItems(values: JSONArray): List<MediaItem> {
        require(values.length() <= 10000)
        val folder = File(filesDir, "library/media").canonicalFile
        return (0 until values.length()).mapNotNull { index ->
            val item = values.getJSONObject(index)
            val path = File(item.getString("path")).canonicalFile
            if (path.parentFile != folder || !path.isFile) return@mapNotNull null
            val id = item.getString("id")
            val artist = item.optString("artist").trim().ifBlank { "Unknown artist" }
            val title = item.optString("title").trim().ifBlank { "Untitled" }
            MediaItem.Builder().setMediaId(id).setUri(Uri.fromFile(path))
                .setMediaMetadata(MediaMetadata.Builder()
                    .setTitle(playerTitle(title, artist))
                    .setArtist(artist).setAlbumTitle(item.optString("album"))
                    .setArtworkUri(MusoArtwork.uri(id))
                    .setIsPlayable(true).build()).build()
        }
    }

    private fun handle(request: JSONObject) {
        when (request.getString("op")) {
            "state" -> return
            "load" -> {
                val items = parseItems(request.getJSONArray("items"))
                val index = requestedIndex(request, items)
                require(index >= 0) { "Song unavailable" }
                counted = false; playedMs = 0; lastPosition = 0; errorMessage = ""
                player.setMediaItems(items, index, 0)
                shuffled = request.optBoolean("shuffle")
                setRepeat(request.optInt("repeat"))
                player.prepare(); player.play()
            }
            "queue" -> {
                // A delayed UI update must never undo a native background transition.
                val requested = request.optString("current")
                if ((player.currentMediaItem?.mediaId ?: "") != requested) return
                if (requested.isNotEmpty() && request.has("expectedIndex") && request.optInt("expectedIndex", -1) != player.currentMediaItemIndex) return
                val items = parseItems(request.getJSONArray("items"))
                if (requested.isEmpty() && items.isNotEmpty()) {
                    player.setMediaItems(items, 0, 0); player.prepare()
                }
                val index = requestedIndex(request, items)
                if (index >= 0) {
                    val ids = items.map { it.mediaId }
                    val existing = (0 until player.mediaItemCount).map { player.getMediaItemAt(it).mediaId }
                    if (ids != existing) {
                        // Replace only entries around the current item, so edits never restart audio.
                        val oldIndex = player.currentMediaItemIndex
                        player.removeMediaItems(oldIndex + 1, player.mediaItemCount)
                        player.removeMediaItems(0, oldIndex)
                        player.addMediaItems(0, items.take(index))
                        player.addMediaItems(items.drop(index + 1))
                    }
                }
                shuffled = request.optBoolean("shuffle")
                setRepeat(request.optInt("repeat"))
            }
            "prune" -> {
                val available = parseItems(request.getJSONArray("items")).associateBy { it.mediaId }
                val checked = request.optJSONArray("ids")?.let { values -> (0 until values.length()).map { values.getString(it) }.toSet() }
                    ?: (0 until player.mediaItemCount).map { player.getMediaItemAt(it).mediaId }.toSet()
                // Remove from the end so indexes remain stable. Media3 keeps the
                // current position, or advances naturally if that song was deleted.
                for (index in player.mediaItemCount - 1 downTo 0) {
                    val item = player.getMediaItemAt(index)
                    if (item.mediaId !in checked) continue
                    val fresh = available[item.mediaId]
                    if (fresh == null) {
                        player.removeMediaItem(index)
                    } else if (fresh.localConfiguration?.uri != item.localConfiguration?.uri ||
                        fresh.mediaMetadata != item.mediaMetadata) {
                        // Update edits on the system card as well as replaced files.
                        player.replaceMediaItem(index, fresh)
                    }
                }
            }
            "play" -> {
                if (player.playbackState == Player.STATE_IDLE) player.prepare()
                if (player.playbackState == Player.STATE_ENDED) player.seekToDefaultPosition()
                errorMessage = ""; player.play()
            }
            "pause" -> player.pause()
            "autoContinue" -> {
                autoContinue = request.getBoolean("enabled")
                continuationGeneration++
                nextContinuationCheck = 0
            }
            "repeat" -> setRepeat(request.optInt("mode"))
            "seek" -> player.seekTo((request.optDouble("seconds", 0.0).coerceAtLeast(0.0) * 1000).toLong())
            "next" -> if (player.hasNextMediaItem()) {
                player.seekToNextMediaItem()
                if (player.playbackState == Player.STATE_IDLE) player.prepare()
            }
            "previous" -> {
                player.seekToPrevious()
                if (player.mediaItemCount > 0 && player.playbackState == Player.STATE_IDLE) player.prepare()
            }
            "clear" -> { player.stop(); player.clearMediaItems(); continuationGeneration++ }
            "sound" -> { sound = request.getJSONObject("settings"); applySound() }
            "sleep" -> {
                sleepUntil = request.optLong("until").coerceIn(0L, System.currentTimeMillis() + 120 * 60000L)
                sleepAfterSong = request.optBoolean("afterSong")
                player.pauseAtEndOfMediaItems = sleepAfterSong
            }
            else -> error("Unsupported playback operation")
        }
        persist()
    }

    private fun canExtendQueue(): Boolean =
        autoContinue && !destroyed && !restoring && player.playWhenReady &&
            player.playbackState != Player.STATE_IDLE && player.playerError == null &&
            player.playbackSuppressionReason == Player.PLAYBACK_SUPPRESSION_REASON_NONE &&
            player.repeatMode == Player.REPEAT_MODE_OFF && !sleepAfterSong &&
            (sleepUntil == 0L || sleepUntil > System.currentTimeMillis()) &&
            player.currentMediaItem != null && player.mediaItemCount - player.currentMediaItemIndex <= 3

    private fun extendQueue() {
        if (!canExtendQueue() || continuationPending || SystemClock.elapsedRealtime() < nextContinuationCheck) return
        continuationPending = true
        val generation = continuationGeneration
        val timeline = timelineKey
        val current = player.currentMediaItem!!.mediaId
        val index = player.currentMediaItemIndex
        val upcoming = JSONArray((index until player.mediaItemCount).map { player.getMediaItemAt(it).mediaId }).toString()
        val recent = JSONArray((maxOf(0, index - 50) until index).map { player.getMediaItemAt(it).mediaId }).toString()
        EmbeddedEngine.io.execute {
            val additions = runCatching {
                val backend = EmbeddedEngine.start(this@PlaybackService).get()
                parseItems(JSONArray(backend.callAttr("continuation_items", upcoming, recent, current).toString()))
            }.getOrDefault(emptyList())
            handler.post {
                continuationPending = false
                if (destroyed || generation != continuationGeneration || timeline != timelineKey ||
                    player.currentMediaItemIndex != index || player.currentMediaItem?.mediaId != current || !canExtendQueue()) return@post
                nextContinuationCheck = SystemClock.elapsedRealtime() + 30000
                if (additions.isEmpty()) return@post
                val wasEnded = player.playbackState == Player.STATE_ENDED
                val firstAdded = player.mediaItemCount
                player.addMediaItems(additions)
                if (wasEnded) {
                    player.seekToDefaultPosition(firstAdded)
                    player.prepare()
                }
                // Keep a useful back history while bounding a long background session.
                val removeCount = player.currentMediaItemIndex - 50
                if (removeCount > 0) player.removeMediaItems(0, removeCount)
                nextContinuationCheck = 0
                persist()
            }
        }
    }

    private fun requestedIndex(request: JSONObject, items: List<MediaItem>): Int {
        val current = request.optString("current")
        val original = request.optJSONArray("ids")
        val index = request.optInt("index", -1)
        if (original != null && index in 0 until original.length() && original.optString(index) == current) {
            val occurrence = (0..index).count { original.optString(it) == current }
            return items.withIndex().filter { it.value.mediaId == current }.getOrNull(occurrence - 1)?.index ?: -1
        }
        return index.takeIf { it in items.indices && items[it].mediaId == current }
            ?: items.indexOfLast { it.mediaId == current }
    }
    private fun setRepeat(mode: Int) {
        player.repeatMode = when (mode) { 1 -> Player.REPEAT_MODE_ALL; 2 -> Player.REPEAT_MODE_ONE; else -> Player.REPEAT_MODE_OFF }
    }
    private fun applySound() {
        val enabled = sound.optBoolean("enabled")
        val boost = listOf("bass", "mid", "treble").sumOf { sound.optDouble(it, 0.0).coerceIn(0.0, 6.0) }
        val headroom = if (enabled) Math.pow(10.0, -boost / 20.0) else 1.0
        player.volume = (sound.optDouble("volume", 100.0).coerceIn(0.0, 100.0) / 100.0 * headroom).toFloat()
        player.playbackParameters = PlaybackParameters(sound.optDouble("speed", 1.0).coerceIn(.75, 1.5).toFloat(), 1f)
        runCatching {
            equalizer?.let { eq ->
                eq.enabled = enabled
                val range = eq.bandLevelRange
                for (band in 0 until eq.numberOfBands.toInt()) {
                    val hz = eq.getCenterFreq(band.toShort()) / 1000
                    val key = if (hz < 300) "bass" else if (hz > 3000) "treble" else "mid"
                    val level = (sound.optDouble(key, 0.0).coerceIn(-6.0, 6.0) * 100).toInt().coerceIn(range[0].toInt(), range[1].toInt())
                    eq.setBandLevel(band.toShort(), level.toShort())
                }
            }
        }
    }
    private fun snapshot(includeQueue: Boolean = true): JSONObject {
        val state = JSONObject().put("timeline", timelineKey).put("index", player.currentMediaItemIndex.coerceAtLeast(0))
        if (includeQueue) {
            if (cachedIds == null) cachedIds = JSONArray((0 until player.mediaItemCount).map { player.getMediaItemAt(it).mediaId })
            state.put("ids", cachedIds)
        }
        return state
            .put("autoContinue", autoContinue).put("shuffle", shuffled).put("current", player.currentMediaItem?.mediaId ?: "")
            .put("position", player.currentPosition.coerceAtLeast(0) / 1000.0)
            .put("duration", if (player.duration > 0) player.duration / 1000.0 else 0)
            .put("canNext", player.hasNextMediaItem()).put("buffering", player.playbackState == Player.STATE_BUFFERING)
            .put("playing", player.playWhenReady && player.playbackSuppressionReason == Player.PLAYBACK_SUPPRESSION_REASON_NONE && player.playbackState != Player.STATE_ENDED && player.playbackState != Player.STATE_IDLE)
            .put("repeat", when (player.repeatMode) { Player.REPEAT_MODE_ALL -> 1; Player.REPEAT_MODE_ONE -> 2; else -> 0 }).put("sleepUntil", sleepUntil).put("sleepAfterSong", sleepAfterSong)
            .put("sound", sound).put("eqAvailable", equalizer != null).put("error", errorMessage)
    }
    private fun persist() {
        if (restoring || !::player.isInitialized) return
        val saved = snapshot(false).put("counted", counted)
        val editor = prefs.edit().putString("state", saved.toString())
        if (queueDirty) {
            if (savedQueue == null) {
                val items = JSONArray()
                for (i in 0 until player.mediaItemCount) {
                    val item = player.getMediaItemAt(i)
                    items.put(JSONObject().put("id", item.mediaId).put("title", item.mediaMetadata.title)
                        .put("artist", item.mediaMetadata.artist).put("album", item.mediaMetadata.albumTitle)
                        .put("path", item.localConfiguration?.uri?.path))
                }
                savedQueue = items.toString()
            }
            queuePrefs.edit().putString("queue", savedQueue).apply()
            editor.remove("queue")
            queueDirty = false
        }
        editor.apply()
    }

    private fun restore() {
        restoring = true
        try {
            val saved = JSONObject(prefs.getString("state", "{}") ?: "{}")
            sound = saved.optJSONObject("sound") ?: JSONObject()
            autoContinue = saved.optBoolean("autoContinue")
            val savedItems = when {
                queuePrefs.contains("queue") -> JSONArray(queuePrefs.getString("queue", "[]"))
                prefs.contains("queue") -> JSONArray(prefs.getString("queue", "[]"))
                else -> saved.optJSONArray("items") ?: JSONArray()
            }
            val items = parseItems(savedItems)
            val current = saved.optString("current")
            val savedIndex = saved.optInt("index", -1)
            // Missing files can shift indexes. Count this song's occurrence in
            // the original timeline so a repeated entry still restores correctly.
            val occurrence = if (savedIndex in 0 until savedItems.length() && savedItems.getJSONObject(savedIndex).optString("id") == current)
                (0..savedIndex).count { savedItems.getJSONObject(it).optString("id") == current } else 1
            var index = items.withIndex().filter { it.value.mediaId == current }.getOrNull(occurrence - 1)?.index
                ?: items.indexOfFirst { it.mediaId == current }
            val currentSurvived = index >= 0
            if (index < 0 && items.isNotEmpty()) {
                val availableIds = items.map { it.mediaId }.toSet()
                val nextId = ((savedIndex + 1).coerceAtLeast(0) until savedItems.length()).map { savedItems.getJSONObject(it).optString("id") }
                    .firstOrNull { it in availableIds }
                index = items.indexOfFirst { it.mediaId == nextId }.coerceAtLeast(0)
            }
            if (index >= 0) {
                val position = if (currentSurvived) (saved.optDouble("position", 0.0) * 1000).toLong().coerceAtLeast(0) else 0L
                player.setMediaItems(items, index, position)
                player.prepare() // Never autoplay after process death or a force stop.
            }
            shuffled = saved.optBoolean("shuffle")
            counted = currentSurvived && saved.optBoolean("counted")
            setRepeat(saved.optInt("repeat"))
            sleepUntil = saved.optLong("sleepUntil").takeIf { it > System.currentTimeMillis() } ?: 0
            sleepAfterSong = saved.optBoolean("sleepAfterSong")
            player.pauseAtEndOfMediaItems = sleepAfterSong
            applySound()
        } catch (_: Exception) { /* The library remains intact if playback state is obsolete. */ }
        finally { restoring = false }
    }
    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession = session
    override fun onDestroy() {
        destroyed = true
        try {
            persist()
            handler.removeCallbacksAndMessages(null)
            equalizer?.release()
            session.release()
            player.release()
            super.onDestroy()
        } finally { activeInstances-- }
    }
}
