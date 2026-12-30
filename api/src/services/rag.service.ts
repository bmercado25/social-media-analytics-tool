import { createHash } from 'crypto';
import OpenAI from 'openai';
import { env } from '../config/env.js';
import { supabaseAdmin } from '../config/database.js';
import { clean, isPending, tagLines, type Library } from './library.service.js';

/** Changing the model requires matching the vector dimension in the rag_documents migration. */
export const EMBEDDING_MODEL = 'text-embedding-3-small';
const EMBED_BATCH_SIZE = 100;

const openai = new OpenAI({ apiKey: env.OPENAI_API_KEY });

export interface RagDocument {
  /** `video:<video_id>` or `pending:<video_embeddings.id>` */
  id: string;
  kind: 'video' | 'pending_script';
  video_id: string | null;
  tag_id: string | null;
  content: string;
}

export interface RagMatch {
  id: string;
  similarity: number;
}

export interface SyncResult {
  embedded: number;
  deleted: number;
  total: number;
}

export function buildRagDocuments({ videos, tags }: Library): RagDocument[] {
  const tagsByVideo = new Map(tags.filter((t) => !isPending(t.video_id)).map((t) => [t.video_id as string, t]));

  const videoDocs = videos.map((video): RagDocument => {
    const t = tagsByVideo.get(video.video_id);
    return {
      id: `video:${video.video_id}`,
      kind: 'video',
      video_id: video.video_id,
      tag_id: t?.id ?? null,
      content: [`Title: ${clean(video.title) ?? video.video_id}`, ...(t ? tagLines(t) : [])].join('\n'),
    };
  });

  const pendingDocs = tags
    .filter((t) => isPending(t.video_id) && tagLines(t).length)
    .map(
      (t): RagDocument => ({
        id: `pending:${t.id}`,
        kind: 'pending_script',
        video_id: null,
        tag_id: t.id,
        content: ['Pending script (unpublished)', ...tagLines(t)].join('\n'),
      })
    );

  return [...videoDocs, ...pendingDocs];
}

const contentHash = (content: string) =>
  createHash('sha256').update(`${EMBEDDING_MODEL}\n${content}`).digest('hex');

async function embed(texts: string[]): Promise<number[][]> {
  const response = await openai.embeddings.create({ model: EMBEDDING_MODEL, input: texts });
  return response.data.sort((a, b) => a.index - b.index).map((d) => d.embedding);
}

/**
 * Brings rag_documents in line with the library: embeds new or changed
 * documents (by content hash) and deletes documents whose source is gone.
 * A no-op apart from one small query when nothing changed.
 */
export async function syncRagIndex(docs: RagDocument[]): Promise<SyncResult> {
  const { data: existing, error } = await supabaseAdmin.from('rag_documents').select('id, content_hash');
  if (error) throw error;

  const known = new Map((existing ?? []).map((row) => [row.id as string, row.content_hash as string]));
  const changed = docs.filter((doc) => known.get(doc.id) !== contentHash(doc.content));

  for (let i = 0; i < changed.length; i += EMBED_BATCH_SIZE) {
    const batch = changed.slice(i, i + EMBED_BATCH_SIZE);
    const embeddings = await embed(batch.map((doc) => doc.content));
    const { error: upsertError } = await supabaseAdmin.from('rag_documents').upsert(
      batch.map((doc, j) => ({
        ...doc,
        content_hash: contentHash(doc.content),
        embedding: embeddings[j],
        embedding_model: EMBEDDING_MODEL,
        updated_at: new Date().toISOString(),
      }))
    );
    if (upsertError) throw upsertError;
  }

  const current = new Set(docs.map((doc) => doc.id));
  const removed = [...known.keys()].filter((id) => !current.has(id));
  if (removed.length) {
    const { error: deleteError } = await supabaseAdmin.from('rag_documents').delete().in('id', removed);
    if (deleteError) throw deleteError;
  }

  return { embedded: changed.length, deleted: removed.length, total: docs.length };
}

export async function searchRagIndex(query: string, count: number): Promise<RagMatch[]> {
  const [embedding] = await embed([query]);
  const { data, error } = await supabaseAdmin.rpc('match_rag_documents', {
    query_embedding: embedding,
    match_count: count,
  });
  if (error) throw error;
  return ((data ?? []) as Array<{ id: string; similarity: number }>).map((row) => ({
    id: row.id,
    similarity: row.similarity,
  }));
}
