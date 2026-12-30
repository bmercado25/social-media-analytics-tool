import {
  clean,
  hookOf,
  isPending,
  loadLibrary,
  tagLines,
  type Library,
  type LibraryTags,
  type LibraryVideo,
} from './library.service.js';
import { buildRagDocuments, searchRagIndex, syncRagIndex, type RagMatch } from './rag.service.js';

export interface LibraryContext {
  text: string;
  /** `retrieval` when vector search ran; `full` is the whole-library fallback. */
  mode: 'retrieval' | 'full';
  videoCount: number;
  scriptCount: number;
  /** Document ids placed in the "most relevant" section, best first. */
  relevantIds: string[];
}

/** Videos younger than this haven't accumulated enough views to compare. */
const MIN_AGE_DAYS = 3;
const FULL_MODE_TOP_PERFORMERS = 5;
const RETRIEVAL_TOP_PERFORMERS = 3;
const RELEVANT_COUNT = 6;
const CANDIDATE_COUNT = 20;
/** Share of the ranking score that comes from performance rather than similarity. */
const PERFORMANCE_WEIGHT = 0.25;
const DAY_MS = 24 * 60 * 60 * 1000;

interface Entry {
  docId: string;
  video: LibraryVideo;
  tags: LibraryTags | null;
  views: number;
  ageDays: number | null;
  matured: boolean;
  /** Views percentile among matured videos, 0..1; 0.5 when too new to judge. */
  performance: number;
  pinned: boolean;
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function buildEntries({ videos, tags }: Library, pinnedIds: string[], now: number) {
  const pinned = new Set(pinnedIds);
  const tagsByVideo = new Map(tags.filter((t) => !isPending(t.video_id)).map((t) => [t.video_id as string, t]));

  const entries: Entry[] = videos
    .map((video) => {
      const published = video.published_at ? Date.parse(video.published_at) : NaN;
      const ageDays = Number.isNaN(published) ? null : Math.max(0, Math.floor((now - published) / DAY_MS));
      return {
        docId: `video:${video.video_id}`,
        video,
        tags: tagsByVideo.get(video.video_id) ?? null,
        views: video.view_count ?? 0,
        ageDays,
        matured: ageDays === null || ageDays >= MIN_AGE_DAYS,
        performance: 0.5,
        pinned: pinned.has(video.video_id),
      };
    })
    .sort((a, b) => b.views - a.views);

  const maturedViews = entries.filter((e) => e.matured).map((e) => e.views);
  for (const e of entries) {
    if (!e.matured || maturedViews.length < 2) continue;
    e.performance = maturedViews.filter((v) => v < e.views).length / (maturedViews.length - 1);
  }

  const pending = tags.filter((t) => isPending(t.video_id) && tagLines(t).length);
  return { entries, pending, channelMedian: median(maturedViews), maturedCount: maturedViews.length };
}

function headline(entry: Entry, channelMedian: number): string {
  const { video, views, ageDays, matured, pinned } = entry;
  const parts = [`${views.toLocaleString('en-US')} views`];
  if (!matured) parts.push('too new to judge');
  else if (channelMedian > 0) parts.push(`${(views / channelMedian).toFixed(1)}× median`);
  if (video.engagement_rate) parts.push(`${(video.engagement_rate * 100).toFixed(1)}% engagement`);
  if (ageDays !== null) parts.push(`${ageDays} days old`);
  return `"${clean(video.title) ?? video.video_id}" — ${parts.join(' · ')}${pinned ? ' [PINNED]' : ''}`;
}

const hasScript = (e: Entry) => Boolean(clean(e.tags?.script));

/**
 * Renders the channel library as prompt context. With `matches` (vector search
 * results) it shows top performers, pinned and most-relevant videos in full and
 * everything else as one-liners; without, it falls back to the whole library.
 */
export function formatLibraryContext(
  library: Library,
  pinnedIds: string[],
  matches?: RagMatch[],
  now = Date.now()
): LibraryContext {
  const { entries, pending, channelMedian, maturedCount } = buildEntries(library, pinnedIds, now);
  const scriptCount = entries.filter(hasScript).length;

  const full = (e: Entry, i: number) =>
    [`[${i + 1}] ${headline(e, channelMedian)}`, ...(e.tags ? tagLines(e.tags) : [])].join('\n');
  const oneLine = (e: Entry) => {
    const hook = hookOf(e.tags);
    return `- ${headline(e, channelMedian)}${hook ? ` | Hook: ${hook}` : ''}`;
  };
  const pendingOneLine = (t: LibraryTags) => {
    const hook = hookOf(t);
    return `- ${clean(t.topic) ?? 'Untitled'}${hook ? ` | Hook: ${hook}` : ''}`;
  };

  const sections = [
    `CHANNEL LIBRARY\nChannel median: ${Math.round(channelMedian).toLocaleString('en-US')} views across ${maturedCount} published videos older than ${MIN_AGE_DAYS} days. "× median" = views ÷ channel median.`,
  ];
  const section = (title: string, body: string[], separator = '\n\n') => {
    if (body.length) sections.push(`== ${title} ==\n\n${body.join(separator)}`);
  };

  if (!matches) {
    const top = entries.filter((e) => hasScript(e) && e.matured).slice(0, FULL_MODE_TOP_PERFORMERS);
    const topSet = new Set(top);
    const tagged = entries.filter((e) => !topSet.has(e) && e.tags && tagLines(e.tags).length);
    const taggedSet = new Set(tagged);
    section('TOP PERFORMERS (full scripts, study these closely)', top.map(full));
    section('REST OF THE TAGGED LIBRARY (ranked by views)', tagged.map(full));
    section(
      'VIDEOS WITHOUT TAGS OR SCRIPTS (titles and performance only)',
      entries.filter((e) => !topSet.has(e) && !taggedSet.has(e)).map(oneLine),
      '\n'
    );
    section('PENDING SCRIPTS (unpublished, no performance data)', pending.map((t) => tagLines(t).join('\n')));
    return { text: sections.join('\n\n'), mode: 'full', videoCount: entries.length, scriptCount, relevantIds: [] };
  }

  const shown = new Set<string>();
  const top = entries.filter((e) => hasScript(e) && e.matured).slice(0, RETRIEVAL_TOP_PERFORMERS);
  top.forEach((e) => shown.add(e.docId));
  const pinned = entries.filter((e) => e.pinned && !shown.has(e.docId));
  pinned.forEach((e) => shown.add(e.docId));

  const entryById = new Map(entries.map((e) => [e.docId, e]));
  const pendingById = new Map(pending.map((t) => [`pending:${t.id}`, t]));
  const relevant = matches
    .filter((m) => !shown.has(m.id) && (entryById.has(m.id) || pendingById.has(m.id)))
    .map((m) => {
      const performance = entryById.get(m.id)?.performance ?? 0.5;
      return { id: m.id, score: m.similarity * (1 - PERFORMANCE_WEIGHT + PERFORMANCE_WEIGHT * performance) };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, RELEVANT_COUNT);
  relevant.forEach((r) => shown.add(r.id));

  section('TOP PERFORMERS (full scripts, study these for hooks, structure and pacing)', top.map(full));
  section('PINNED BY THE USER FOR THIS REQUEST', pinned.map(full));
  section(
    'MOST RELEVANT TO THIS REQUEST (retrieved by topic, ranked by relevance and performance)',
    relevant.map((r, i) => {
      const entry = entryById.get(r.id);
      if (entry) return full(entry, i);
      return [`[${i + 1}] Pending script (unpublished, no performance data)`, ...tagLines(pendingById.get(r.id)!)].join('\n');
    })
  );
  section(
    'REST OF THE CHANNEL (one line each, ranked by views)',
    entries.filter((e) => !shown.has(e.docId)).map(oneLine),
    '\n'
  );
  section(
    'OTHER PENDING SCRIPTS (unpublished)',
    pending.filter((t) => !shown.has(`pending:${t.id}`)).map(pendingOneLine),
    '\n'
  );

  return {
    text: sections.join('\n\n'),
    mode: 'retrieval',
    videoCount: entries.length,
    scriptCount,
    relevantIds: relevant.map((r) => r.id),
  };
}

/**
 * Loads the library, refreshes the vector index for changed content, and
 * retrieves the videos most relevant to `query`. Falls back to the full
 * library if retrieval is unavailable (e.g. rag_documents not migrated yet).
 */
export async function buildLibraryContext(pinnedIds: string[], query: string): Promise<LibraryContext> {
  const library = await loadLibrary();
  try {
    await syncRagIndex(buildRagDocuments(library));
    const matches = await searchRagIndex(query, CANDIDATE_COUNT);
    return formatLibraryContext(library, pinnedIds, matches);
  } catch (error: any) {
    console.warn(
      `RAG retrieval unavailable, using full library context: ${error?.message ?? error}. ` +
        'If rag_documents is missing, run supabase/migrations/20261229000000_rag_documents.sql.'
    );
    return formatLibraryContext(library, pinnedIds);
  }
}
