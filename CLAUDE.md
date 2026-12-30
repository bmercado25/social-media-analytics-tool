# CLAUDE.md

Guidance for working in this repo. `api/CLAUDE.md` and `frontend/CLAUDE.md` hold workspace-specific conventions.

## What this is

An internal tool for a YouTube Shorts channel about a Roblox "ridiculous vehicles" game, made in a first-person "brainrot" style. It syncs the channel's Shorts from the YouTube Data API into Supabase, lets the creator hand-tag each video's creative attributes and script, and feeds that library to an LLM to generate new hooks and scripts.

Known mismatch: the LLM prompts (`SYSTEM_PROMPT`, `META_PROMPT`) still describe "a SaaS product". Don't treat that as the channel's real niche.

npm workspaces monorepo:

- `api/`: Express + TypeScript (ESM, run with `tsx`). Port 3001.
- `frontend/`: React 18 + Vite + TypeScript. Port 5173.

## Active work: RAG pipeline (owned by the user)

The user is building a RAG pipeline for the chatbot. Treat this area as in flux:

- Do not design, scaffold or "prepare for" RAG (vector stores, embedding generation, retrievers, chunking) unless explicitly asked.
- Do not refactor the chat/LLM path (`api/src/controllers/chat.controller.ts`, `frontend/src/components/Chatbot.tsx`, `frontend/src/components/PromptAssistant.tsx`) or the `video_embeddings` data model as a side effect of other work. Ask first.
- Keep the `/api/chat` contract stable: request `{ message, videoIds, history }`, response `{ success, data: { message, usage } }`.
- If a task seems to need retrieval or semantic search, say so and ask how it should fit the pipeline.

Library size (Dec 2026): 54 videos, 32 with scripts (about 100 words each), 2 pending scripts. Views median is about 1.2k with one outlier at about 14.6k. The whole library fits in a single prompt.

Pipeline decisions (update as they are made):

- Vector store: _TBD_
- Content to retrieve over: _TBD_
- Embedding model: _TBD_
- Where retrieval plugs in: _TBD_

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

There are no migrations or schema files in the repo; the schema lives only in Supabase. The README's `analytics` table section is outdated. If a change needs new tables or columns, give the user the SQL rather than assuming it exists.

| Table | Purpose |
|---|---|
| `youtube_videos` | One row per Short, upserted by `POST /api/youtube/retrieve` (metrics, `engagement_rate`, `views_per_day`, sync timestamps) |
| `youtube_video_stats` | Historical metric snapshots, archived each time a video is re-synced (over 1,000 rows, so paginate past Supabase's default limit) |
| `video_embeddings` | Hand-tagged creative attributes and script per video |
| `chat_sessions` | Saved chatbot conversations (`title`, `history` JSON) |
| `whiteboard_ideas` | Sticky notes for the Pending Scripts whiteboard |
| `test_table` | Leftover scaffold used by `/api/analytics` and `/api/test-connection` |

`video_embeddings` is misleadingly named: it contains **no vectors**. Columns are `topic`, `format`, `poc`, `hook`, `style`, `gimmick`, `end_cta`, `script`, `embedding_text`. Values are free text and sparsely filled (`poc` and `embedding_text` are empty everywhere). A row with `video_id = null` is a **pending script** for an unpublished video; older pending rows may use a `PENDING_...` placeholder `video_id` instead. Don't rename the table or its columns.

## How the LLM features work today

- **Chatbot** (`POST /api/chat`): fetches the user-selected videos and their `video_embeddings` rows, appends them as JSON to `SYSTEM_PROMPT`, and makes one `gpt-4o-mini` call. No tools, no retrieval, no streaming.
- **Prompt Assistant** (frontend only): builds a copy-paste prompt from `META_PROMPT` plus selected video JSON for use in an external LLM.
- `SYSTEM_PROMPT` (`chat.controller.ts`) and `META_PROMPT` (`PromptAssistant.tsx`) are near-duplicates. If you change one, ask whether the other should change too.

## Known issues (pre-existing baseline)

- `npm run type-check`, API: `src/services/youtube.service.ts` TS7022 (`response` implicitly `any` in the pagination loop). This also breaks `npm run build`.
- `npm run type-check`, frontend: 15 errors. These include missing Vite client types (no `src/vite-env.d.ts`, so `import.meta.env` doesn't type-check), unused variables, a duplicate `margin` key in `VideoDetailView.tsx`, duplicate `video_id` in `VideoEmbeddingsEditor.tsx`, and a `string | boolean` return in `PendingEmbeddings.tsx`.
- The full prompt is logged with `console.log` on every chat request.
