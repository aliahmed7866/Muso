# Muso Android 13.6.0

This APK bundles the existing Muso interface and Flask library logic in the app with Chaquopy. Requests run in process: **no Termux, localhost server, port, shell or separate installation is required**. Native Media3 ExoPlayer and a MediaSessionService own audio playback, the queue, media notification, Bluetooth transport, audio focus, headphones disconnect handling, sleep timers and listening counts. Closing/recreating the screen does not own or stop music.

## Listening in 13.6.0

Sort, select, shuffle and play stay in the same order when you search. Results highlight matching words in their original spelling. Clear the search to return to your place in the list.

Tap the current song to pause or resume without changing the queue. In **Now Playing**, tap the next song preview to see the queue. Back returns to the player from the queue, sleep timer, sound settings or song options. The close button goes straight back to browsing.

On **Discover**, the offline mix and instant mix sit together above online suggestions. Use the search field for a song, artist or playlist link.

## Spotify imports in 13.5.0

Check **Find and save missing songs** on a new playlist preview to start searching as soon as you copy it. Leave it off to copy the list first. The progress bar shows how many songs are available. **Stop queued** leaves the current song running and keeps completed imports. Spotify CSV exports can include a track URI and duration in milliseconds.

Muso keeps the requested title, artists and duration for retries and manual searches. A studio recording must match the song and, when available, be within five seconds of the requested length. If the release cannot be verified, you can review matching videos. **Save video audio** explicitly selects that soundtrack and can include an intro or dialogue. **Choose from library** lets you assign your own recording.

## Online search in 13.4.1

**Discover** sends your typed query to the public YouTube results page and displays the first 20 supported entries in the order returned. Videos, mixes, playlists and live results can appear. Searches use no YouTube account. Tap the YouTube heading to see the same query in your own YouTube session. Results can vary by account, location and time.

**Find audio** checks studio results against the video you tap, including when reviewing an import. If no title and credit match is available, you can still use **Save video audio** for the selected soundtrack. A label or an unusual video caption can make a studio release hard to verify. **Studio audio** searches for release audio for the current query. **Back to results** restores your original place. A verified channel with a shortened distributor credit may offer **Check & save**. Muso still checks the full recording before saving and leaves automated imports on the stricter rules.

## Public playlist copies and search in 13.0.0

Share a public Spotify playlist as text to Muso, or go to **Playlists → Copy playlist** and paste the link. Check the visible song count and name before copying. Muso reads the public preview once without Spotify credentials. Spotify may omit unavailable tracks or show only part of a long list. For a fuller list choose **Song list** and paste up to 1,000 lines of **Artist – Title** or a CSV with artist and title columns. Repeated tracks appear once. Reopening a copied link preserves local edits.

Saved recordings are matched first. Open **Find missing songs** for the ordered list. Choose a specific recording, link a song from your library or opt into a batch of up to ten YouTube searches. Keep Muso open during a batch. Uncertain matches wait for your choice. Stop cancels queued searches and lets the active one finish. Only save audio you have permission to use. The copy contains no Spotify audio and does not sync changes.

Search your library and tap **Discover** or **Search online** to keep the same query. The compass next to a result opens related choices. Use Back to return to your earlier results.

## Muso 12.1.0

Both editions display **Muso** in the launcher, app settings and system UI. Each keeps its original package ID and takes updates from its own signing certificate. The new vinyl icon uses the same note cutout in the adaptive launcher icon, themed icon, static splash and app header.

## Music taste in 12.0.0

On an empty first launch, both editions offer 18 genres. Choose up to six, then optionally pick up to three artists. Search by artist or song or browse Popular and Trending. The presets in `presets.py` are a December 2026 snapshot of public Spotify playlists. The picker runs offline.

**Skip** leaves preferences unchanged. **Save only** guides future discovery without requesting audio. **Download 5 songs** starts a single search for up to five studio recordings. Keep Muso open while it searches. Availability depends on the source. Retry requests only the songs still missing. Stop keeps saved tracks. Daily downloads remain off until explicitly enabled.

Existing listeners can open **Discover → Music taste** to edit preferences. A normal update keeps the existing library and does not repeat setup. Library search now defaults to Best match, highlights matching text and offers a direct route to online search for missing songs. Automatic playback transitions no longer put a banner over the list.

