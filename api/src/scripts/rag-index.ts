/**
 * Syncs the rag_documents vector index with the library and optionally previews retrieval.
 *   npm run rag:index
 *   npm run rag:index -- --query "spongebob vehicle"
 */
import { parseArgs } from 'util';
import { formatLibraryContext } from '../services/library-context.service.js';
import { loadLibrary } from '../services/library.service.js';
import { buildRagDocuments, searchRagIndex, syncRagIndex } from '../services/rag.service.js';

const { values } = parseArgs({ options: { query: { type: 'string' } }, strict: true });

const library = await loadLibrary();
const result = await syncRagIndex(buildRagDocuments(library));
console.log(`Index synced: ${result.total} documents, ${result.embedded} embedded, ${result.deleted} deleted.`);

if (values.query) {
  const matches = await searchRagIndex(values.query, 20);
  const titles = new Map(library.videos.map((v) => [`video:${v.video_id}`, v.title]));
  const topics = new Map(library.tags.map((t) => [`pending:${t.id}`, t.topic]));
  console.log(`\nTop matches for "${values.query}" (similarity only):`);
  for (const m of matches.slice(0, 10)) {
    console.log(`  ${m.similarity.toFixed(3)}  ${titles.get(m.id) ?? `[pending] ${topics.get(m.id) ?? m.id}`}`);
  }
  const context = formatLibraryContext(library, [], matches);
  console.log(`\nSelected for "most relevant" (after performance weighting): ${context.relevantIds.join(', ')}`);
  console.log(`Context size: ${context.text.length} chars (~${Math.round(context.text.length / 4)} tokens)`);
}
