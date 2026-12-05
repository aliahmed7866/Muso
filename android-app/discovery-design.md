# Discovery controls in Muso 10.0

The design uses three primary research sources, consulted 30 November 2026.

- [Mehrotra, CIKM 2021](https://research.atspotify.com/publications/algorithmic-balancing-of-familiarity-similarity-discovery-in-music-recommendations) studies balancing familiarity and discovery objectives. Muso exposes three directions rather than treating novelty as a universal goal.
- [Garcia-Gathright et al., SIGIR 2018](https://research.atspotify.com/publications/understanding-and-evaluating-user-satisfaction-with-music-discovery) connects discovery satisfaction with listeners’ goals and interactions. Muso offers explicit starting points, editable style guidance and a one-song shortcut, alongside immediate offline mixes.
- [Robinson, Brown and Schedl, ISMIR 2020](https://program.ismir2020.net/static/final_papers/311.pdf) is an exploratory study with 17 participants. Diversity preferences varied between people and with mood, including distinctions between variety within and beyond existing tastes. This supports adjustable artist familiarity and reversible exclusions. The small study does not establish that any one control improves satisfaction for everyone.

These findings inform the controls, not a claim to reproduce the papers’ recommendation systems. Muso uses existing free source search, local metadata and listening history. It does not estimate tempo, musical key, mood or embeddings from audio, nor access Spotify’s recommendations.

## Behaviour

Familiar only accepts artists already saved. New artists rejects those already in the library. Balanced combines the two with a small novelty bonus and a larger preference for artists outside the last twelve finds. Likes and play counts weight up to three distinct seed artists; recent listening means the last thirty days. Unplayed, unliked automatic finds do not become seeds, limiting self-reinforcement. Style guidance also supports a cold start without saved songs in Balanced/New artists. Queries are bounded and cached for five minutes, with at most 24 cached searches.

Each batch explicitly downloads at most its configured limit. Automatic discovery stops once today’s total finds, including manual ones, reaches the separate ceiling. Manual batches may add more. Discovery runs while the app process lives and may use mobile data. Android background execution and remote sources prevent exact-time or guaranteed daily delivery. The UI states these limits.

Candidate title filters are conservative and may reject a song whose title happens to contain a version word or miss an unlabelled version. Checks use the downloaded metadata again. Source and recording deduplication remain in place. Failure messages are retained, no-match results suggest broader settings, and saved tracks include the query’s real artist/style explanation.

Settings and cancellation are serialized with track commits. Revision and request tokens discard stale work, while transaction checks preserve newer batches. Exclusions are checked immediately before the commit. Backup format and frozen legacy fixtures are unchanged.

## Validation

Python regression coverage exercises settings persistence/validation, seed modes, short/long recordings, edition filters, exclusions, old schema initialization, source reuse, automatic/manual budgets, explanation output, late cancellation and settings races. Native-bridge DOM and responsive Chromium tests cover save/reopen, unsaved changes, cancellation, restoring exclusions, help links and narrow layouts. Android instrumentation verifies settings across Activity recreation and two hit-tested song rows above the real IME. Existing native playback/recovery, import and legacy backup tests remain required.

## 10.1 preference update

The requested four-style profile is Bedroom Pop, Art Pop, Desi Pop and Soft Rock, with Anime excluded. No listening percentages or inferred artist preferences are assigned from the genre ranking. Style guidance accepts six deduplicated entries within 150 characters. Each style gets a query before artist queries consume the nine-query budget. Source searches retain negative anime terms within their 160-character limit, but local metadata checks remain authoritative.

The Anime filter is based only on explicit title/genre/album labels, including Anisong, Anison and Japanese labels. It applies to seed selection, explicit discovery seeds, candidates, downloaded metadata and the final serialized save. Manual imports and direct search are unaffected. Settings revisions discard in-flight work when the filter changes. Prior custom styles survive; a prior empty default upgrades once while a new explicitly cleared field stays empty.

## 10.2 refinement and correctness

Song-specific batches now build queries from the selected song and artist, plus its available genre. They do not run independent queries for the user's general style profile. Status includes the seed identity; a conflicting active-batch request returns 409 instead of implying the requested seed was applied. Missing seeds do not fall back to a general batch.

Both song and artist exclusions remove eligible seeds. Feedback updates and deletion of a requested seed are serialized with discovery saves; new exclusions invalidate the context revision and stop the current batch. This prevents a late result based on an excluded seed from being committed after the opt-out. Repeated identical feedback remains idempotent.

The settings sheet places frequently used styles, Anime filtering and direction first, with optional controls inside a native details element. Daily Finds supports all/unplayed/liked subsets, filtered playback and a one-tap unheard queue, using existing play counts. Tests cover subset persistence, refreshed play counts, empty states, native playback order, seed-scoped queries, conflicting starts, opt-out races and seed deletion.