## Building the shareable APK

Build with `gradle :app:assemblePhoneRelease -PmusoStarter=true` from this directory. Android builds on GitHub branches ending in `-starter` also select this edition. The resulting app installs separately as `app.muso.player.starter`. Sign the release APK without adding any personal profile.

## What's new in 11.5.0

The launcher and static startup screen share a new sunset M. The Android adaptive foreground fits within a 66 dp circle, including the reflection. The header uses matching vector artwork and only displays status messages when there is something to report.

Open **Your mixes** on the Library banner to choose a mix. Select **All songs** or use the close control to clear it. Use **Manage song** at the bottom of the song menu for editing, discovery exclusions or deletion. The gear beside Online discovery opens settings. **Daily discovery** controls automatic downloads and stays off unless enabled.

## What's new in 11.4.0

The main screens and controls now use the player's landscape style. Eight locally drawn panoramas supply banners and fallback thumbnails throughout the app. The same playlist keeps its illustration when opened or renamed. Existing embedded local artwork still takes priority. Search stays close to the top and the layout adapts to shorter screens and the on-screen keyboard.

## What's new in 11.3.0

Personal builds can include an optional listening profile. Discover lets you adjust its influence on mixes, suggestions and autoplay, or switch to Muso listening history alone. Personal profiles are kept out of this repository.

## What's new in 11.2.0

Muso draws a small landscape for the current song. The Android media session, mini-player and Now Playing screen share the same illustration and palette. The lock screen and notification shade use the phone’s own layout, crop and colours. Android may show a thumbnail or a background.

The illustration depends on the song’s local ID. It needs no artwork download, image files or album lookup. Only two recent 400 × 400 scenes are cached by Muso in memory. A queued song only needs a short key. The player drops an exact repeated artist prefix from the title line while leaving the saved tags alone.

## What's new in 11.1.1

The Android launch screen shows the centred lime equaliser on Muso’s dark background. The logo stays still while the library and player load. The first rendered screen replaces it as soon as it is ready, with no extra timer or animation. If startup stalls, a retry option appears after 30 seconds.

## What's new in 11.1.0

- **Play from search** now starts a complete offline queue. Tapping a result plays the other matches in order, wrapping once, then keeps upcoming songs and fills short queues with related saved tracks. A single match also works with Play all. The player clears repeat-one for a new search selection and respects sleep timers. Enable **Keep music going** for ongoing playback beyond that queue. At least two saved songs are needed to hear a different one.
- **Studio recordings only** starts enabled on upgrades too. Online search prioritises distributor releases and official audio. The downloader checks the original title, uploader, release labels, chapters and live status before saving. It skips videos and unconfirmed YouTube uploads. Blocks offer a new search in Imports. Version exceptions are under **Discover → Discovery settings**. Direct SoundCloud links receive title and duration checks but lack YouTube release evidence. Source labels can be incomplete or wrong.
- **Song options → Find studio version** searches for a replacement for an online download. Check the artist and duration, then approve the recording you want. The existing file stays available through **Undo replacement** until you choose **Keep replacement**. Both files occupy space while you decide. Backups contain the active version only. Track IDs, edits, likes, history and playlist positions stay in place. Local imports and existing downloads are left alone unless you choose to replace a download.

## What's new in 11.0.0

- **Playlists → Smart playlist** builds a live collection from text, likes, listening history, source and date added. All rules apply together. The editor shows a count, duration and sample before saving. To keep a fixed copy, select the matches and add them to a regular playlist.
- **Discover → Review suggestions** runs up to four online searches and explains the results. Nothing downloads until you choose Import audio. The results stay available during this session. Review imports appear in the library as ordinary imports. **Discover Now** still downloads a batch into Daily Finds. Automatic discovery remains opt-in.
- **Discover → Create instant mix** offers 15, 30, 45, 60 or 90 minutes alongside the song-count options. Timed mixes fit whole songs with known lengths, up to 60 recordings. They may finish early. If a seed cannot fit, choose a longer mix or a song count.
- **Play queue** supports search when four or more songs are waiting. Move a match to the front or remove it without changing the current song. Undo restores the queue until playback advances or another edit replaces that change. Continuous play spaces out artists when the saved library allows.
- **Imports → Choose another recording** lets you search again or provide a replacement YouTube link after an import fails. Availability and sign-in requirements still depend on the provider.
- **Song options** puts playback and playlist controls first, with direct links to artist and album views. The player and lists show embedded JPEG or PNG artwork up to 1 MiB in supported MP3, M4A, FLAC and WAV files. Missing covers use a coloured record sleeve.
- **Transfer & backup** includes smart playlist rules and restores original dates added where available. Legacy portable archives are still supported. Reimporting does not overwrite local rule edits.
- The phone package is `app.muso.player.personal`, version code 16. The Android player still handles background playback. No new permissions, accounts, paid services or extra runtime dependencies are required.

