package app.muso.player

import android.graphics.Bitmap
import android.net.Uri
import androidx.media3.common.MediaMetadata
import androidx.media3.common.util.BitmapLoader
import androidx.media3.common.util.UnstableApi
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import com.google.common.util.concurrent.ListenableFutureTask
import java.io.ByteArrayOutputStream
import java.util.concurrent.Callable
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

/** Only the media session and the two playing surfaces ask for pixels.
 * Queue entries carry a short deterministic key, never a bitmap or audio path. */
@UnstableApi
internal object MusoArtwork : BitmapLoader {
    private const val SCHEME = "muso-art"
    private val worker = ThreadPoolExecutor(0, 1, 10L, TimeUnit.SECONDS, LinkedBlockingQueue())
    private class Scene(val seed: Int) {
        val pixels = ListenableFutureTask.create(Callable { Landscape.draw(seed) })
        // Only WebView needs a compressed copy. Encoding runs on its request thread.
        val jpeg: ByteArray by lazy {
            val bytes = ByteArrayOutputStream(32768)
            check(pixels.get().compress(Bitmap.CompressFormat.JPEG, 90, bytes))
            bytes.toByteArray()
        }
    }

    private val recent = object : LinkedHashMap<Int, Scene>(2, 1f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<Int, Scene>): Boolean {
            if (size <= 2) return false
            // Discard obsolete work while scrubbing rapidly through a playlist.
            if (worker.remove(eldest.value.pixels)) eldest.value.pixels.cancel(false)
            return true
        }
    }

    @Synchronized
    private fun scene(seed: Int): Scene = recent.getOrPut(seed) {
        Scene(seed).also { worker.execute(it.pixels) }
    }

    // String.hashCode uses the same UTF-16 units as the matching web function.
    fun uri(id: String): Uri = Uri.fromParts(SCHEME, Integer.toHexString(id.hashCode()), null)

    fun webImage(hex: String): ByteArray = scene(hex.toLong(16).toInt()).jpeg

    override fun loadBitmapFromMetadata(metadata: MediaMetadata): ListenableFuture<Bitmap>? {
        val uri = metadata.artworkUri ?: return null
        if (uri.scheme != SCHEME) return null
        // Prefer the generated artwork even when a file contains a large APIC tag.
        return loadBitmap(uri)
    }

    override fun loadBitmap(uri: Uri): ListenableFuture<Bitmap> {
        val seed = uri.schemeSpecificPart?.toLongOrNull(16)
        if (uri.scheme != SCHEME || seed == null || seed !in 0L..0xffffffffL) {
            return Futures.immediateFailedFuture(IllegalArgumentException("Invalid artwork key"))
        }
        return scene(seed.toInt()).pixels
    }
    override fun supportsMimeType(mimeType: String) = false
    override fun decodeBitmap(data: ByteArray): ListenableFuture<Bitmap> =
        Futures.immediateFailedFuture(UnsupportedOperationException("Muso draws its own player artwork"))
}
