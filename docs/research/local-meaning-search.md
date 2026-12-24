# Local meaning search (Indonesian + English): facts

Task #542 / T-1341. All pages accessed 2026-12-25. Facts only; nothing was downloaded as a model or package, and nothing was run.

Evidence tags: **[primary]** model card, repo, paper, vendor docs; **[vendor]** a claim by the maker; **[3rd]** someone else's issue/PR; **[search]** read only as a search-result summary (weakest); **[calc]** my arithmetic or inference. Pages were read through a summarising fetch tool, so check a number at its URL before relying on it.

## 1. Embedding models (confidence: licence/size high, quality medium, memory and Indonesian-to-English low)

| Model | Licence | int8 / q4 ONNX size | Dim | Max tokens | MMTEB multilingual retrieval nDCG@10 | MIRACL Indonesian nDCG@10 |
|---|---|---|---|---|---|---|
| multilingual-e5-small | MIT | int8 118 MB, q4 399 MB | 384 | 512 | 50.9 | 50.7 |
| paraphrase-multilingual-MiniLM-L12-v2 | Apache-2.0 | int8 118 MB, q4 399 MB | 384 | 128 | not found | not found |
| granite-embedding-97m-multilingual-r2 | Apache-2.0 | quint8 (avx2) 98 MB | 384 | 32,768 | 60.3 (older card: 59.6) | 45.98 |
| bekko-embedding-v1-a8m / a25m (2026) | MIT (a8m tag; a25m not checked) | 124 MiB / 190 MiB | 384 (MRL 256/128/64) | 8192 | 56.2 / 57.5 | not found |
| EmbeddingGemma-300m | Gemma Terms of Use | q4 197 MB, q4f16 175 MB, int8 309 MB | 768 (MRL 512/256/128) | 2048 | 62.5 | not found |
| EmbeddingGemma 2 (Oct 2026) | Apache 2.0 [vendor] | text part q4 174 MB, q4f16 157 MB, int8 314 MB | 768 (MRL 512/256/128) | 8192 (in training) | not found (see notes) | not found |
| snowflake-arctic-embed-m-v2.0 | Apache-2.0 | int8 311 MB, q4 844 MB | 768 (MRL 256) | 8192 (as evaluated) | not found (other suite) | not found |
| bge-m3 (large reference) | MIT | int8 568 MB | 1024 | 8192 | not found | 56.1 (dense) |

Sources per row:
- e5-small: licence https://huggingface.co/api/models/intfloat/multilingual-e5-small ; sizes https://huggingface.co/Xenova/multilingual-e5-small/tree/main/onnx ; MMTEB/dim/tokens https://arxiv.org/html/2607.25180v1 ; MIRACL https://arxiv.org/html/2402.05672v1
- MiniLM: https://huggingface.co/sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2 ; sizes https://huggingface.co/Xenova/paraphrase-multilingual-MiniLM-L12-v2/tree/main/onnx
- granite: https://huggingface.co/ibm-granite/granite-embedding-97m-multilingual-r2 ; sizes https://huggingface.co/ibm-granite/granite-embedding-97m-multilingual-r2/tree/main/onnx ; MMTEB 60.3 https://arxiv.org/html/2607.25180v1 ; MIRACL https://arxiv.org/html/2605.13521v1
- bekko (all from its own author) [vendor]: https://arxiv.org/html/2607.25180v1 ; licence https://huggingface.co/api/models/hotchpotch/bekko-embedding-v1-a8m
- EmbeddingGemma: https://gemma.ai/models/embeddinggemma/model-card-v1/ ; sizes https://huggingface.co/onnx-community/embeddinggemma-300m-ONNX/tree/main/onnx ; terms https://gemma.ai/resources/terms/
- EmbeddingGemma 2: https://arxiv.org/html/2610.37364v2 ; https://blog.google/innovation-and-ai/technology/developers-tools/embeddinggemma-2/ ; sizes https://huggingface.co/api/models/onnx-community/embeddinggemma-2-ONNX/tree/main/onnx
- arctic-m-v2: https://huggingface.co/Snowflake/snowflake-arctic-embed-m-v2.0 ; sizes https://huggingface.co/api/models/Snowflake/snowflake-arctic-embed-m-v2.0/tree/main/onnx ; dim/quality https://arxiv.org/html/2412.04506v2
- bge-m3: https://huggingface.co/api/models/BAAI/bge-m3 ; sizes https://huggingface.co/Xenova/bge-m3/tree/main/onnx ; MIRACL https://arxiv.org/html/2402.03216 ; dim https://arxiv.org/html/2412.04506v2