Run `python -m unittest discover -s tests`, `node tests/mixes.cjs` and `node tests/music-workflows.cjs` for the added checks. The browser suite uses a temporary library and simulated provider results.

## Fix in 10.0.1

- Updated the bundled yt-dlp extractor to 2026.11.23. The previous 10.0 build bundled 2026.10.26, which predates the YouTube player challenge fix released on 23 November. This is a likely cause of reported missing audio, though the old app concealed the exact extractor error.
- Android now distinguishes a missing separate audio stream, verification/region limits, 403 responses, connection errors, and player challenge failures. Messages omit raw source URLs and extractor data. The app still saves the original audio-only stream with no added dependency.
- Package and signing identity are unchanged. Version code 13 supports an in-place update. Portable backup format is unchanged.

## Changes in 10.0

- Search has 16 CSS pixels of top and side breathing room while the keyboard is open. Two complete, tappable songs remain visible even in a 320×220 CSS-pixel viewport.
- Discover → **Discovery settings** saves Familiar, Balanced or New artists, library/liked/recent seeds, up to three genre or style hints, separate manual batch and automatic daily limits (1–10), live/remix/cover filters, and optional tracks up to 30 minutes. Default limits remain five. Automatic discovery stays opt-in on Android.
- **Stop batch** and saving changed settings prevent stale downloads from entering the library. A newer batch cannot be overwritten by an older search or failure. Exclusions can be added from any song and restored in Discover; finds retain an explanation of their actual search starting point.
- A bounded five-minute search cache reduces repeated source requests. Candidates are ranked across seed searches with artist variety and a modest novelty preference. Saved sources, recordings and exclusions are checked again before saving. There is no added dependency, paid API or model.
- **How it works** explains the metadata-based approach, mobile-data/background limitations and linked primary research. Genre hints guide queries; title-based recording filters and search results cannot guarantee musical similarity or exact classification. See [discovery design](discovery-design.md).
- Portable **muso-portable-1** remains unchanged, including legacy imports and duplicate-safe merges. New discovery settings and exclusions are device preferences and are not carried in portable backups.
- VersionName **10.0**, versionCode **12**, same personal package, ARM64 target and retained signing key. Includes the 0.9 native continuous-play option, remembered offline mixes and custom sleep timers.

## Changes in 0.8.0

- **Instant mix** makes a 15, 30 or 60-song queue entirely from saved music. Choose Balanced, More favourites or More first listens. Seed it from a song's menu or start from Discover; preview before playing, queuing or saving a playlist.
- Mixes use artist/genre matches, likes, listening recency and artist spacing. They need no account, paid API, downloaded model or new dependency. Play mix respects the preview order and exits single-song repeat. Preview does not disturb playback.
- The old song-menu discovery shortcut is replaced by the offline mix. The existing online download option remains, now explicitly labelled **Download up to 5 similar songs**. Daily Discovery remains optional.
- Separate `phone` and `emulator` build flavors exclude x86_64 and its Python assets from the ARM64 phone APK. The package, app label and retained personal signing identity stay the same.
- Portable backup format remains **muso-portable-1**. Frozen legacy archive tests cover old metadata with missing optional fields, likes, play counts, playlist order, history, duplicate-safe reimport and export/reimport. The Android transfer API is covered too. Existing music is retained.
- Version 0.8.0 (code 9). Includes all 0.7 refinements.

## Changes in 0.7.0

