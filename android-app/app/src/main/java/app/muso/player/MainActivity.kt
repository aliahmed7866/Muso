package app.muso.player

import android.annotation.SuppressLint
import android.app.AlertDialog
import android.content.ComponentName
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.webkit.*
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.media3.session.MediaController
import androidx.media3.session.SessionCommand
import androidx.media3.session.SessionToken
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.google.common.util.concurrent.ListenableFuture
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream

@androidx.media3.common.util.UnstableApi
class MainActivity : ComponentActivity() {
    companion object { const val ORIGIN = "https://muso.android.localhost" }
    private lateinit var web: WebView
    private lateinit var root: FrameLayout
    private lateinit var content: FrameLayout
    private lateinit var cover: LinearLayout
    private val slowLaunch = Runnable { launchError(R.string.startup_slow, retry = true) }
    private var controller: MediaController? = null
    private var controllerFuture: ListenableFuture<MediaController>? = null
    private var destroyed = false
    private var keyboardVisible = false
    private var pageReady = false
    private var sharedText: String? = null
    private val transferWake = object : Runnable {
        override fun run() {
            if (destroyed) return
            root.keepScreenOn = TransferManager.status().optString("phase") in setOf("reading", "importing", "exporting", "saving") || AudioImportManager.status().optString("phase") == "importing"
            root.postDelayed(this, 1000)
        }
    }
    private val pickAudio = registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        try { AudioImportManager.select(applicationContext, uris) }
        catch (error: Exception) { AudioImportManager.failed(error) }
    }

    private val pickBackup = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri == null) TransferManager.cancelled() else TransferManager.select(applicationContext, uri)
    }
    private val saveTool = registerForActivityResult(ActivityResultContracts.CreateDocument("text/x-python")) { uri ->
        if (uri == null) TransferManager.cancelled() else TransferManager.save(applicationContext, uri, "tool")
    }
    private val saveBackup = registerForActivityResult(ActivityResultContracts.CreateDocument("application/zip")) { uri ->
        if (uri == null) TransferManager.cancelled() else TransferManager.save(applicationContext, uri, "export")
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        volumeControlStream = android.media.AudioManager.STREAM_MUSIC
        TransferManager.initialize(applicationContext)
        AudioImportManager.initialize(applicationContext)
        window.statusBarColor = Color.rgb(16, 18, 24)
        window.navigationBarColor = Color.rgb(16, 18, 24)
        // Keep the launch art centred on the window. Only the library follows
        // changing cutout, keyboard and system bar insets.
        root = FrameLayout(this).apply { setBackgroundResource(R.color.icon_background) }
        content = FrameLayout(this).apply { importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS }
        root.addView(content)
        cover = layoutInflater.inflate(R.layout.launch, root, false) as LinearLayout
        root.addView(cover)
        setContentView(root)
        window.setBackgroundDrawableResource(R.color.icon_background)
        root.postDelayed(slowLaunch, 30_000)
        root.post(transferWake)
        ViewCompat.setOnApplyWindowInsetsListener(root) { _, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime())
            content.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
        // Content insets may already be consumed by the decor view during adjustResize.
        // Read the original window insets after layout so IME visibility survives that path.
        root.viewTreeObserver.addOnGlobalLayoutListener {
            val windowInsets = ViewCompat.getRootWindowInsets(root)
            if (windowInsets != null) {
                val visible = windowInsets.isVisible(WindowInsetsCompat.Type.ime())
                if (visible != keyboardVisible) {
                    keyboardVisible = visible
                    publishKeyboardState()
                }
            }
        }
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            launchError(R.string.webview_update)
            return
        }
        web = WebView(this).apply {
            setBackgroundColor(Color.rgb(16, 18, 24))
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            settings.setSupportMultipleWindows(false)
            overScrollMode = View.OVER_SCROLL_NEVER
        }
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        WebViewCompat.addWebMessageListener(web, "MusoBridge", setOf(ORIGIN)) { _, message, origin, main, _ ->
            if (main && origin.toString() == ORIGIN) handleMessage(message.data ?: "")
        }
        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
                if (request.url.scheme != "https" || request.url.host != "muso.android.localhost" || request.url.port != -1 || request.method != "GET") return blocked()
                return try {
                    val path = request.url.path ?: "/"
                    if (path.startsWith("/art/")) {
                        val key = path.removePrefix("/art/")
                        if (!key.matches(Regex("[0-9a-f]{1,8}"))) return blocked()
                        return WebResourceResponse("image/jpeg", null, 200, "OK", mapOf(
                            "Cache-Control" to "no-store", "X-Content-Type-Options" to "nosniff"
                        ), ByteArrayInputStream(MusoArtwork.webImage(key)))
                    }
                    val asset = EmbeddedEngine.start(this@MainActivity).get().callAttr("asset", path).asList()
                    WebResourceResponse(asset[0].toString(), "UTF-8", 200, "OK", mapOf(
                        "Content-Security-Policy" to "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'none'; connect-src 'none'; frame-src 'none'; frame-ancestors 'none'; base-uri 'self'",
                        "Cache-Control" to "no-store", "X-Content-Type-Options" to "nosniff"
                    ), ByteArrayInputStream(asset[1].toJava(ByteArray::class.java)))
                } catch (_: Exception) { blocked() }
            }
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (request.url.toString().startsWith("$ORIGIN/") && request.url.host == "muso.android.localhost") return false
                if (request.isForMainFrame && request.url.scheme in setOf("https", "http")) {
                    try { startActivity(Intent(Intent.ACTION_VIEW, request.url)) } catch (_: Exception) { }
                }
                return true
            }
            override fun onPageFinished(view: WebView, url: String) {
                pageReady = url == "$ORIGIN/"
                publishKeyboardState()
                deliverShare()
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onJsConfirm(view: WebView, url: String, message: String, result: JsResult): Boolean {
                AlertDialog.Builder(this@MainActivity).setMessage(message)
                    .setPositiveButton("Confirm") { _, _ -> result.confirm() }
                    .setNegativeButton("Cancel") { _, _ -> result.cancel() }
                    .setOnCancelListener { result.cancel() }.show()
                return true
            }
        }
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                web.evaluateJavascript("window.MusoAndroid?.handleBack?.() === true") { handled ->
                    if (handled != "true" && !destroyed) moveTaskToBack(true)
                }
            }
        })
        if (savedInstanceState == null) readShare(intent)
        EmbeddedEngine.io.execute {
            try {
                EmbeddedEngine.start(this).get()
                runOnUiThread {
                    if (destroyed) return@runOnUiThread
                    val future = MediaController.Builder(this, SessionToken(this, ComponentName(this, PlaybackService::class.java))).buildAsync()
                    controllerFuture = future
                    future.addListener({
                        try {
                            if (destroyed) return@addListener
                            controller = future.get()
                            content.addView(web)
                            web.loadUrl("$ORIGIN/")
                        } catch (_: Exception) { launchError(R.string.startup_error, retry = true) }
                    }, ContextCompat.getMainExecutor(this))
                }
            } catch (_: Exception) { runOnUiThread { launchError(R.string.startup_error) } }
        }
    }

    private fun launchError(message: Int, retry: Boolean = false) {
        if (destroyed || cover.parent == null) return
        root.removeCallbacks(slowLaunch)
        cover.removeAllViews()
        cover.setBackgroundResource(R.color.icon_background)
        cover.contentDescription = null
        cover.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        val gap = (24 * resources.displayMetrics.density).toInt()
        cover.addView(TextView(this).apply {
            setText(message)
            textSize = 17f
            gravity = Gravity.CENTER
            setTextColor(Color.WHITE)
            setPadding(gap, gap, gap, gap)
        })
        if (retry) cover.addView(Button(this).apply {
            setText(R.string.retry_launch)
            setOnClickListener { recreate() }
        })
    }

    private fun revealLibrary() {
        if (destroyed || cover.parent == null) return
        // Page finish can precede the library query and playback restoration.
        // Wait for Chromium to commit those changes before uncovering the WebView.
        web.postVisualStateCallback(0L, object : WebView.VisualStateCallback() {
            override fun onComplete(requestId: Long) {
                if (destroyed || cover.parent == null) return
                root.removeCallbacks(slowLaunch)
                content.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
                root.removeView(cover)
            }
        })
    }

    private fun blocked() = WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", emptyMap(), ByteArrayInputStream(ByteArray(0)))

    private fun handleMessage(raw: String) {
        if (raw.length > 1_000_000) return
        val request = try { JSONObject(raw) } catch (_: Exception) { return }
        val id = request.optString("id")
        if (!id.matches(Regex("[0-9]{1,12}"))) return
        val action = request.optString("action")
        val args = request.optJSONObject("args") ?: JSONObject()
        if (action == "present") {
            revealLibrary()
            reply(id, JSONObject())
            return
        }
        if (action == "import") {
            try {
                when (args.optString("op", "choose")) {
                    "status" -> { }
                    "choose" -> {
                        AudioImportManager.beginPicker()
                        try { pickAudio.launch(arrayOf("audio/*", "application/ogg")) }
                        catch (error: Exception) { AudioImportManager.failed(error); throw error }
                    }
                    "dismiss" -> AudioImportManager.dismiss()
                    "cancel" -> AudioImportManager.cancel()
                    else -> error("Unknown audio import action")
                }
                reply(id, AudioImportManager.status())
            } catch (error: Exception) { fail(id, error) }
            return
        }
        if (action == "transfer") {
            try {
                when (args.optString("op")) {
                    "status" -> { }
                    "choose" -> { TransferManager.beginPicker("import"); pickBackup.launch(arrayOf("application/zip", "application/x-zip-compressed", "application/octet-stream")) }
                    "tool" -> { TransferManager.beginPicker("tool"); saveTool.launch("Muso-transfer.py") }
                    "export" -> { TransferManager.beginPicker("export"); saveBackup.launch("Muso-backup-${java.text.SimpleDateFormat("yyyyMMdd-HHmmss", java.util.Locale.US).format(java.util.Date())}.zip") }
                    "start" -> TransferManager.importSelected(applicationContext)
                    "discard" -> TransferManager.discard()
                    "copy" -> {
                        val command = args.getString("text").take(2000)
                        getSystemService(android.content.ClipboardManager::class.java).setPrimaryClip(android.content.ClipData.newPlainText("Muso Termux command", command))
                    }
                    else -> error("Unknown transfer action")
                }
                val status = TransferManager.status()
                reply(id, status)
            } catch (error: Exception) { fail(id, error) }
            return
        }
        if (action == "playback" && args.optString("op") == "prune") {
            // Check only the queue, even when the library contains more than 10,000 songs.
            val player = controller
            args.put("ids", JSONArray((0 until (player?.mediaItemCount ?: 0)).map { player!!.getMediaItemAt(it).mediaId }))
        }
        val executor = if (action == "playback") EmbeddedEngine.commands else EmbeddedEngine.io
        executor.execute {
            try {
                val backend = EmbeddedEngine.start(this).get()
                when (action) {
                    "api" -> reply(id, JSONObject(backend.callAttr("api", "/api/" + args.getString("path"), args.getString("method"), args.opt("body")?.takeUnless { it == JSONObject.NULL }?.toString() ?: "").toString()))
                    "playback" -> {
                        if (args.optString("op") in setOf("load", "queue", "prune")) {
                            args.put("items", JSONArray(backend.callAttr("items", args.getJSONArray("ids").toString()).toString()))
                        }
                        runOnUiThread {
                            val player = controller
                            if (player == null) { fail(id, IllegalStateException("Player is starting")); return@runOnUiThread }
                            val token = try { SessionPayloads.put(args) } catch (error: Exception) { fail(id, error); return@runOnUiThread }
                            val result = try {
                                player.sendCustomCommand(SessionCommand(PlaybackService.COMMAND, Bundle.EMPTY), Bundle().apply { putString("payload", token) })
                            } catch (error: Exception) { SessionPayloads.discard(token); fail(id, error); return@runOnUiThread }
                            result.addListener({
                                try {
                                    val response = result.get()
                                    if (response.resultCode != 0) error("Playback command failed")
                                    val output = response.extras.getString("payload")?.let { SessionPayloads.take(it) }
                                        ?: JSONObject(response.extras.getString("json") ?: "{}")
                                    reply(id, output)
                                } catch (error: Exception) { fail(id, error) }
                                finally { SessionPayloads.discard(token) }
                            }, ContextCompat.getMainExecutor(this))
                        }
                    }
                    else -> error("Unknown app action")
                }
            } catch (error: Exception) { fail(id, error) }
        }
    }
    private fun reply(id: String, result: JSONObject) = runOnUiThread {
        if (!destroyed) web.evaluateJavascript("window.MusoAndroid?.resolve($id,${result},null)", null)
    }
    private fun fail(id: String, error: Exception) = runOnUiThread {
        if (!destroyed) web.evaluateJavascript("window.MusoAndroid?.resolve($id,null,${JSONObject.quote(error.message ?: "Muso could not complete this action")})", null)
    }
    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); readShare(intent); deliverShare() }
    private fun readShare(intent: Intent) {
        if (intent.action == Intent.ACTION_SEND && intent.type == "text/plain") {
            sharedText = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()?.take(4000)
        }
    }
    private fun publishKeyboardState() {
        if (pageReady && !destroyed) web.evaluateJavascript(
            "if (window.MusoAndroid) { MusoAndroid.keyboardVisible = $keyboardVisible; window.dispatchEvent(new Event('muso-keyboard')); }",
            null
        )
    }
    private fun deliverShare() {
        val text = sharedText ?: return
        if (!pageReady) return
        web.evaluateJavascript("window.MusoAndroid.shared = ${JSONObject.quote(text)}; window.dispatchEvent(new Event('muso-share'))", null)
        sharedText = null
    }
    override fun onDestroy() {
        destroyed = true
        root.removeCallbacks(transferWake)
        root.removeCallbacks(slowLaunch)
        controllerFuture?.let { MediaController.releaseFuture(it) }
        if (::web.isInitialized) { content.removeView(web); web.destroy() }
        super.onDestroy()
    }
}