Notes on quality:
- The MIRACL numbers come from three different papers; setups may differ. In particular granite's average is above e5-small's but its Indonesian figure is below. Do not choose on the average alone.
- MIRACL is Indonesian query against Indonesian text. It says nothing about Indonesian query to English note. **Indonesian-to-English (cross-lingual) scores: not found for any model.** This needs our own test set.
- EmbeddingGemma 2, MMTEB multilingual mean over all task types (not only retrieval) [vendor]: EG2 61.36, EG1 61.15, Qwen3-Embed-0.6B 64.34. https://arxiv.org/html/2610.37364v2
- EmbeddingGemma MRL cost, same metric: 768d 61.15, 512d 60.71, 256d 59.68, 128d 58.23; Q4_0 QAT 60.62 [vendor]. https://gemma.ai/models/embeddinggemma/model-card-v1/
- arctic-m-v2 on its own suite [vendor]: MTEB-R 0.554 at 768d, 0.549 at 256d; e5-base 0.489, bge-m3 0.488. https://arxiv.org/html/2412.04506v2
- Prompts matter: EmbeddingGemma needs separate query and document prefixes (model card above).
- Gemma Terms (EG1): redistribution allowed, but we must pass on the use restrictions, ship the agreement and a Notice file. https://gemma.ai/resources/terms/

Memory while running (no common benchmark; not comparable):

| Model | Number | Who / on what |
|---|---|---|
| e5-small int8 | peak 351 MiB private; **172 MiB still held after unload** (fp32 peak about 1,092 MiB) | [3rd] .NET ONNX Runtime 1.32, hardware not named: https://github.com/Dattrong0512/kanban-shift/pull/3 |
| EmbeddingGemma quantized | under 200 MB | [vendor] hardware not named: https://developers.googleblog.com/en/introducing-embeddinggemma/ |
| EmbeddingGemma (precision not stated) | 578 MB | [vendor] method not described: https://arxiv.org/html/2509.20354v3 |
| EmbeddingGemma 2 text, quantized | about 191 MB peak | [vendor] Pixel 11 Pro: https://arxiv.org/html/2610.37364v2 |
| all others | not found | |

## 2. Apple NLContextualEmbedding (confidence: availability high, the rest low)

- macOS 14.0+, iOS 17+. **Not on macOS 13.** [primary] https://developer.apple.com/documentation/naturallanguage/nlcontextualembedding
- 27 languages in three models (Latin, Cyrillic, CJK); BERT-type; assets downloaded on demand (`hasAvailableAssets`, `requestAssets`, `load`, `unload`). [primary] https://developer.apple.com/videos/play/wwdc2023/10042/
- Indonesian is in the Latin-script model. [search] https://pkg.go.dev/github.com/deploymenttheory/go-bindings-macosplatform/bindings/frameworks/naturallanguage ; [3rd] https://github.com/turantekin/Parrot/pull/63
- It returns token vectors; the caller must pool them. Input limit seen: 256 tokens, the rest is dropped. [3rd] Parrot PR above.
- **Dimension: not found** (read the `dimension` property at run time).
- Command line: the Parrot PR indexes through CLI flags of its signed app binary and saw one model download in 11 s. A bare, separate Swift helper: not found.
- Retrieval quality: **no benchmark found.** One app's own test [3rd], embedding only, top-1: Japanese 1/4 to 5/5, Spanish 5/14 to 10/14, English 0/2 to 1/6 of 30 (versus what they had before); "Russian and the English-question-to-Turkish case did not improve". In the hybrid pipeline with a reranker-like step, English question to Turkish document went from 3/10 to 10/10. Small and mixed; Indonesian not measured. https://github.com/turantekin/Parrot/pull/63

## 3. Runtimes from Bun and compiled binaries (confidence: medium)

| Runtime | Size (npm unpacked) | Platforms | Compiled Bun binary | musl |
|---|---|---|---|---|
| onnxruntime-node 1.31.1 (MIT) | 307.6 MB (all platforms together) | Win x64/arm64, Linux x64/arm64, macOS x64/arm64 per README (see conflict) | broken without work-arounds | no [search] |
| onnxruntime-web 1.31.1 (MIT), WASM | 150.6 MB | anywhere WASM runs | works if .wasm/.mjs are real files beside the binary [3rd] | yes [3rd] |
| @huggingface/transformers 4.3.2 | 10 MB plus deps | follows the two above | same as the chosen backend | WASM only |
| node-llama-cpp | not found | macOS, Linux, Windows prebuilt; else builds with cmake | needs work-arounds | not found |
| llama.cpp server child process | not found (release asset list did not load) | not verified | separate executable, so no addon loading [calc] | not found |
| fastembed-js | not found | ONNX Runtime | not found | not found |