- Search playlists by name with accent-insensitive, multi-word matching. Sort by name or song count; render 60 cards at a time and load more as needed.
- Short phone screens use compact playlist rows so names and song counts remain above the player controls.
- Find a playlist quickly in **Add to playlist**. Existing membership is labelled, duplicate additions are disabled, and large collections are paged.
- Playlist editing shows unsaved changes and offers **Undo edits**. Android Back, Close and Escape ask before discarding a changed draft. Saving blocks dismissal until the request finishes; a failed or conflicting save keeps the draft.
- Restore the last collection, search, sort, artist/album/genre group, loaded pages and scroll position after a reload or Activity recreation. Stale or corrupt context falls back safely; imports/discover deep links take precedence. Browsing recovery never starts playback.
- Hardware volume buttons adjust music volume while Muso is open, including when paused.
- Version 0.7.0 (code 8), retaining the personal package and requiring the same personal signing key for an in-place update.

## Changes in 0.4.0

- Includes the November 28 Back-navigation review: sheets, selection, filters, and playlist hierarchy unwind before backgrounding the app.
- Serializes native controls and rejects stale poll results. Failed queue edits reconcile against the native player without repeating the action.
- Next/Previous keep paused playback paused; Repeat queue can wrap with the on-screen Next control. Removing a song prunes the native queue without throwing away the other entries. Restoring playback retains the exact occurrence of a repeated song.
- Phone file imports now have application-owned progress, result details and duplicate counts. Reopening Add music reconnects after Activity recreation. Process interruption is reported with safe re-selection guidance. Imports keep the screen awake and check free space.
- Cancelling or failing to select a replacement backup preserves the previous staged backup and preview.
- Now Playing shows persistent playback errors with Retry, and buffering feedback. Track lookup uses an index and native position polls avoid rebuilding player artwork and controls every half-second.

## Included

- The original Library, Discover, Playlists, Liked songs, Recap, Imports and Now Playing screens.
- Android's document picker imports multiple audio files into the app's private storage without re-encoding. No broad storage permission.
- Duplicate-aware imports, playlist editing, search, queue editing, shuffle, repeat, seek, and playback state recovery. A process restart restores paused; it never silently autoplays.
- Android Back closes the current sheet, exits selection or filters, and returns from a playlist to Playlists. At the library root, Back puts Muso in the background so you can keep listening.
- Native volume and pitch-preserving speed. Device-supported Android equalizer with three UI bands and gain headroom.
- Bundled yt-dlp and EJS with an Android isolated JavaScript engine, rather than subprocesses requiring Node/FFmpeg/Termux. Audio-only streams are retained without transcoding. Spotify links identify songs for a recording match, not Spotify audio downloads.
- Receiving shared song links opens the import form for review.
- Add music → Transfer & backup brings over songs, playlists, likes and listening history. Restore adds content; it does not clear an existing library. Reimporting the same backup does not duplicate songs, playlists or history.

## Install / compatibility

**Personal installation:** version 10.0 uses `app.muso.player.personal`, labelled **Muso**, and is signed outside CI with a retained personal keystore. Keep the supplied private signing backup for future updates. It installs alongside earlier Muso/Preview packages; their original signing keys are still required to update those packages. Move music using **Save Android backup** in the old app, then import the complete ZIP under **Transfer & backup** in the new one. Verify the imported music before removing an old app. A JSON catalogue alone contains no audio.

Android 8 or newer on **64-bit ARM phones** (a separate x86_64 build is used for emulator tests), with a current Android System WebView. Install the signed release APK supplied with this work. If Android reports an incompatible existing package, the old debug preview has a different signing certificate; Android will not install one certificate over another. Export any app-owned data before removing an existing version. The older 0.1 preview only read phone music and never owned those audio files.

## Bring your Termux library over

1. In the APK open **Add music → Transfer & backup → Save Termux export tool**. Save to Downloads as `Muso-transfer.py`.
2. In Termux, enable shared storage with `termux-setup-storage` if needed, and allow access. Run `python ~/storage/downloads/Muso-transfer.py` (the app has a Copy command button).
3. Wait for Done. Return to the APK and choose the new `Muso-backup-YYYYMMDD-HHMMSS.zip` from Downloads. Review song/playlist/history counts, matching files and storage, then tap **Import into Muso**.

