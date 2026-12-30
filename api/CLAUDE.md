# API conventions

- ESM: relative imports need the `.js` extension (`import { env } from '../config/env.js'`).
- Read config from `env` (`src/config/env.ts`). New env vars must be added to the zod schema there; a missing required var crashes startup.
- Server-side DB access uses `supabaseAdmin` (service role, bypasses RLS), not `supabase`.
- Layout: `src/routes/*` → `src/controllers/*`. Controllers query Supabase directly. Services: `youtube.service.ts` (YouTube API client); for the chatbot, `library.service.ts` (loads videos and tags, shared formatting helpers), `rag.service.ts` (embeddings, `rag_documents` sync, vector search) and `library-context.service.ts` (prompt digest; `formatLibraryContext` is pure and DB-free). One-off scripts live in `src/scripts/`. New routes: add a router, a controller, and mount it in `src/index.ts`.
- Controllers are `async (req, res, next): Promise<void>`, validate inputs inline, and pass unexpected errors to `next(error)`.
- Response envelope:

```ts
res.json({ success: true, data });
res.status(400).json({ success: false, error: { message: 'video_id is required' } });
```

- `.single()` returns error code `PGRST116` when no row matches. Treat that as "not found", not a failure:

```ts
if (error && error.code !== 'PGRST116' && !error.message?.includes('No rows')) throw error;
```

- The channel ID is hardcoded as `CHANNEL_ID` in `src/controllers/youtube.controller.ts`.
- `src/controllers/chat.controller.ts`, `src/services/{library,rag,library-context}.service.ts` and `src/controllers/video-embeddings.controller.ts` are on the RAG pipeline's path: see "Active work" in the root `CLAUDE.md` before changing them.