- Bun does not extract a `.node` addon's sibling shared libraries: issue open, seen on 1.4.2 macOS arm64 and 1.4.3 Linux x64. https://github.com/oven-sh/bun/issues/44063 ; older, same problem with onnxruntime, open: https://github.com/oven-sh/bun/issues/15374
- A plain compiled onnxruntime-node binary needed `libonnxruntime.1.dylib` copied into `$TMPDIR`. Idle RSS 33 MB with the addon vs 11 MB without; with `--aot` 121 MB (two identical 45 MB dylibs). Reporter's Apple Silicon, macOS 26, Bun 1.5.0. https://github.com/oven-sh/bun/issues/51355
- One project [3rd]: since Bun 1.3.4 a compiled binary does not resolve `--external` packages at all; they fell back to onnxruntime-web, shipped its files beside the binary (workers cannot load them from Bun's virtual filesystem), Bun 1.4.2. Outputs matched native to about 1e-6; WASM used about 3-8x more CPU. https://github.com/Spencerx/mStream/pull/168
- musl: onnxruntime-node binaries are glibc-linked; gcompat is unreliable. [search] https://github.com/aligndottech/align-cli/issues/720 ; https://github.com/dkmaker/hass-claude-code/issues/10
- **Conflict, check before choosing (macOS x64):** the README lists macOS x64 CPU support https://raw.githubusercontent.com/microsoft/onnxruntime/main/js/node/README.md , but community reports say no Intel Mac builds since 1.23.2 [search] https://github.com/this-rs/project-orchestrator/pull/823 , and the mStream PR says the native addon lacks Intel Mac binaries. Microsoft's release notes were not read.
- transformers.js 4.3.2 depends on onnxruntime-node 1.30.0, a dev build of onnxruntime-web, and `sharp` (another native addon). https://registry.npmjs.org/@huggingface/transformers/latest . v4 states WebGPU support in Node, Bun, Deno [search] https://huggingface.co/blog/transformersjs-v4
- Sizes: https://registry.npmjs.org/onnxruntime-node/latest ; https://registry.npmjs.org/onnxruntime-web/latest
- node-llama-cpp prebuilt and fallback: https://node-llama-cpp.withcat.ai/guide/ . Compiled Bun 1.4.2, macOS arm64 [search]: needs `--compile-autoload-package-json` and loading from an absolute path beside the executable. https://github.com/masseater/msa/issues/171
- fastembed-js: repo archived 2026-09-24, points to qdrant-labs/fastembed-js; its only multilingual model listed is e5-large. https://github.com/Anush008/fastembed-js
- Memory release: the only measurement found (section 1) kept 172 MiB after unload, in .NET. Running the model in a short-lived child process would return all of it on exit [calc, not measured].

## 4. Vector index at 100,000 x 384 (confidence: medium-high that brute force is enough)

- Sizes [calc]: float32 = 153.6 MB; int8 = 38.4 MB; binary = 4.8 MB.
- sqlite-vec author's test, 100k vectors stored on disk: float at 1024, 768, **384** and 192 dims all under 75 ms per query; 3072d 214 ms; binary 3072d about 11 ms. Hardware not named. https://alexgarcia.xyz/blog/2024/sqlite-vec-stable-release/index.html
- Same author, Mac M1 mini 8 GB, brute force k=20, 1M x 128d: faiss 10 ms, sqlite-vec static 17 ms, sqlite-vec vec0 33 ms, numpy 136 ms. (Same URL.) 100k x 384 is under a third of that number of values [calc].
- HNSW against brute force at exactly this size: **not found**. JS or WASM scan timings over int8/binary BLOBs: **not found** (measure it).
- sqlite-vec state: npm 0.1.9, MIT or Apache-2.0, **pre-v1, "expect breaking changes"**; int8 and binary vectors. Prebuilt: linux x64/arm64, darwin x64/arm64, windows x64 (no windows arm64 or separate musl package listed). https://registry.npmjs.org/sqlite-vec/latest ; https://github.com/asg017/sqlite-vec (the repo also holds IVF/DiskANN source files; their status was not stated).
- `bun:sqlite`: on macOS, Apple's SQLite cannot load extensions, so `Database.setCustomSQLite(path)` with a vanilla `libsqlite3.dylib` is needed before the first Database (we would have to ship it [calc]). On Linux and Windows SQLite is linked statically and the call does nothing. https://bun.com/docs/runtime/sqlite
- Loading sqlite-vec from inside a compiled binary: not found.
- Alternative: int8/binary BLOBs scanned in JS/WASM needs no extension. Effect of int8 on quality for these models: only EmbeddingGemma's model-quantisation figures were found (section 1), which are about weights, not stored vectors.

## 5. Hybrid ranking (confidence: medium)

- RRF score = sum of 1/(k + rank); usual k = 60. Bruch et al. keep 60 as the zero-shot default but find it not optimal and results sensitive to it. https://arxiv.org/html/2210.11934v2
- Same paper, NDCG (cut 100; FiQA 1000):

| Dataset | BM25 | Dense | RRF k=60 | Convex combination (alpha 0.8) |
|---|---|---|---|---|
| SciFact | 0.698 | 0.681 | 0.730 | 0.753 |
| NFCorpus | 0.268 | 0.296 | 0.312 | 0.327 |
| FiQA | 0.315 | 0.467 | 0.464 | 0.496 |

- So: RRF beats both on SciFact and NFCorpus, but **not on FiQA** (0.464 vs dense 0.467). Convex score combination beat RRF on all three (authors: p < 0.01).
- These are English sets. Evidence for cross-lingual hybrid: not found. BM25/FTS5 cannot match an Indonesian query to English words except shared names and terms [calc], so there the vector side carries the result.

## 6. Memory products (confidence: medium for mechanics, low for any benchmark number)

**Zep / Graphiti.** Stores a temporal knowledge graph (episodes, entities, fact edges). Each edge has valid_at / invalid_at (true in the world) and created_at / expired_at (known to the system). A contradicted edge is not deleted: an LLM finds the clash and sets invalid_at. LLM calls on every new episode, several steps (entity extraction and resolution, fact extraction and dedup, dates, invalidation); search uses none. https://arxiv.org/html/2501.13956v1

**Mem0.** Paper version: LLM extracts facts, then a second pass picks ADD / UPDATE / DELETE / NOOP. The April 2026 algorithm is one LLM call per add that **only adds**; old and new facts are both kept, plus an entity lookup layer. https://mem0.ai/blog/mem0-the-token-efficient-memory-algorithm ; graph memory removed from the open-source SDK [search] https://past.dev/blog/mem0-vs-zep

**supermemory.** Stores documents, chunks, extracted memories in a graph, and a profile (static and dynamic parts). Updates/extends/derived facts are linked; a background "dreaming" pass merges them. Its "custom learning model" decides what to forget; criteria and call frequency not stated. https://supermemory.ai/docs/concepts/how-it-works ; "auto-forgets expired info" [vendor] https://github.com/supermemoryai/supermemory

**Letta.** Editable memory blocks always in the prompt; the agent (an LLM) rewrites them with tools, inside normal agent steps. Old messages stay retrievable after compaction. No stated expiry rule. Archival memory and sleep-time agents were not covered by the page read. https://docs.letta.com/guides/agents/memory

Criticism of benchmark claims:
- Zep (a competitor, self-interested) says Mem0 set Zep up wrongly; corrected Zep 75.14% vs Mem0 Graph 68.44% on LoCoMo; LoCoMo is short (16k-26k tokens, full context about 73% beats Mem0's about 68%) and does not test knowledge updates. https://www.getzep.com/blog/lies-damn-lies-statistics-is-mem0-really-sota-in-agent-memory/
- Mem0 is reported to have answered that Zep's own earlier figure was inflated (58.44% after correction). [search] https://atlan.com/know/zep-vs-mem0/ (attribution not verified against a primary page).
- Letta: an agent with plain file tools scored 74.0% on LoCoMo, above Mem0's reported 68.5%. [search] https://past.dev/blog/mem0-vs-zep and related results; Letta's own post not read.
- Mem0's current 92.5 LoCoMo / 94.4 LongMemEval are its own, on its platform. [vendor] Mem0 blog above.
- supermemory's "#1" claims are its own; its 95% is Recall@15, not answer accuracy. [vendor] https://supermemory.ai/research/longmembench/ [search]. No independent replication found.
- Zep's DMR 94.8% vs 93.4% and LongMemEval gains are self-reported. https://arxiv.org/abs/2501.13956

## Not found (summary)

1. Indonesian-to-English retrieval scores for any model.
2. Indonesian scores for MiniLM, EmbeddingGemma 1/2, bekko, arctic-m-v2.
3. Run-time memory for most models, on a desktop CPU.
4. NLContextualEmbedding dimension, retrieval benchmark, bare command-line helper use.
5. llama.cpp server binary sizes and platform list; node-llama-cpp musl support and size.
6. HNSW vs brute force at 100k x 384; JS/WASM scan timings.
7. Official Microsoft statement on macOS x64 builds after onnxruntime 1.23.2.