The tool is self-contained Python using only the standard library; no internet access or update to the Termux checkout is needed. It detects `MUSO_DATA_DIR`, `MUSO_SERVICE_DATA_DIR`, the installed service's literal data directory, or `~/.local/share/muso`. For a custom location run `python ~/storage/downloads/Muso-transfer.py --data-dir /your/data/folder`. It never runs the service config as shell commands. Existing checkout users can also run `python termux/export-android.py`.

Transfers preserve songs without re-encoding, playlists, likes and listening history. Existing content is merged, and repeating a restore skips duplicates. Originals stay in Termux. Keep enough free space for the selected ZIP and imported music. Portable backups allow up to 10 GB total and 512 MB per song. Jobs and browser-only preferences are not transferred.

**Save Android backup** exports the app's library to a ZIP through the system document picker. Keep the app open until transfer/export finishes. Transfer status and the selected ZIP survive screen recreation; after process interruption, reopen this screen and retry safely. Incomplete external exports are removed when the app can detect a write failure. If Android kills the process during export, delete the incomplete ZIP and export again.

## Build and signing

GitHub Actions → **Muso Android APK** on `main` or `refine/android-0.8` builds the personal package's x86_64 emulator debug and ARM64 phone unsigned release APKs (`musoPersonal=true`), runs Android lint, then runs an API 35 emulator instrumentation test. The `muso-android-apks` artifact also contains `apksigner.jar`; the reports artifact contains device test reports and screenshots.

Local build: JDK 17, Python 3.13, Gradle 8.13, Android SDK 35:

```bash
cd android-app
gradle :app:assemblePhoneRelease :app:lintPhoneRelease -PmusoPersonal=true
```

The unsigned phone APK is `app/build/outputs/apk/phone/release/app-phone-release-unsigned.apk`. For device tests use `:app:connectedEmulatorDebugAndroidTest`.

The personal package is the default and is named **Muso**, without a Preview label. Use `-PmusoPersonal=false` only to build the original `app.muso.player` release package (debug then uses `.debug`). No private key is stored in the repository or uploaded in CI artifacts.

The release APK must be signed with the same protected keystore for every update. Never commit private keys or passwords. The separate signing backup supplied with the installer must be kept privately for future upgrades. CI debug keys are not release identities.

## Boundaries

- Native crossfade is **not included**; the Sound screen explicitly says so. The browser/Termux version retains its tested two-deck crossfade.
- Source sites may reject or restrict individual imports. No guarantees for a particular provider, track, account, or region. Discovery is off by default on a fresh install and can be enabled in the app. No DRM bypass or service credentials are included.
- Imports run in the app process. Android may stop them if the app is closed while no media is playing; pending work resumes on reopening. Playback uses the appropriate foreground media service, but force stop and device-specific battery policies still apply.
- This is an installable personal Android build, **not a Play Store submission**. Play publication, policy declarations, production signing custody and physical-device testing remain separate work.

## Privacy / security

Music, playlists and listening history stay in private app storage. There is no telemetry or advertising SDK. Online search/import contacts the source services the user chooses. Android cloud backup is disabled for this app. The WebView loads only a bundled origin, denies file/content access and external subresources, uses an origin-restricted main-frame message bridge, and hands external web links to the browser. Backend methods are bounded; native file paths are resolved from the library, not accepted from page input. Downloaded source scripts run in an isolated JS process without app APIs.

Validation includes existing backend/browser tests, Android bridge DOM tests, migration round trips and hostile archive paths, and device tests for the bundled UI, import/database integration, real native playback, background next-track progression, Activity recreation, seeking, repeat and timed pause. See the exact workflow result for the tested commit; an APK build alone is not evidence of device test success.


## 0.5 large-library refinement

This release builds on 0.4 (`ac833b68`), including its Back-navigation review, ordered native commands, missing-file skipping, durable imports and preserved backup selection. The merged Termux service-control fixes remain intact.

