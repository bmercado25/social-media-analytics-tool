# Frontend conventions

- Call the backend through `apiClient` (`src/config/api.ts`). Don't use `fetch` directly or query Supabase from components; data goes through the API.
- No router: views are tabs driven by `activeTab` state in `src/App.tsx` (table, analytics, prompt, pending, chatbot). A new view means a new tab value and a conditional render there.
- Styling is inline `style={{...}}` objects on a GitHub-dark palette (`#0d1117` background, `#161b22`/`#21262d` surfaces, `#30363d` borders, `#c9d1d9` text, `#8b949e` muted, `#1f6feb` accent). There is no CSS framework; match the existing look.
- Function components with hooks (`React.FC<Props>`). Each feature is a single component file in `src/components/`; `DataTable.example.tsx` is an unused example.
- API responses use `response.data.success` and `response.data.data`; errors use `err.response?.data?.error?.message`.
- Chatbot output is rendered with `react-markdown` + `remark-gfm`.
- `Chatbot.tsx`, `PromptAssistant.tsx`, `VideoEmbeddingsEditor.tsx` and `PendingEmbeddings.tsx` are on the RAG pipeline's path: see "Active work" in the root `CLAUDE.md` before changing them.
