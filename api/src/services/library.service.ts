import { supabaseAdmin } from '../config/database.js';

export interface LibraryVideo {
  video_id: string;
  title: string | null;
  view_count: number | null;
  engagement_rate: number | null;
  published_at: string | null;
}

export interface LibraryTags {
  id: string;
  video_id: string | null;
  topic: string | null;
  format: string | null;
  hook: string | null;
  style: string | null;
  gimmick: string | null;
  end_cta: string | null;
  script: string | null;
}

export interface Library {
  videos: LibraryVideo[];
  tags: LibraryTags[];
}

export const isPending = (videoId: string | null) => !videoId || videoId.startsWith('PENDING_');
export const clean = (value: string | null | undefined) => value?.trim() || null;
export const firstLine = (text: string) => text.split('\n').map((l) => l.trim()).find(Boolean) ?? null;

/** Hook as tagged, falling back to the script's first line. */
export function hookOf(tags: LibraryTags | null): string | null {
  if (!tags) return null;
  const script = clean(tags.script);
  return clean(tags.hook)?.replace(/\s*\n\s*/g, ' ') ?? (script ? firstLine(script) : null);
}

/** Labeled creative attributes plus the full script, one field per line. */
export function tagLines(tags: LibraryTags): string[] {
  const script = clean(tags.script);
  const fields: Array<[string, string | null]> = [
    ['Topic', clean(tags.topic)],
    ['Hook', hookOf(tags)],
    ['Format', clean(tags.format)],
    ['Style', clean(tags.style)],
    ['Gimmick', clean(tags.gimmick)],
    ['End CTA', clean(tags.end_cta)],
  ];
  const lines = fields.filter(([, v]) => v).map(([label, v]) => `${label}: ${v!.replace(/\s*\n\s*/g, ' ')}`);
  if (script) lines.push(`Script:\n${script}`);
  return lines;
}

export async function loadLibrary(): Promise<Library> {
  const [videosResult, tagsResult] = await Promise.all([
    supabaseAdmin.from('youtube_videos').select('video_id, title, view_count, engagement_rate, published_at'),
    supabaseAdmin.from('video_embeddings').select('id, video_id, topic, format, hook, style, gimmick, end_cta, script'),
  ]);
  if (videosResult.error) throw videosResult.error;
  if (tagsResult.error) throw tagsResult.error;
  return { videos: videosResult.data ?? [], tags: tagsResult.data ?? [] };
}