- Library, queue and playlist-edit lists initially render 150 rows and add more on request. Search, Play all and Select matching still operate on the complete filtered collection. Searching ignores accents/diacritics. Loading more preserves playback and the current selection.
- Refresh validates only the native queue; a library containing more than 10,000 songs can now open normally. The queue still has an explicit 10,000-song limit, reported immediately.
- Large queue requests/results stay inside the app process using expiring, single-use references across the MediaSession boundary. Unchanged playback polls omit the queue, and position checkpoints are stored separately from queue metadata.
- Repeat changes are independent commands, so tapping Next and Repeat quickly cannot overwrite the queue. Stale queue edits also check the current occurrence of repeated songs.
- Queue resolution fetches requested tracks in bounded SQL batches, and library reads load all playlist memberships in one query. Queue selection retains the correct occurrence when earlier files disappear.
- If the last-played file vanishes while the service is stopped, the surviving queue restores paused at the next available song. Existing 0.3/0.4 playback state is migrated without changing the library.
- Phone audio import has a Stop import button. It stops copying cooperatively and retains completed imports and the original source files. A file already being committed is allowed to finish safely.

Regression coverage includes a 12,004-song library, search beyond rendered rows, complete bulk selection, filtered playback, queue limits, compact-state identity, a queue request larger than 1 MB, cancellation, and migration of legacy playback state with a missing current file. The original browser sound/crossfade, Android playback, Termux service controls, backup and transfer suites remain enabled.

## Changes in 0.6.0

- Library and Discover search sit above the banner. Search stays visible while scrolling and retains focus, selection and typing during refresh.
- Compact banner, mix cards and collection controls leave room for songs. The empty mini-player is hidden on phones until music is queued.
- Smaller adaptive Now Playing artwork and bounded metadata keep the main transport controls visible on small screens.
- An empty local search can hand its query to Discover for review before an online search.
- Typing a library search clears decorative sections out of the way; clearing the query restores them. Online results appear above daily-discovery controls.
- Phone collection controls fit on one row at 320 px, with 44 px shuffle/select targets. Short screens use smaller player artwork, including for long song titles.
- Short phone screens condense the library banner so a complete song is visible above navigation. The keyboard Search key dismisses the local-search keyboard without starting playback.
- Version 0.6.0 (code 7), with the existing playback, queue, import, transfer and Termux service behavior retained.

The `search-layout.cjs` browser check covers search order, pinned search, first-song visibility, online-search handoff, refresh focus and compact transport at small phone sizes, including very long titles.

## 10.1.0 taste-guided discovery

Discovery starts with Bedroom Pop, Art Pop, Desi Pop and Soft Rock. In **Discover → Discovery settings**, toggle these genre shortcuts or enter up to six styles. Balanced and New artists reserve a search for every selected style, including when the library is empty. Familiar artists continues to use saved artists. These are search preferences, not verified genre classifications or imported Spotify listening statistics.

**Exclude Anime from discovery** starts enabled. Explicit Anime, Anisong, Anison and Japanese anime labels are checked on starting songs, search candidates and downloaded title/genre/album metadata, then rechecked before saving. Unlabelled connections can still pass. Japanese pop, non-anime soundtracks and artists who also perform anime songs are not categorically excluded. Manual search/import and saved songs remain available. The filter is reversible in settings.

Existing custom style guidance is preserved. The previous empty default adopts the four styles on upgrade; clearing it and saving in 10.1 stays cleared after restart. Existing recording choices, batch limits and discovery on/off state are preserved. No Spotify connection is required.

## 10.2.0 discovery refinement

- **Discover from this song** now anchors every query to the selected song/artist and available genre tags. General style searches are omitted for that batch, while recording choices, Anime exclusion and discovery direction still apply. Discover shows the starting song. An active batch cannot silently ignore a different requested starting point; stop it before switching.
- Excluded songs no longer seed recommendations. New song/artist exclusions stop in-flight discovery before further saves and apply to the next batch. Removing a starting song also stops its batch. Existing saved music stays available unless explicitly deleted.
- **Play unheard finds** starts saved discoveries you have not played. In **Daily Finds**, switch between **All finds**, **Not played yet** and **Liked finds**. The selection survives navigation and app reopening; the app offers a clear return to all finds when a filtered view is empty. These use recorded play counts, not an audio-completion estimate.
- Discovery settings put your genre shortcuts first. **More discovery controls** holds seed selection, batch limits and recording choices, with all previous values preserved. Save stays within reach on small screens.

The four-genre profile and existing personal package/signing identity are preserved. Discovery still uses source search and metadata; source availability and recommendation quality are not guaranteed.
