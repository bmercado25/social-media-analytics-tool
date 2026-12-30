# CLAUDE.md

Guidance for working in this repo. `api/CLAUDE.md` and `frontend/CLAUDE.md` hold workspace-specific conventions.

## What this is

An internal tool for PolyMedium's YouTube Shorts channel. PolyMedium is a SaaS tool that turns images into game-ready 3D assets; the channel markets it through entertainment-first Roblox Shorts in a first-person "brainrot" style (mostly a "ridiculous vehicles" game where each vehicle is generated with PolyMedium). The tool syncs the channel's Shorts from the YouTube Data API into Supabase, lets the creator hand-tag each video's creative attributes and script, and feeds that library to an LLM to generate new hooks and scripts.

npm workspaces monorepo:

- `api/`: Express + TypeScript (ESM, run with `tsx`). Port 3001.
- `frontend/`: React 18 + Vite + TypeScript. Port 5173.

## Active work: RAG pipeline (owned by the user)

The user is building a RAG pipeline for the chatbot. Treat this area as in flux:

- Do not design, scaffold or "prepare for" RAG (vector stores, embedding generation, retrievers, chunking) unless explicitly asked.
- Do not refactor the chat/LLM path (`api/src/controllers/chat.controller.ts`, `frontend/src/components/Chatbot.tsx`) or the `video_embeddings` data model as a side effect of other work. Ask first.
- Keep the `/api/chat` contract stable: request `{ message, videoIds, history }`, response `{ success, data: { message, usage } }`.
- If a task seems to need retrieval or semantic search, say so and ask how it should fit the pipeline.

Library size (Dec 2026): 54 published videos, 30 with scripts (about 100 words each), plus 2 pending scripts. Views median is about 1.2k with one outlier at about 14.6k. The whole library fits in a single prompt.

Current stage: **Phase 2, vector retrieval with full-library fallback.**

How a chat request builds context (`buildLibraryContext()` in `api/src/services/library-context.service.ts`):

1. `loadLibrary()` (`library.service.ts`) reads `youtube_videos` and `video_embeddings`.
2. `syncRagIndex()` (`rag.service.ts`) re-embeds only documents whose content hash changed and deletes documents whose source is gone, so tag edits in the UI are picked up without a manual re-index.
3. `searchRagIndex()` embeds the query (the current message plus the previous user turn) and calls the `match_rag_documents` RPC for the 20 nearest documents.
4. `formatLibraryContext()` ranks candidates by `similarity × (0.75 + 0.25 × views percentile)` and renders these sections:
   - the top 3 scripted performers, in full
   - pinned videos, in full
   - the 6 most relevant videos or pending scripts, in full
   - every other video as one line (title, × median, hook)
   - other pending scripts as one line each
