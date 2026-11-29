# Muso 0.8 refinement decisions

The aim is immediate personal listening, a smaller phone download and continued import of existing backups. No paid API, account requirement, analytics SDK or new runtime dependency is added.

| Existing approach | Change | Reason |
| --- | --- | --- |
| Song-menu recommendation starts an online search/download batch | Offer an instant local mix first; retain an explicitly labelled online download action | Saved music can be played immediately without a network request or extra storage. Artist, genre, likes and listening history already exist locally. |
| Universal ARM64 + x86_64 APK | Separate phone and emulator flavors | The phone package no longer includes the emulator's native libraries and Python assets. |
| Fixed favourite/rediscovery collections | Keep them, and offer adjustable 15/30/60-song mixes | They remain useful direct filters; the mix adds ordering, artist variety and a reviewable queue. |
| Existing indexed in-memory search and Media3 playback | Keep them | Existing scale and background/recovery coverage is stronger than the benefit of replacing these components in this pass. |
| Portable backup ZIP | Keep its format and importer; add frozen legacy fixtures | Compatibility should be tested independently of whatever today's exporter produces. |

The mix algorithm uses weighted sampling without replacement, with local affinity and recency weights, then spaces artists when alternatives remain. It is a small deterministic-testable JavaScript module, not an audio-similarity or machine-learning model. Preview and reshuffling never start playback. The user can save the result as an ordinary playlist, so it uses the existing backup format.

## Primary sources checked, 29 November 2026

- [Android: reduce app size](https://developer.android.com/topic/performance/reduce-apk-size) describes ABI-specific native libraries and removing unused bundled content.
- [Chaquopy: smaller APKs](https://chaquo.com/chaquopy/doc/current/faq.html#how-can-i-make-my-app-smaller) explains that ordinary APK splits do little for its Python-native assets and recommends ABI-specific product flavors. This is why this change uses flavors rather than stripping files out of a built APK.
- [Chaquopy: ABI configuration](https://chaquo.com/chaquopy/doc/current/android.html#abifilters) documents the arm64-v8a and x86_64 targets.

No dependency version changes were needed. Size is measured from the actual final signed APK, not estimated from source size. The retained personal keystore signs outside GitHub; its private contents are never committed or included in build artifacts.

## Compatibility checks

- Frozen muso-portable-1 manifest includes older metadata without fingerprints, codec and bitrate fields.
- Import into a non-empty library preserves existing media, saved likes/play counts, playlist order and listening events.
- Repeated old-archive imports and re-export/import do not duplicate library records.
- The in-process Android transfer entry points accept the same fixture.
- Existing malformed-path, corruption/retry, transfer preview and Android recreation checks remain enabled.
