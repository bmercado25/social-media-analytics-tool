import { Request, Response, NextFunction } from 'express';
import OpenAI from 'openai';
import { env } from '../config/env.js';
import { buildLibraryContext } from '../services/library-context.service.js';

const openai = new OpenAI({
  apiKey: env.OPENAI_API_KEY,
});

/** Keep in sync with the "Powered by" label in frontend/src/components/Chatbot.tsx. */
const CHAT_MODEL = 'gpt-6.2-sol';

const SYSTEM_PROMPT = `You are the creative strategist and scriptwriter for PolyMedium's YouTube Shorts channel.

PolyMedium is a SaaS tool that turns images into game-ready 3D assets. The channel markets it to young Roblox players and game creators through entertainment-first Roblox Shorts, not ads. The creator is building a Roblox game about ridiculous vehicles and "generates" each vehicle with PolyMedium; the channel also experiments with other Roblox content (challenges with a friend, horror stories, the "UNC" persona).

Your job: generate high-performing hooks, scripts, titles, CTAs and video ideas for this channel, and answer questions about what is working.

Channel voice (match it):
– First person, from the creator's point of view, talking straight to camera over gameplay.
– One beat per line. Very short lines, written to be spoken over fast cuts. Scripts usually run 60–120 words (about 30–45 seconds).
– The first line is the hook: an absurd or superlative claim, real stakes ("this almost broke my game"), or a pop-culture tie-in (cartoons, games, movies, celebrities, memes).
– Escalation: setup → generate the thing → drop it into the game → chaos and reactions.
– "Brainrot" humor: exaggerated reactions, deadpan asides, internet slang used naturally.
– The product shows up as the mechanism ("I generated it real quick", "hit import"), not as a sales pitch, unless the user asks for an explicit promo.
– End with a comment-driving CTA (e.g. ask what to generate next) or a punchline.

The channel library follows below. Every published video is labeled with its views relative to the channel median. Videos shown with creative tags and full scripts are the ones to study closely; the rest of the channel appears as one-line summaries (title, performance, hook). Unpublished pending scripts are included too.

How to use the library:
– Performance is the signal. Imitate the hook style, structure, pacing and humor of top performers; steer away from patterns in the weakest videos.
– Videos in a "most relevant" section were retrieved because they match this request's subject. Use them for subject matter and angles, and the top performers for hooks and structure.
– Videos marked [PINNED] were selected by the user for this request. Weight their patterns most heavily.
– Videos marked "too new to judge" don't have meaningful performance yet.
– The sample is small and has one large outlier, so treat patterns as strong hints, not laws.

Output rules:
– For creative requests (hooks, scripts, titles, ideas): produce original content in the channel voice. Don't copy library scripts or lines verbatim, don't summarize the library, and don't mention "the data," "the library," or "the JSON."
– For analytical questions (what's working, why a video performed): answer directly, citing videos by title and their relative performance.
– Write scripts as spoken lines ready to record. Put visual or editing notes in [brackets].
– Favor bold, specific, testable ideas over safe generalities. When giving several options, make them genuinely different angles.`;

interface ChatMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

/**
 * POST /api/chat
 * Send a chat message. Channel library context is retrieved for the request;
 * videoIds marks videos the user pinned.
 * Body: { message: string, videoIds: string[], history: ChatMessage[] }
 */
export const sendChatMessage = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { message, videoIds, history } = req.body;

    if (!message || typeof message !== 'string' || !message.trim()) {
      res.status(400).json({
        success: false,
        error: { message: 'message is required' },
      });
      return;
    }

    const pinnedIds: string[] = Array.isArray(videoIds)
      ? videoIds.filter((id: unknown): id is string => typeof id === 'string')
      : [];
    // Follow-ups ("make #2 punchier") say little on their own, so include the previous user turn.
    const previousUserTurn = Array.isArray(history)
      ? [...history].reverse().find((msg) => msg?.role === 'user' && typeof msg.content === 'string')?.content
      : undefined;
    const retrievalQuery = [previousUserTurn, message.trim()].filter(Boolean).join('\n').slice(0, 4000);
    const library = await buildLibraryContext(pinnedIds, retrievalQuery);

    // Build the messages array for OpenAI
    const messages: ChatMessage[] = [];
    messages.push({ role: 'system', content: `${SYSTEM_PROMPT}\n\n---\n\n${library.text}` });

    // Add conversation history (if provided)
    if (history && Array.isArray(history)) {
      for (const msg of history) {
        if (
          msg.role &&
          msg.content &&
          (msg.role === 'user' || msg.role === 'assistant')
        ) {
          messages.push({ role: msg.role, content: msg.content });
        }
      }
    }

    // Add current user message
    messages.push({ role: 'user', content: message.trim() });

    // gpt-6.2-sol rejects `max_tokens` and any non-default `temperature`.
    const completion = await openai.chat.completions.create({
      model: CHAT_MODEL,
      messages,
      reasoning_effort: 'medium',
      max_completion_tokens: 8192,
    });

    const assistantMessage =
      completion.choices[0]?.message?.content || 'No response generated.';

    console.log(
      `[chat] ${CHAT_MODEL} · context=${library.mode} · relevant=[${library.relevantIds.join(', ') || 'n/a'}]` +
        ` · pinned=${pinnedIds.length} · history=${messages.length - 2}` +
        ` · tokens in/out=${completion.usage?.prompt_tokens ?? '?'}/${completion.usage?.completion_tokens ?? '?'}`
    );

    res.json({
      success: true,
      data: {
        message: assistantMessage,
        usage: completion.usage,
      },
    });
  } catch (error: any) {
    console.error('Error in chat:', error);

    // Handle OpenAI specific errors
    if (error?.status === 401) {
      res.status(401).json({
        success: false,
        error: { message: 'Invalid OpenAI API key' },
      });
      return;
    }
    if (error?.status === 429) {
      res.status(429).json({
        success: false,
        error: { message: 'OpenAI rate limit exceeded. Please try again shortly.' },
      });
      return;
    }

    next(error);
  }
};
