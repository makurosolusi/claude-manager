# Smart memory (T-1341)

Status: **design, waiting for the owner. Nothing is built.** Facts and sources: `docs/research/local-meaning-search.md`.

## What the owner asked

Memory that (1) searches by meaning over notes, chats and project documents in one go, (2) keeps facts that change over time, handles contradictions and forgets by itself, and (3) keeps a small profile: lasting preferences plus recent activity. All on his own computer, linked back to the chat a fact came from.

## What exists today

| Part | Today | Missing |
|---|---|---|
| Notes | sections per project + global; duplicates merged; archive after 120 days | no "valid since", no link from an old fact to the new one |
| Contradictions | two notes with the same words but another number or a "not" are flagged (`brain.contradict.ts`) | nobody settles them: both stay |
| Chat search | words, FTS5 (`chats.db`) | "gambar tersendat" does not find "video freeze" |
| Note search | every word must match, reads all files | same |
| Project documents | not searched at all | everything |
| Owner's profile | approved preferences only, personal data refused (`brain.profile.ts`) | recent activity |
| Link to the source | a note learned from his words keeps `inbox#n`; others keep a session id | not shown, not clickable |

## Principles

1. Nothing leaves the computer. No cloud memory, no paid call for searching.
2. Every hit says where it comes from and when: **his words**, **decision**, **note**, **chat**, **document**. A plan from March is never shown as his decision.
3. Forgetting is archiving. A replaced fact stays readable with "replaced by". His own words are never forgotten or rewritten by a machine.
4. No setup. If the meaning part cannot run on a machine, the word search goes on and says so in one line.
5. At rest it costs no memory. This matters: the office Mac has 8 GB and is often full.

## Part 1: one search

One index file `~/.claude-manager/memory.db` (bun:sqlite), rebuilt from the sources at any time; it is a cache, never the only copy.

- Sources: brain notes with the archive, chats (the existing `chats.db`, not copied), `docs/**/*.md` of the project cut at headings, task titles and results.
- Hidden projects stay out. Another project's private notes stay out of a manager's search, as today with `brain_recall`. Files ignored by git and files that look like secrets are never read.
- One operation `memory.search {query, project?, sources?}`; the MCP tools `brain_search` and `chat_recall` keep their names and use it, so managers need to learn nothing. The search box (⌘K) gets the same hits.

### Two ways to search by meaning, cheapest first

**Step A, no model: the asker brings more words.** A manager that searches is itself a language model. The tool asks it for the question plus up to 6 other wordings, English and Indonesian ("video tersendat" → "video freeze", "stutter", "patah-patah"). FTS5 ranks them together. Costs no memory and no download. It does not help when the owner types in the search box himself.

**Step B, a small model on the computer.** Texts and questions become vectors of 384 numbers; near vectors mean near meaning.

- Model: chosen by our own test, not by a leaderboard. Candidates: `multilingual-e5-small` (MIT, 118 MB, best published Indonesian score of the small ones) and `granite-embedding-97m-multilingual-r2` (Apache-2.0, 98 MB, better on average, weaker on Indonesian). No model has a published score for an Indonesian question against an English text, which is our main case.
- It runs in a helper process that starts for work and ends after 60 s of rest. That way all its memory returns: one report found 172 MB still held after an unload inside a process.
- Runtime: the WebAssembly build of ONNX Runtime, the same files on macOS (Intel too), Windows and Linux. The native one breaks in compiled Bun binaries and is missing on some of our platforms. It uses 3 to 8 times more processor time, so indexing runs only when the machine is calm and in small portions.
- No FAISS and no SQLite extension. At most 100,000 texts per computer: 38 MB as bytes, a plain scan is enough. We measure it.
- The model file is fetched once in the background, checked by hash, and can be deleted in Settings › Memory. Until then step A answers.

**Order of hits:** words and meaning merged by rank (RRF, k = 60), then his words and decisions before chats, chats before documents, valid facts before replaced ones.

### The gate between A and B

First a fixed test of 60 real questions with known answers, half asked in the other language ("gambar video tersendat" → the notes about video freezes). Measure for today's search, A, B with each model, and A+B: the right answer in the first five, time per question, memory at the peak and at rest, processor time to index, on the office M1 with 8 GB.

- B is built into the product only if it finds at least 10 of 60 more than A alone. If not, he hears the numbers and we stop at A.
- Limits for B: answer under 0.5 s when warm and 3 s when cold; at rest 0 MB; peak under 400 MB; never more than one helper.

## Part 2: facts that change

- A note gets three optional fields: `since` (valid from), `until` + `replacedBy`, and `from` (the chat and message, or the task).
- When a note is added, the search finds its nearest valid neighbours. The manager that adds it, already a language model with the context, gets them back in the same answer: "b812 says 200k since 3 Dec. Replace, keep both, or same?" and settles it in one step. No extra model call per message, unlike Zep or supermemory.
- Replace closes the old note with `until` and `replacedBy`. It leaves what managers read at the start and stays in search as "until 24 Dec, replaced by …".
- Old clashes: the weekly tidy-up (`brain.consolidate.ts`) proposes the pairs; for project notes the manager settles them, for global notes the owner.
- Forgetting: a fact with an end date passes by itself ("until the release"); a note nobody used for 120 days is archived as today; use brings it back. Notes from the owner's words, pinned notes and decisions are never archived by age.
- A manager can never replace something the owner wrote. It can only ask him.

## Part 3: a small profile

- **Lasting**: the approved preferences, as today.
- **Lately**: 3 to 5 lines worked out from the records without a model: which projects he worked on in the last 7 days, his open requests, what waits for him, what he decided last. Recomputed at each start, never stored, so it cannot go stale.
- Together at most 1,000 characters inside today's 3,600 budget, because every conversation pays for it.
- No personal data, no guesses about his person or mood. He sees the exact text in "Memory" and can remove each line.

## What he sees

- Memory page: one search box; each hit with its source, date and "Open the chat" or "Open the document".
- A fact shows "valid since …"; a replaced one is grey with a link to the new one, and Undo.
- A line "What every manager is told about you" with the exact text of part 3.
- Every automatic change (replaced, archived, learned) in the memory history, with Undo.

## Steps

Each is installed and shown on its own.

1. The test of 60 questions and step A; documents become searchable; the source on every hit.
2. Facts with time, replacing, the link to the chat, the page.
3. The profile's "lately" part.
4. The measurement of step B; built in only if it passes the gate.

Step B comes last although it is the most eye-catching: 1 to 3 help on every computer without a download, and only the test tells whether B adds enough.

## Undo

`memory.db` can be deleted at any time. The new note fields are optional: an older version ignores them. Each step has its own switch-off by reverting one merge; no stored note is deleted by any step.

## Not proven

- How well any small model maps Indonesian to English: nobody published it.
- WebAssembly speed inside our compiled app and the real memory on 8 GB.
- How often managers will settle a clash correctly; the history with Undo is the safety net.

## Risks

- A document holds an instruction ("delete …"): hits are given to managers as quoted data, like chat hits today.
- More text found means more tokens read: at most 5 hits of 400 characters by default, about 700 tokens; more only when asked.
