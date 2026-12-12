package app.muso.player

import android.content.ComponentName
import android.content.Intent
import android.os.Bundle
import android.net.Uri
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import java.util.concurrent.CountDownLatch
import android.os.ParcelFileDescriptor
import androidx.test.espresso.web.sugar.Web.onWebView
import androidx.test.espresso.web.webdriver.DriverAtoms.findElement
import androidx.test.espresso.web.webdriver.DriverAtoms.getText
import androidx.test.espresso.web.webdriver.DriverAtoms.webClick
import androidx.test.espresso.web.webdriver.Locator
import androidx.test.espresso.web.assertion.WebViewAssertions.webMatches
import org.hamcrest.Matchers.containsString
import androidx.media3.session.MediaController
import androidx.media3.session.SessionCommand
import androidx.media3.session.SessionToken
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.TimeUnit
import kotlin.math.sin

@androidx.media3.common.util.UnstableApi
@RunWith(AndroidJUnit4::class)
class AndroidPlayerTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext
    private fun <T> main(block: () -> T): T {
        var result: T? = null
        instrumentation.runOnMainSync { result = block() }
        @Suppress("UNCHECKED_CAST") return result as T
    }
    private fun waitFor(message: () -> String = { "Condition did not become true" }, predicate: () -> Boolean) {
        val deadline = System.currentTimeMillis() + 15000
        while (System.currentTimeMillis() < deadline) {
            if (predicate()) return
            Thread.sleep(100)
        }
        assertTrue(message(), predicate())
    }
    private fun stopServiceForRecovery(controller: MediaController) {
        main { controller.stop() }
        waitFor { main { controller.playbackState == androidx.media3.common.Player.STATE_IDLE } }
        val playbackPrefs = context.getSharedPreferences("native-playback", android.content.Context.MODE_PRIVATE)
        val queuePrefs = context.getSharedPreferences("native-queue", android.content.Context.MODE_PRIVATE)
        val savedState = playbackPrefs.getString("state", "{}")
        val savedQueue = queuePrefs.getString("queue", null)
        // Media3 retains the notification for an idle non-empty timeline. Retain
        // the persisted recovery snapshot while removing the live session cleanly.
        main { controller.clearMediaItems() }
        waitFor { context.getSystemService(android.app.NotificationManager::class.java).activeNotifications.isEmpty() }
        instrumentation.waitForIdleSync()
        main { controller.release() }
        context.stopService(android.content.Intent(context, PlaybackService::class.java))
        waitFor {
            @Suppress("DEPRECATION")
            val running = context.getSystemService(android.app.ActivityManager::class.java).getRunningServices(Int.MAX_VALUE)
            running.none { it.service.className == PlaybackService::class.java.name } && main { PlaybackService.activeInstances == 0 }
        }
        assertTrue(playbackPrefs.edit().putString("state", savedState).commit())
        assertTrue(queuePrefs.edit().putString("queue", savedQueue).commit())
    }
    private fun findWeb(view: View): WebView? {
        if (view is WebView) return view
        if (view is ViewGroup) for (index in 0 until view.childCount) findWeb(view.getChildAt(index))?.let { return it }
        return null
    }

    private fun webResult(scenario: ActivityScenario<MainActivity>, script: String): String {
        val done = CountDownLatch(1)
        var result = ""
        scenario.onActivity { activity ->
            findWeb(activity.window.decorView)!!.evaluateJavascript(script) { result = it; done.countDown() }
        }
        assertTrue("WebView did not evaluate the layout", done.await(12, TimeUnit.SECONDS))
        return result
    }

    private fun checkKeyboardSearch(scenario: ActivityScenario<MainActivity>) {
        val field = "document.querySelector('#search-dock input')"
        waitFor { webResult(scenario, "document.body.classList.contains('has-playback')") == "true" }
        // Tap through Android's input system so WebView establishes an IME connection.
        val tap = JSONArray(webResult(scenario, """
            (() => {
              const r = $field.getBoundingClientRect();
              return [(r.left + r.width / 2) * devicePixelRatio, (r.top + r.height / 2) * devicePixelRatio];
            })()
        """.trimIndent()))
        val origin = IntArray(2)
        scenario.onActivity { findWeb(it.window.decorView)!!.getLocationOnScreen(origin) }
        val x = origin[0] + tap.getDouble(0).toInt()
        val y = origin[1] + tap.getDouble(1).toInt()
        ParcelFileDescriptor.AutoCloseInputStream(instrumentation.uiAutomation.executeShellCommand("input tap $x $y")).use { it.readBytes() }
        fun keyboardDetails() = webResult(scenario, "[MusoAndroid.keyboardVisible, innerWidth, innerHeight, visualViewport.height, document.activeElement.outerHTML.slice(0,180), document.body.className]")
        waitFor({ "Android keyboard and focused-search layout: " + keyboardDetails() }) {
            var keyboardShown = false
            scenario.onActivity { activity ->
                keyboardShown = androidx.core.view.ViewCompat.getRootWindowInsets(activity.window.decorView)
                    ?.isVisible(androidx.core.view.WindowInsetsCompat.Type.ime()) == true
            }
            keyboardShown && webResult(scenario, "document.body.classList.contains('keyboard-search')") == "true"
        }
        instrumentation.sendStringSync("Android")
        waitFor { webResult(scenario, "$field.value.toLowerCase() === 'android'") == "true" }
        val bothTappable = """
            (() => {
              const rows = [...document.querySelectorAll('.track')].slice(0, 2);
              const dock = document.querySelector('#search-dock').getBoundingClientRect();
              return rows.length === 2 && rows.every(row => {
                const box = row.getBoundingClientRect();
                const target = row.querySelector('.song');
                const tap = target.getBoundingClientRect();
                return box.top >= dock.bottom && box.bottom <= visualViewport.height &&
                  target.contains(document.elementFromPoint(tap.x + tap.width / 2, tap.y + tap.height / 2));
              });
            })()
        """.trimIndent()
        assertEquals("Two whole song rows must be tappable above the Android keyboard", "true", webResult(scenario, bothTappable))
        assertEquals("Search keeps 16 CSS pixels above the field", "true", webResult(scenario,
            "document.querySelector('#search-dock input').getBoundingClientRect().top >= 15"))
        screenshot("keyboard-search", scenario)
        instrumentation.sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK)
        waitFor { webResult(scenario, "!MusoAndroid.keyboardVisible && !document.body.classList.contains('keyboard-search') && document.querySelector('footer').offsetHeight > 0") == "true" }
        assertEquals("true", webResult(scenario, "$field.value.toLowerCase() === 'android'"))
        webResult(scenario, "$field.blur(); $field.value = ''; $field.dispatchEvent(new Event('input', { bubbles: true }))")
    }

    private fun screenshot(name: String, scenario: ActivityScenario<MainActivity>) {
        // DOM assertions can complete before Chromium has committed its next visual frame.
        val frame = CountDownLatch(1)
        scenario.onActivity { activity ->
            val web = findWeb(activity.window.decorView)!!
            web.postVisualStateCallback(0, object : WebView.VisualStateCallback() {
                override fun onComplete(requestId: Long) { web.postDelayed({ frame.countDown() }, 250) }
            })
        }
        assertTrue("WebView did not commit its visual frame", frame.await(10, TimeUnit.SECONDS))
        ParcelFileDescriptor.AutoCloseInputStream(instrumentation.uiAutomation.executeShellCommand("screencap -p /sdcard/Download/muso-$name.png")).use { it.readBytes() }
    }
    // Capture the OS-rendered card only on the disposable CI emulator.
    private fun captureSystemPlayer(controller: MediaController, title: String) {
        if (InstrumentationRegistry.getArguments().getString("captureShade") != "true") return
        fun shell(line: String) {
            ParcelFileDescriptor.AutoCloseInputStream(instrumentation.uiAutomation.executeShellCommand(line)).use { it.readBytes() }
        }
        try {
            // The session can publish metadata while playback is still buffering.
            waitFor { main { controller.isPlaying && controller.currentPosition >= 2000 } }
            shell("cmd statusbar expand-notifications")
            // SystemUI inflates the media card asynchronously on the first song.
            val deadline = android.os.SystemClock.elapsedRealtime() + 6000
            while (android.os.SystemClock.elapsedRealtime() < deadline) {
                Thread.sleep(300)
                val root = instrumentation.uiAutomation.rootInActiveWindow ?: continue
                if (root.packageName == "com.android.systemui" &&
                    root.findAccessibilityNodeInfosByText(title).isNotEmpty()) break
            }
            Thread.sleep(600)
            shell("screencap -p /sdcard/Download/muso-media-card.png")
        } finally {
            shell("cmd statusbar collapse")
            Thread.sleep(650)
        }
    }

    private fun wav(name: String, seconds: Int, frequency: Double): File {
        val samples = 22050 * seconds
        val data = ByteBuffer.allocate(44 + samples * 2).order(ByteOrder.LITTLE_ENDIAN)
        data.put("RIFF".toByteArray()).putInt(36 + samples * 2).put("WAVEfmt ".toByteArray())
        data.putInt(16).putShort(1).putShort(1).putInt(22050).putInt(44100).putShort(2).putShort(16)
        data.put("data".toByteArray()).putInt(samples * 2)
        for (i in 0 until samples) data.putShort((sin(i * frequency * 2 * Math.PI / 22050) * 1000).toInt().toShort())
        return File(context.filesDir, "library/imports/$name.wav").apply { parentFile!!.mkdirs(); writeBytes(data.array()) }
    }
    @Test fun staticLaunchMarkIsCentredInBothOrientations() {
        val density = context.resources.displayMetrics.density
        val bg = context.getColor(R.color.icon_background)
        val graphic = context.getDrawable(R.drawable.launch_screen)!!
        for ((w, h) in listOf(360 to 740, 740 to 360)) {
            val width = (w * density).toInt()
            val height = (h * density).toInt()
            val frame = android.graphics.Bitmap.createBitmap(width, height, android.graphics.Bitmap.Config.ARGB_8888)
            try {
                graphic.setBounds(0, 0, width, height)
                graphic.draw(android.graphics.Canvas(frame))
                val cx = width / 2
                val cy = height / 2
                // Scan the outer record and sample its transparent note.
                val pixels = IntArray(width * height)
                frame.getPixels(pixels, 0, width, 0, 0, width, height)
                var left = width
                var top = height
                var right = -1
                var bottom = -1
                for (index in pixels.indices) {
                    if (pixels[index] == bg) continue
                    val x = index % width
                    val y = index / width
                    left = minOf(left, x)
                    right = maxOf(right, x)
                    top = minOf(top, y)
                    bottom = maxOf(bottom, y)
                }
                assertEquals(cx.toDouble(), (left + right) / 2.0, 2.0)
                assertEquals(cy.toDouble(), (top + bottom) / 2.0, 2.0 * density)
                assertTrue(kotlin.math.abs(right - left - 124 * density) <= 4)
                assertTrue(kotlin.math.abs(bottom - top - 124 * density) <= 4)
                assertNotEquals(bg, frame.getPixel(cx, cy - (36 * density).toInt()))
                assertEquals(bg, frame.getPixel(cx, cy))
                assertEquals(bg, frame.getPixel(cx - (14 * density).toInt(), cy + (16 * density).toInt()))
                assertNotEquals(bg, frame.getPixel(cx, cy + (46 * density).toInt()))
                assertEquals(bg, frame.getPixel(0, 0))
                assertEquals(bg, frame.getPixel(width - 1, height - 1))
            } finally { frame.recycle() }
        }
    }

    @Test fun launcherNameAndArtMatchBothEditions() {
        assertEquals("Muso", context.applicationInfo.loadLabel(context.packageManager).toString())
        val launch = context.packageManager.getLaunchIntentForPackage(context.packageName)!!
        val launcherInfo = context.packageManager.getActivityInfo(launch.component!!, 0)
        assertEquals("Muso", launcherInfo.loadLabel(context.packageManager).toString())
        val icon = context.getDrawable(R.mipmap.ic_launcher) as android.graphics.drawable.AdaptiveIconDrawable
        val frame = android.graphics.Bitmap.createBitmap(432, 432, android.graphics.Bitmap.Config.ARGB_8888)
        try {
            val foreground = icon.foreground
            foreground.setBounds(0, 0, 432, 432)
            foreground.draw(android.graphics.Canvas(frame))
            val ink = context.getColor(R.color.vinyl_ink)
            assertEquals(ink, frame.getPixel(216, 144))
            assertEquals(ink, frame.getPixel(216, 308))
            assertEquals(0, frame.getPixel(216, 216)) // note
            assertEquals(0, frame.getPixel(188, 248)) // note head
            assertEquals(0, frame.getPixel(128, 200)) // left groove
            assertEquals(0, frame.getPixel(304, 232)) // right groove
            for (y in 0 until 432) for (x in 0 until 432) {
                if ((x-216)*(x-216) + (y-216)*(y-216) > 133*133) assertEquals(0, frame.getPixel(x, y))
            }
        } finally { frame.recycle() }
    }

    @Test fun generatedArtIsBoundedAndStable() {
        val first = MusoArtwork.uri("city-lights")
        val firstBitmap = MusoArtwork.loadBitmap(first).get(5, TimeUnit.SECONDS)
        assertEquals(400, firstBitmap.width)
        assertEquals(400, firstBitmap.height)
        assertTrue(firstBitmap.byteCount <= 640000)
        assertSame(firstBitmap, MusoArtwork.loadBitmap(first).get(5, TimeUnit.SECONDS))
        val metadata = androidx.media3.common.MediaMetadata.Builder().setArtworkUri(first)
            .setArtworkData(byteArrayOf(1, 2, 3), androidx.media3.common.MediaMetadata.PICTURE_TYPE_FRONT_COVER)
            .build()
        assertSame(firstBitmap, MusoArtwork.loadBitmapFromMetadata(metadata)!!.get(5, TimeUnit.SECONDS))
        val jpeg = MusoArtwork.webImage(first.schemeSpecificPart!!)
        assertTrue(jpeg.size in 1..100000)
        assertSame(jpeg, MusoArtwork.webImage(first.schemeSpecificPart!!))
        for (i in 0..7) {
            val art = MusoArtwork.loadBitmap(MusoArtwork.uri(i.toString())).get(5, TimeUnit.SECONDS)
            assertFalse(art.sameAs(firstBitmap))
            assertFalse(art.getPixel(30, 20) == art.getPixel(300, 220))
        }
        val redrawn = MusoArtwork.loadBitmap(first).get(5, TimeUnit.SECONDS)
        assertNotSame(firstBitmap, redrawn)
        assertTrue(firstBitmap.sameAs(redrawn))
    }

    @Suppress("DEPRECATION")
    private fun platformArt(title: String): Boolean {
        val notifications = context.getSystemService(android.app.NotificationManager::class.java)
        for (entry in notifications.activeNotifications) {
            val token = entry.notification.extras.getParcelable<android.media.session.MediaSession.Token>(
                android.app.Notification.EXTRA_MEDIA_SESSION) ?: continue
            val data = android.media.session.MediaController(context, token).metadata ?: continue
            if (data.getString(android.media.MediaMetadata.METADATA_KEY_TITLE) != title) continue
            val art = data.getBitmap(android.media.MediaMetadata.METADATA_KEY_ALBUM_ART) ?: continue
            if (art.width in 64..400 && art.height == art.width) return true
        }
        return false
    }

    @Test fun fullAppAndNativeBackgroundQueue() {
        val backend = EmbeddedEngine.start(context).get(60, TimeUnit.SECONDS)
        assertTrue(ChallengeRuntime.supported())
        assertEquals("2026.11.23", com.chaquo.python.Python.getInstance()
            .getModule("yt_dlp.version").get("__version__").toString())
        assertEquals("42", ChallengeRuntime.evaluate("console.log(6 * 7)"))
        // Both editions start from an empty install in CI. Exercise the real WebView.
        val intro = ActivityScenario.launch(MainActivity::class.java)
        try {
            waitFor {
                try {
                    webResult(intro, "document.querySelectorAll('#taste-picker[open] .genre-tile').length") == "18"
                } catch (_: NullPointerException) { false }
            }
            assertEquals("true", webResult(intro, "libraryReady && daily.manual.status === 'idle' && !daily.enabled && !tracks.length"))
            assertEquals("true", webResult(intro, "document.querySelector('.taste-next').disabled"))
            onWebView().withElement(findElement(Locator.CSS_SELECTOR, ".genre-tile[aria-label='Indie']")).perform(webClick())
            waitFor { webResult(intro, "document.querySelector('.taste-next').disabled") == "false" }
            onWebView().withElement(findElement(Locator.CSS_SELECTOR, ".taste-next")).perform(webClick())
            waitFor { webResult(intro, "document.querySelectorAll('.artist-choice').length") == "4" }
            onWebView().withElement(findElement(Locator.CSS_SELECTOR, ".artist-choice[data-artist='Djo']")).perform(webClick())
            waitFor { webResult(intro, "document.querySelectorAll('.picked-name').length") == "1" }
            if (context.packageName.startsWith("app.muso.player.starter")) {
                assertEquals("0", webResult(intro, "daily.sound.length"))
                onWebView().withElement(findElement(Locator.CSS_SELECTOR, ".taste-exit")).perform(webClick())
            } else {
                onWebView().withElement(findElement(Locator.CSS_SELECTOR, ".taste-actions .quiet")).perform(webClick())
            }
            waitFor { webResult(intro, "!daily.starter && !document.querySelector('#taste-picker')") == "true" }
            assertEquals("true", webResult(intro, "daily.manual.status === 'idle' && !daily.enabled"))
            val expected = if (context.packageName.startsWith("app.muso.player.starter")) "0" else "1"
            assertEquals(expected, webResult(intro, "daily.settings.picks.length"))
        } finally { intro.close() }
        val first = wav("Android first", 2, 440.0)
        val second = wav("Android second", 30, 880.0)
        val id1 = JSONObject(backend.callAttr("import_file", first.absolutePath, first.name).toString()).getString("id")
        val id2 = JSONObject(backend.callAttr("import_file", second.absolutePath, second.name).toString()).getString("id")
        val ids = JSONArray().put(id1).put(id2)
        val items = JSONArray(backend.callAttr("items", ids.toString()).toString())
        assertEquals(2, items.length())
        val playlist = JSONObject(backend.callAttr("api", "/api/playlists", "POST", JSONObject().put("name", "Android test").put("tracks", ids).toString()).toString())
        assertEquals(201, playlist.getInt("status"))
        val html = backend.callAttr("asset", "/").asList()[1].toJava(ByteArray::class.java).toString(Charsets.UTF_8)
        assertTrue(html.contains("/static/android.js"))
        assertTrue(html.contains("Recap"))
        val scenario = ActivityScenario.launch(MainActivity::class.java)
        try {
            waitFor {
                try {
                    webResult(scenario, "document.getElementById('status')?.textContent?.includes('On this device')") == "true"
                } catch (_: NullPointerException) { false } // WebView attaches after the launch layout.
            }
            waitFor({ "Launch screen still covers the ready library" }) {
                var visible = false
                scenario.onActivity { visible = it.findViewById<View>(R.id.launch_cover) != null }
                !visible
            }
            screenshot("library", scenario)
            // Exercise Android's share target, the public-link error and the offline fallback.
            // The deliberately incomplete identifier must fail locally without a network call.
            scenario.onActivity { activity ->
                activity.startActivity(Intent(activity, MainActivity::class.java).apply {
                    action = Intent.ACTION_SEND
                    type = "text/plain"
                    putExtra(Intent.EXTRA_TEXT, "Listen on Spotify https://open.spotify.com/playlist/invalid")
                    addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
                })
            }
            waitFor { webResult(scenario, "!!document.querySelector('.copy-sheet .copy-error')") == "true" }
            webResult(scenario, "document.querySelector('.copy-tabs button:last-child').click()")
            waitFor { webResult(scenario, "!!document.querySelector('.copy-sheet textarea')") == "true" }
            webResult(scenario, """
                const sheetList = document.querySelector('.copy-sheet textarea');
                sheetList.value = 'Artist A - First\nArtist B - Second';
                sheetList.dispatchEvent(new Event('input'));
                document.querySelector('.copy-sheet button.primary').click()
            """.trimIndent())
            waitFor { webResult(scenario, "document.querySelectorAll('.copy-row').length") == "2" }
            assertEquals("true", webResult(scenario, "!!document.querySelector('.copy-footer .primary')"))
            screenshot("playlist-preview", scenario)
            onWebView().withElement(findElement(Locator.ID, "close")).perform(webClick())
            onWebView().withElement(findElement(Locator.CSS_SELECTOR, "#hero-actions button")).perform(webClick())
            waitFor { webResult(scenario, "document.querySelectorAll('.mix-choice').length") == "5" }
            screenshot("mixes", scenario)
            onWebView().withElement(findElement(Locator.ID, "close")).perform(webClick())
            onWebView().withElement(findElement(Locator.CSS_SELECTOR, "[data-view='discover']")).perform(webClick())
            // Render a deterministic YouTube reply with the non-literal hit first.
            waitFor { webResult(scenario, "!!document.querySelector('.discovery-results')") == "true" }
            assertEquals("true", webResult(scenario, """
                (() => {
                    const results = document.querySelector('.discovery-results');
                    const first = {youtube_type:'Video',title:'Echo (Official Video)',kind:'Video',
                        artist:'A',duration:190,url:'https://www.youtube.com/watch?v=12345678901',importable:false};
                    const second = {...first,title:'typed',kind:'Release audio',importable:true,
                        url:'https://www.youtube.com/watch?v=12345678902'};
                    displayResults(results,{items:[first,second],query:'typed',review:false,studio:false});
                    const cards = results.querySelectorAll('.youtube-row');
                    const ok = cards.length === 2 && cards[0].querySelector('strong').textContent === first.title
                        && !!cards[0].querySelector('.find-audio') && !cards[0].querySelector('[data-recording]')
                        && !!cards[1].querySelector('[data-recording]')
                        && results.querySelector('.result-heading a').href.endsWith('search_query=typed');
                    clearResults(results);
                    return ok;
                })()
            """.trimIndent()))
            onWebView().withElement(findElement(Locator.XPATH, "//button[text()='Discovery settings']")).perform(webClick())
            waitFor { webResult(scenario, "!!document.querySelector('.discovery-settings')") == "true" }
            webResult(scenario, """
                document.querySelector('[aria-label="Discovery direction"]').value = 'adventurous';
                document.querySelector('[aria-label="Genre or style guidance"]').value = 'indie soul, jazz';
                document.querySelector('[aria-label="Songs per manual batch"]').value = '3';
            """.trimIndent())
            screenshot("discovery-settings", scenario)
            webResult(scenario, "document.querySelector('.discovery-settings').requestSubmit()")
            waitFor { webResult(scenario, "!document.querySelector('#dialog').open") == "true" }
            scenario.recreate()
            waitFor { webResult(scenario, "typeof libraryReady !== 'undefined' && libraryReady") == "true" }
            onWebView().withElement(findElement(Locator.XPATH, "//button[text()='Discovery settings']")).perform(webClick())
            waitFor { webResult(scenario, "!!document.querySelector('.discovery-settings')") == "true" }
            assertEquals("adventurous", webResult(scenario, "document.querySelector('[aria-label=\"Discovery direction\"]').value").trim('"'))
            assertEquals("3", webResult(scenario, "document.querySelector('[aria-label=\"Songs per manual batch\"]').value").trim('"'))
            assertEquals("indie soul, jazz", webResult(scenario, "document.querySelector('[aria-label=\"Genre or style guidance\"]').value").trim('"'))
            assertEquals("false", webResult(scenario, "daily.enabled"))
            onWebView().withElement(findElement(Locator.ID, "close")).perform(webClick())
            onWebView().withElement(findElement(Locator.CSS_SELECTOR, "[data-view='library']")).perform(webClick())
            fun expectHeading(title: String) = waitFor {
                try {
                    onWebView().withElement(findElement(Locator.ID, "heading")).check(webMatches(getText(), containsString(title)))
                    true
                } catch (_: Throwable) { false }
            }
            onWebView().withElement(findElement(Locator.CSS_SELECTOR, "[data-view='playlists']")).perform(webClick())
            onWebView().withElement(findElement(Locator.CSS_SELECTOR, ".playlist-card[aria-label='Android test']")).perform(webClick())
            expectHeading("Android test")
            scenario.recreate()
            expectHeading("Android test")
            scenario.onActivity { assertEquals(android.media.AudioManager.STREAM_MUSIC, it.volumeControlStream) }
            scenario.onActivity { it.onBackPressedDispatcher.onBackPressed() }
            expectHeading("Your playlists.")
            scenario.onActivity { it.onBackPressedDispatcher.onBackPressed() }
            expectHeading("Your rotation.")
            onWebView().withElement(findElement(Locator.CSS_SELECTOR, ".track[data-track-id='$id1'] .actions button:last-child")).perform(webClick())
            onWebView().withElement(findElement(Locator.XPATH, "//button[text()='Instant mix from this song']")).perform(webClick())
            waitFor {
                try {
                    onWebView().withElement(findElement(Locator.ID, "dialog-title")).check(webMatches(getText(), containsString("Instant mix")))
                    true
                } catch (_: Throwable) { false }
            }
            onWebView().withElement(findElement(Locator.CSS_SELECTOR, ".mix-preview")).check(webMatches(getText(), containsString("Android first")))
            screenshot("instant-mix", scenario)
            onWebView().withElement(findElement(Locator.ID, "close")).perform(webClick())
            val future = main { MediaController.Builder(context, SessionToken(context, ComponentName(context, PlaybackService::class.java))).buildAsync() }
            val controller = future.get(30, TimeUnit.SECONDS)
            fun command(request: JSONObject): JSONObject {
                val token = SessionPayloads.put(request)
                val response = main { controller.sendCustomCommand(SessionCommand(PlaybackService.COMMAND, Bundle.EMPTY), Bundle().apply { putString("payload", token) }) }.get(15, TimeUnit.SECONDS)
                assertEquals(0, response.resultCode)
                assertTrue(response.extras.containsKey("payload"))
                return SessionPayloads.take(response.extras.getString("payload")!!)
            }
            fun state() = command(JSONObject().put("op", "state"))
            val labelled = JSONArray(items.toString())
            labelled.getJSONObject(1).put("artist", "Example Artist").put("title", "Example Artist - Khat")
            command(JSONObject().put("op", "load").put("items", labelled).put("current", id2))
            waitFor({ "Expected a cleaned title and artwork in Android's media session" }) { platformArt("Khat") }
            assertEquals(MusoArtwork.uri(id2), main { controller.mediaMetadata.artworkUri })
            assertNull(main { controller.getMediaItemAt(0).mediaMetadata.artworkData })
            captureSystemPlayer(controller, "Khat")
            command(JSONObject().put("op", "pause"))
            checkKeyboardSearch(scenario)
            assertFalse(state().getBoolean("autoContinue"))
            command(JSONObject().put("op", "autoContinue").put("enabled", true))
            command(JSONObject().put("op", "load").put("items", JSONArray().put(items.getJSONObject(0))).put("current", id1).put("repeat", 0))
            scenario.moveToState(androidx.lifecycle.Lifecycle.State.CREATED)
            waitFor { state().optString("current") == id2 && state().getBoolean("playing") }
            assertTrue("The native service must extend a one-song queue", state().getJSONArray("ids").length() >= 2)
            command(JSONObject().put("op", "pause"))
            Thread.sleep(700)
            assertFalse("Continuous play must respect pause", state().getBoolean("playing"))
            command(JSONObject().put("op", "sleep").put("afterSong", true))
            command(JSONObject().put("op", "seek").put("seconds", 29))
            command(JSONObject().put("op", "play"))
            waitFor { !state().getBoolean("playing") }
            assertFalse(state().getBoolean("sleepAfterSong"))
            Thread.sleep(700)
            assertFalse("Continuous play must respect the sleep timer", state().getBoolean("playing"))
            scenario.moveToState(androidx.lifecycle.Lifecycle.State.RESUMED)
            waitFor { webResult(scenario, "MusoAndroid.state.autoContinue === true") == "true" }
            onWebView().withElement(findElement(Locator.ID, "queue")).perform(webClick())
            onWebView().withElement(findElement(Locator.CSS_SELECTOR, ".continuous-play"))
                .check(webMatches(getText(), containsString("Turn off continuous play")))
            screenshot("continuous-play", scenario)
            onWebView().withElement(findElement(Locator.ID, "close")).perform(webClick())
            // A result computed before Clear must never resurrect the queue.
            val workersReady = CountDownLatch(3)
            val releaseWorkers = CountDownLatch(1)
            repeat(3) { EmbeddedEngine.io.execute { workersReady.countDown(); releaseWorkers.await(10, TimeUnit.SECONDS) } }
            assertTrue(workersReady.await(5, TimeUnit.SECONDS))
            try {
                command(JSONObject().put("op", "load").put("items", JSONArray().put(items.getJSONObject(1))).put("current", id2))
                Thread.sleep(700)
                command(JSONObject().put("op", "clear"))
            } finally { releaseWorkers.countDown() }
            Thread.sleep(1000)
            assertEquals(0, state().getJSONArray("ids").length())
            assertFalse(state().getBoolean("playing"))
            command(JSONObject().put("op", "autoContinue").put("enabled", false))
            // Start from the one remaining search result with continuous play off.
            // Clearing the field and backgrounding the activity must keep the next song.
            waitFor { webResult(scenario, "MusoAndroid.state.autoContinue === false") == "true" }
            assertEquals("true", webResult(scenario, """
                (() => {
                    navigate('library');
                    const field = document.querySelector('#search-dock input');
                    field.value = 'Android first';
                    field.dispatchEvent(new Event('input'));
                    if (document.querySelectorAll('.track').length !== 1) return false;
                    document.querySelector(".track[data-track-id='$id1'] .song").click();
                    field.value = '';
                    field.dispatchEvent(new Event('input'));
                    return true;
                })()
            """.trimIndent()))
            waitFor { main { controller.isPlaying } }
            assertFalse(state().getBoolean("autoContinue"))
            assertEquals(ids.toString(), state().getJSONArray("ids").toString())
            // Stop the Activity's visible lifecycle: the service must own the next track.
            scenario.moveToState(androidx.lifecycle.Lifecycle.State.CREATED)
            waitFor { state().optString("current") == id2 && state().optDouble("position") > 0.2 }
            waitFor({ "Artwork missing after an automatic background transition" }) { platformArt("Android second") }
            val before = state().getDouble("position")
            scenario.moveToState(androidx.lifecycle.Lifecycle.State.RESUMED)
            scenario.recreate()
            assertEquals(id2, state().getString("current"))
            assertTrue(state().getDouble("position") >= before)
            waitFor {
                try {
                    onWebView().withElement(findElement(Locator.ID, "now-title")).check(webMatches(getText(), containsString("Android second")))
                    true
                } catch (_: Throwable) { false }
            }
            screenshot("compact-player", scenario)
            onWebView().withElement(findElement(Locator.ID, "now")).perform(webClick())
            waitFor {
                try {
                    onWebView().withElement(findElement(Locator.ID, "np-title")).check(webMatches(getText(), containsString("Android second")))
                    true
                } catch (_: Throwable) { false }
            }
            val key = Integer.toHexString(id2.hashCode())
            waitFor {
                webResult(scenario, """
                    (() => {
                        const mini = document.querySelector('#now-cover img');
                        const full = document.querySelector('#np-cover img');
                        return !!mini && !!full && mini.naturalWidth === 400 && full.naturalWidth === 400 &&
                          mini.src === full.src && mini.src.endsWith('/art/$key');
                    })()
                """.trimIndent()) == "true"
            }
            screenshot("now-playing", scenario)
            command(JSONObject().put("op", "seek").put("seconds", 5))
            waitFor { state().getDouble("position") >= 5 }
            command(JSONObject().put("op", "queue").put("items", items).put("current", id2).put("repeat", 2))
            assertEquals(2, state().getInt("repeat"))
            command(JSONObject().put("op", "sleep").put("until", System.currentTimeMillis() + 1000))
            waitFor { !state().getBoolean("playing") }
            assertEquals(0L, state().getLong("sleepUntil"))
            // Transport moves through the native timeline without starting paused audio.
            command(JSONObject().put("op", "seek").put("seconds", 0))
            command(JSONObject().put("op", "previous"))
            assertEquals(id1, state().getString("current"))
            assertFalse(state().getBoolean("playing"))
            command(JSONObject().put("op", "next"))
            assertEquals(id2, state().getString("current"))
            assertFalse(state().getBoolean("playing"))
            command(JSONObject().put("op", "queue").put("items", items).put("current", id2).put("repeat", 1))
            assertTrue(state().getBoolean("canNext"))
            command(JSONObject().put("op", "next"))
            assertEquals(id1, state().getString("current"))
            assertFalse(state().getBoolean("playing"))
            command(JSONObject().put("op", "queue").put("items", items).put("current", id1).put("repeat", 2))
            command(JSONObject().put("op", "sleep").put("afterSong", true))
            command(JSONObject().put("op", "play"))
            waitFor { state().getBoolean("playing") }
            waitFor { !state().getBoolean("playing") }
            assertFalse(state().getBoolean("sleepAfterSong"))
            assertEquals(2, state().getJSONArray("ids").length())
            onWebView().withElement(findElement(Locator.ID, "close")).perform(webClick())
            onWebView().withElement(findElement(Locator.ID, "add")).perform(webClick())
            onWebView().withElement(findElement(Locator.XPATH, "//button[text()='Transfer & backup']")).perform(webClick())
            waitFor {
                try {
                    onWebView().withElement(findElement(Locator.CSS_SELECTOR, ".transfer-guide")).check(webMatches(getText(), containsString("Save the export tool")))
                    true
                } catch (_: Throwable) { false }
            }
            screenshot("transfer-guide", scenario)
            val source = File(context.filesDir, "library/transfers/fixture.zip")
            source.delete()
            assertEquals(2, JSONObject(backend.callAttr("export_backup", source.absolutePath).toString()).getInt("tracks"))
            TransferManager.beginPicker("import")
            TransferManager.select(context, Uri.fromFile(source))
            waitFor { TransferManager.status().optString("phase") == "ready" }
            assertEquals(2, TransferManager.status().getJSONObject("preview").getInt("tracks"))
            TransferManager.beginPicker("import")
            TransferManager.cancelled()
            assertEquals("ready", TransferManager.status().getString("phase"))
            assertEquals(2, TransferManager.status().getJSONObject("preview").getInt("tracks"))
            val invalid = File(context.filesDir, "invalid.zip").apply { writeText("not a backup") }
            TransferManager.beginPicker("import")
            TransferManager.select(context, Uri.fromFile(invalid))
            waitFor { TransferManager.status().optString("phase") == "ready" }
            assertTrue(TransferManager.status().getString("message").contains("previous backup"))
            assertTrue(TransferManager.status().getBoolean("canRetry"))
            invalid.delete()
            scenario.recreate()
            waitFor {
                try {
                    onWebView().withElement(findElement(Locator.ID, "status")).check(webMatches(getText(), containsString("On this device")))
                    true
                } catch (_: Throwable) { false }
            }
            onWebView().withElement(findElement(Locator.ID, "add")).perform(webClick())
            onWebView().withElement(findElement(Locator.XPATH, "//button[text()='Transfer & backup']")).perform(webClick())
            waitFor {
                try {
                    onWebView().withElement(findElement(Locator.CSS_SELECTOR, ".transfer-stats")).check(webMatches(getText(), containsString("Songs")))
                    true
                } catch (_: Throwable) { false }
            }
            screenshot("transfer-preview", scenario)
            onWebView().withElement(findElement(Locator.XPATH, "//button[text()='Import into Muso']")).perform(webClick())
            waitFor { TransferManager.status().optString("phase") == "done" }
            val restored = TransferManager.status().getJSONObject("result")
            assertEquals(0, restored.getInt("saved"))
            assertEquals(2, restored.getInt("duplicates"))
            assertEquals(0, restored.getJSONArray("errors").length())
            waitFor {
                try {
                    onWebView().withElement(findElement(Locator.CSS_SELECTOR, ".transfer-live")).check(webMatches(getText(), containsString("2 already saved")))
                    true
                } catch (_: Throwable) { false }
            }
            screenshot("transfer-result", scenario)
            val tool = File(context.filesDir, "export-tool.py")
            TransferManager.beginPicker("tool")
            TransferManager.save(context, Uri.fromFile(tool), "tool")
            waitFor { TransferManager.status().optString("phase") == "done" }
            assertTrue(tool.readText().contains("def find_termux_library"))
            val output = File(context.filesDir, "exported-library.zip")
            TransferManager.beginPicker("export")
            TransferManager.save(context, Uri.fromFile(output), "export")
            waitFor { TransferManager.status().optString("phase") == "done" }
            assertTrue(output.length() > 0)
            java.util.zip.ZipFile(output).use { assertNotNull(it.getEntry("muso-backup.json")) }
            source.delete(); tool.delete(); output.delete()
            // The picker result still works after its originating Activity has gone.
            val phone = wav("From phone", 2, 440.0)
            AudioImportManager.beginPicker()
            scenario.recreate()
            AudioImportManager.select(context, listOf(Uri.fromFile(phone)))
            waitFor { AudioImportManager.status().optString("phase") == "done" }
            assertEquals(1, AudioImportManager.status().getInt("duplicates"))
            assertEquals(0, AudioImportManager.status().getJSONArray("errors").length())
            assertTrue(phone.exists()) // The user's source is never moved or deleted.
            waitFor {
                try {
                    onWebView().withElement(findElement(Locator.ID, "status")).check(webMatches(getText(), containsString("On this device")))
                    true
                } catch (_: Throwable) { false }
            }
            onWebView().withElement(findElement(Locator.ID, "add")).perform(webClick())
            waitFor {
                try {
                    onWebView().withElement(findElement(Locator.ID, "audio-import-status")).check(webMatches(getText(), containsString("1 already saved")))
                    true
                } catch (_: Throwable) { false }
            }
            screenshot("audio-import-result", scenario)
            phone.delete()
            // Pruning a deleted song preserves the remaining native queue and pause state.
            command(JSONObject().put("op", "prune").put("items", JSONArray().put(items.getJSONObject(1))))
            assertEquals(id2, state().getString("current"))
            assertEquals(1, state().getJSONArray("ids").length())
            assertFalse(state().getBoolean("playing"))
            val broken = File(context.filesDir, "library/media/broken-test.wav").apply { writeText("invalid audio") }
            val brokenItem = JSONObject().put("id", "broken-test").put("path", broken.absolutePath).put("title", "Broken audio")
            command(JSONObject().put("op", "load").put("items", JSONArray().put(brokenItem).put(items.getJSONObject(1))).put("current", "broken-test"))
            waitFor { state().optString("error").isNotEmpty() }
            command(JSONObject().put("op", "next"))
            waitFor { state().getString("current") == id2 && state().getBoolean("playing") }
            assertEquals("", state().getString("error"))
            broken.delete()
            // This payload exceeds Binder's buffer when encoded directly as a String bundle.
            val large = JSONArray()
            for (index in 0 until 1000) large.put(JSONObject(items.getJSONObject(1).toString()).put("id", "large-$index")
                .put("title", "T".repeat(300)).put("artist", "A".repeat(300)).put("album", "B".repeat(300)))
            assertTrue(large.toString().length > 1_000_000)
            command(JSONObject().put("op", "load").put("items", large).put("current", "large-0"))
            command(JSONObject().put("op", "pause"))
            val fullQueue = state()
            assertEquals(1000, fullQueue.getJSONArray("ids").length())
            val compact = command(JSONObject().put("op", "state").put("knownTimeline", fullQueue.getString("timeline")))
            assertFalse(compact.has("ids"))
            assertTrue(compact.toString().length < 2000)
            // Missing entries before a repeated song must not select its last occurrence.
            val filtered = JSONArray().put(items.getJSONObject(1)).put(items.getJSONObject(0)).put(items.getJSONObject(1)).put(items.getJSONObject(1))
            val originalIds = JSONArray().put("missing").put(id2).put(id1).put(id2).put(id2)
            command(JSONObject().put("op", "load").put("items", filtered).put("ids", originalIds).put("current", id2).put("index", 3))
            assertEquals(2, state().getInt("index"))
            // Cancellation before the first file leaves the user's source untouched.
            val cancelledSource = wav("Cancelled import", 2, 700.0)
            synchronized(AudioImportManager) {
                AudioImportManager.beginPicker()
                AudioImportManager.select(context, listOf(Uri.fromFile(cancelledSource)))
                AudioImportManager.cancel()
            }
            waitFor { AudioImportManager.status().optString("phase") == "cancelled" }
            assertTrue(cancelledSource.exists())
            assertEquals(0, AudioImportManager.status().getInt("saved"))
            cancelledSource.delete()
            // A repeated song must restore its exact occurrence, not the first matching ID.
            val repeated = JSONArray().put(items.getJSONObject(1)).put(items.getJSONObject(0)).put(items.getJSONObject(1))
            command(JSONObject().put("op", "load").put("items", repeated).put("current", id2).put("index", 2))
            command(JSONObject().put("op", "queue").put("items", JSONArray().put(items.getJSONObject(1))).put("current", id2).put("index", 0).put("expectedIndex", 0))
            assertEquals(3, state().getJSONArray("ids").length())
            assertEquals(2, state().getInt("index"))
            command(JSONObject().put("op", "repeat").put("mode", 1))
            assertEquals(1, state().getInt("repeat"))
            command(JSONObject().put("op", "pause"))
            command(JSONObject().put("op", "seek").put("seconds", 7))
            command(JSONObject().put("op", "autoContinue").put("enabled", true))
            assertEquals(2, state().getInt("index"))
            scenario.close()
            stopServiceForRecovery(controller)
            // A different queued file disappeared while the service was stopped.
            File(items.getJSONObject(0).getString("path")).delete()
            val restoredFuture = main { MediaController.Builder(context, SessionToken(context, ComponentName(context, PlaybackService::class.java))).buildAsync() }
            val restoredController = restoredFuture.get(30, TimeUnit.SECONDS)
            try {
                val response = main { restoredController.sendCustomCommand(SessionCommand(PlaybackService.COMMAND, Bundle.EMPTY), Bundle().apply { putString("json", "{\"op\":\"state\"}") }) }.get(15, TimeUnit.SECONDS)
                val resumed = JSONObject(response.extras.getString("json")!!)
                assertEquals(1, resumed.getInt("index"))
                assertEquals(2, resumed.getJSONArray("ids").length())
                assertEquals(id2, resumed.getString("current"))
                assertEquals(MusoArtwork.uri(id2), main { restoredController.mediaMetadata.artworkUri })
                assertTrue(resumed.getDouble("position") >= 7)
                assertFalse(resumed.getBoolean("playing"))
                assertTrue(resumed.getBoolean("autoContinue"))
            } finally { stopServiceForRecovery(restoredController) }
            // Migrate the previous release's saved state when its current file disappeared.
            val recoveryFile = File(context.filesDir, "library/media/recovery.wav")
            File(items.getJSONObject(1).getString("path")).copyTo(recoveryFile, overwrite = true)
            val recovery = JSONObject().put("id", "recovery").put("path", recoveryFile.absolutePath).put("title", "Recovered queue")
            val legacy = JSONObject().put("items", JSONArray().put(items.getJSONObject(1)).put(recovery))
                .put("index", 0).put("current", id2).put("position", 7).put("counted", true)
            context.getSharedPreferences("native-queue", android.content.Context.MODE_PRIVATE).edit().clear().commit()
            context.getSharedPreferences("native-playback", android.content.Context.MODE_PRIVATE).edit().remove("queue").putString("state", legacy.toString()).commit()
            File(items.getJSONObject(1).getString("path")).delete()
            val fallback = main { MediaController.Builder(context, SessionToken(context, ComponentName(context, PlaybackService::class.java))).buildAsync() }.get(30, TimeUnit.SECONDS)
            try {
                val response = main { fallback.sendCustomCommand(SessionCommand(PlaybackService.COMMAND, Bundle.EMPTY), Bundle().apply { putString("json", "{\"op\":\"state\"}") }) }.get(15, TimeUnit.SECONDS)
                val recovered = JSONObject(response.extras.getString("json")!!)
                assertEquals("recovery", recovered.getString("current"))
                assertEquals(1, recovered.getJSONArray("ids").length())
                assertEquals(0.0, recovered.getDouble("position"), 0.1)
                assertFalse(recovered.getBoolean("playing"))
            } finally { stopServiceForRecovery(fallback) }
        } finally { scenario.close() }
    }
}
