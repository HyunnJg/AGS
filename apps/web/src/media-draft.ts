import { isReferenceImage, isRetiredMediaModel, maxMediaPrompt, mediaFormats, mediaOutput, mediaTypes, type MediaKind, type MediaSettings } from "../../../packages/contracts/src/media.ts";
import { maxReferences } from "../../../packages/contracts/src/workspace.ts";

export const mediaDraftKey = (kind: MediaKind, session: string) => `media:${kind}:${session}`;

export function draftKeys(session: string) {
  return [session, mediaDraftKey("image", session), mediaDraftKey("video", session)];
}

// Only editor choices travel with chat drafts. Never persist a preview, an approval or excerpt text.
export interface MediaDraft extends MediaSettings {
  revision: number | null;
}

export function emptyMediaDraft(kind: MediaKind): MediaDraft {
  return { prompt:"", model:mediaTypes[kind].models[0], format:mediaFormats[kind], revision:null, references:[] };
}

// Only offer a repair when every field other than the saved dimensions still validates.
export function recoverImageSize(text:string) {
  try {
    const raw = JSON.parse(text);
    const {size,...options} = raw.options;
    if (typeof size!=="string" || !/^\d{1,7}x\d{1,7}$/.test(size) || isRetiredMediaModel("image",raw.model)) return;
    const draft = readMediaDraft("image",JSON.stringify({...raw,aspectRatio:undefined,options}));
    if (draft?.options && "quality" in draft.options) return {draft,size,quality:draft.options.quality};
  } catch { return; }
}

export function readMediaDraft(kind: MediaKind, text: string): MediaDraft | undefined {
  if (!text) return emptyMediaDraft(kind);
  try {
    const {prompt, model, format, aspectRatio, options, revision, references, referenceImage} = JSON.parse(text);
    const output = mediaOutput(kind,{model,aspectRatio,options});
    const retired = isRetiredMediaModel(kind,model);
    if (typeof prompt !== "string" || prompt.length > maxMediaPrompt || typeof format !== "string" || !output ||
        (!retired && !mediaTypes[kind].models.some(m => m === model)) ||
        (referenceImage !== undefined && !isReferenceImage(referenceImage)) ||
        (revision !== null && !Number.isSafeInteger(revision)) ||
        !Array.isArray(references) || references.length > maxReferences || new Set(references).size !== references.length ||
        !references.every(id => typeof id === "string" && /^[a-f0-9-]{36}$/.test(id))) return;
    return {prompt, model, format, revision, references,...(aspectRatio && {aspectRatio}),
      ...(options && {options:output.options}),...(referenceImage && {referenceImage})};
  } catch { return; }
}
