import { maxMediaPrompt, mediaTypes, type MediaKind, type MediaModel } from "../../../packages/contracts/src/media.ts";
import { maxReferences } from "../../../packages/contracts/src/workspace.ts";

export const mediaFormats = {
  image: "PNG 1장 · 1024 × 1024",
  video: "MP4 4초 · 720p · 16:9",
};

export const mediaDraftKey = (kind: MediaKind, session: string) => `media:${kind}:${session}`;

export function draftKeys(session: string) {
  return [session, mediaDraftKey("image", session), mediaDraftKey("video", session)];
}

// Only editor choices travel with chat drafts. Never persist a preview, an approval or excerpt text.
export interface MediaDraft {
  prompt: string;
  model: MediaModel;
  format: string;
  revision: number | null;
  references: string[];
}

export function emptyMediaDraft(kind: MediaKind): MediaDraft {
  return { prompt:"", model:mediaTypes[kind].models[0], format:mediaFormats[kind], revision:null, references:[] };
}

export function readMediaDraft(kind: MediaKind, text: string): MediaDraft | undefined {
  if (!text) return emptyMediaDraft(kind);
  try {
    const {prompt, model, format, revision, references} = JSON.parse(text);
    if (typeof prompt !== "string" || prompt.length > maxMediaPrompt || typeof format !== "string" ||
        !mediaTypes[kind].models.some(m => m === model) ||
        (revision !== null && !Number.isSafeInteger(revision)) ||
        !Array.isArray(references) || references.length > maxReferences || new Set(references).size !== references.length ||
        !references.every(id => typeof id === "string" && /^[a-f0-9-]{36}$/.test(id))) return;
    return {prompt, model, format, revision, references};
  } catch { return; }
}