5. If any retrieval step throws (for example, the migration hasn't been run or OpenAI is down), it logs a warning and falls back to the Phase 1 layout: the whole library, with the top 5 performers in full.

Shared rules: views are relative to the channel median; videos under 3 days old are excluded from the median and labeled "too new to judge"; an empty `hook` falls back to the script's first line. Tuning constants sit at the top of `library-context.service.ts`.

Pipeline decisions:

- Vector store: pgvector in Supabase, table `rag_documents` (migration: `supabase/migrations/20261229000000_rag_documents.sql`).
- Content: one document per published video (title + tags + full script) and one per pending script. Document ids are `video:<video_id>` / `pending:<video_embeddings.id>`.
- Embedding model: `text-embedding-3-small` (1536 dims). Changing it means changing the vector dimension in the migration; content hashes include the model name, so everything re-embeds automatically.
- Where retrieval plugs in: `buildLibraryContext()`, called from `chat.controller.ts`.
- `npm run rag:index --workspace=api [-- --query "..."]` syncs the index manually and previews retrieval for a query.

## Commands

```bash
npm run install:all   # install everything
npm run dev           # api + frontend together
npm run type-check    # tsc --noEmit for api, then frontend
npm run build         # tsc build for both
```

There is no test runner, linter or CI. `npm run type-check` is the only automated check, and it does **not** pass on a clean checkout (see Known issues). Compare against that baseline: don't introduce new errors, and don't fix unrelated existing ones unless asked.

Never read, print or commit `.env` files (blocked in `.claude/settings.json`). The API validates its env at startup in `api/src/config/env.ts` (required: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `YOUTUBE_API_KEY`, `OPENAI_API_KEY`; optional `PORT`). The frontend uses `VITE_API_URL`, `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`.

## Data model (Supabase)

Most of the schema lives only in Supabase; the only migration in the repo is `supabase/migrations/20261229000000_rag_documents.sql` (already applied; migrations are run by hand in the Supabase SQL editor). The README's `analytics` table section is outdated. If a change needs new tables or columns, add a new migration file and tell the user to run it rather than assuming it exists.

| Table | Purpose |
|---|---|
| `youtube_videos` | One row per Short, upserted by `POST /api/youtube/retrieve` (metrics, `engagement_rate`, `views_per_day`, sync timestamps) |
| `youtube_video_stats` | Historical metric snapshots, archived each time a video is re-synced (over 1,000 rows, so paginate past Supabase's default limit) |
| `video_embeddings` | Hand-tagged creative attributes and script per video |
| `chat_sessions` | Saved chatbot conversations (`title`, `history` JSON) |
| `whiteboard_ideas` | Sticky notes for the Pending Scripts whiteboard |
| `test_table` | Leftover scaffold used by `/api/analytics` and `/api/test-connection` |
| `rag_documents` | Chatbot vector index (pgvector), written only by `rag.service.ts`; RLS on with no policies, so only the service role can access it |

`video_embeddings` is misleadingly named: it contains **no vectors**. Columns are `topic`, `format`, `poc`, `hook`, `style`, `gimmick`, `end_cta`, `script`, `embedding_text`. Values are free text and sparsely filled (`poc` and `embedding_text` are empty everywhere). A row with `video_id = null` is a **pending script** for an unpublished video; older pending rows may use a `PENDING_...` placeholder `video_id` instead. Don't rename the table or its columns.

## How the LLM features work today

- **Chatbot** (`POST /api/chat`): appends the library digest (see "Active work") to `SYSTEM_PROMPT` and makes one `gpt-6.2-sol` call (`CHAT_MODEL` in `chat.controller.ts`, `reasoning_effort: 'medium'`). This model rejects `max_tokens` (use `max_completion_tokens`, which also counts reasoning tokens) and any `temperature` other than the default. The "Powered by" label in `Chatbot.tsx` is hardcoded; update it with the model. Each request logs one `[chat]` summary line (model, context mode, retrieved ids, token usage) instead of the full prompt. In the UI, selected videos are "pinned" (prioritized), not the only context. `SYSTEM_PROMPT` describes PolyMedium, the channel voice, how to weight the ranked library, and separate rules for creative vs analytical requests. No tools, no streaming.
- The chatbot is the only LLM feature. The old Prompt Assistant tab (copy-paste prompt builder) was removed in Dec 2026; it's in git history if ever needed.

## Known issues (pre-existing baseline)

- `npm run type-check`, API: `src/services/youtube.service.ts` TS7022 (`response` implicitly `any` in the pagination loop). This also breaks `npm run build`.
- `npm run type-check`, frontend: 14 errors (the root script stops at the API error first; run `npx tsc --noEmit` in `frontend/` to see them). These include missing Vite client types (no `src/vite-env.d.ts`, so `import.meta.env` doesn't type-check), unused variables, a duplicate `margin` key in `VideoDetailView.tsx`, duplicate `video_id` in `VideoEmbeddingsEditor.tsx`, and a `string | boolean` return in `PendingEmbeddings.tsx`.
