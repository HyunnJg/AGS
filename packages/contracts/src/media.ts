export const imageModels = ["gpt-image-2.6-flare", "gpt-image-2"] as const;
export type ImageModel = typeof imageModels[number];
export const videoModels = ["gemini-omni-1.2-flash"] as const;
export const mediaTypes = {
  image: { models: imageModels, provider: "openai", path: "/api/images", label: "이미지" },
  video: { models: videoModels, provider: "gemini", path: "/api/videos", label: "영상" },
} as const;
export type MediaKind = keyof typeof mediaTypes;
export const mediaInputLimit = 12 * 1024 * 1024;
export function inMediaScope(job: Pick<MediaJob,"sessionId"|"sectionId">, chat: {id:string; sectionId?:string | null}) {
  return job.sectionId ? job.sectionId === chat.sectionId : !chat.sectionId && job.sessionId === chat.id;
}
export const mediaFormats = {
  image: "PNG 1장 · 1024 × 1024",
  video: "MP4 4초 · 720p · 16:9",
};
export interface MediaSettings {
  // Keep retired choices readable without approving a replacement model.
  model: MediaModel | "gpt-image-1-mini";
  format: string;
  prompt: string;
  references: string[];
  referenceImage?: ReferenceImage | undefined;
}
export interface ReferenceImage {
  id: string;
  sha256: string;
}
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export function isReferenceImage(value: unknown): value is ReferenceImage {
  const ref = value as Partial<ReferenceImage> | null;
  return !!ref && Object.keys(ref).length === 2 && typeof ref.id === "string" && uuid.test(ref.id) &&
    typeof ref.sha256 === "string" && /^[a-f0-9]{64}$/.test(ref.sha256);
}
export function supportsReferenceImage(kind: MediaKind, model: string) {
  return kind === "image" ? model === "gpt-image-2.6-flare" || model === "gpt-image-2" : model === "gemini-omni-1.2-flash";
}
export type MediaMark = "favorite" | "adopted";
export type MediaModel = ImageModel | typeof videoModels[number];
export const maxMediaPrompt = 8000;
export function mediaPrompt(prompt: string, excerpts: string[]) {
  return [prompt.trim(), ...excerpts].join("\n\n");
}

export interface MediaRequest {
  approvedImage?: ReferenceImage | undefined;
  approvedRetryOf?: string;
  id: string;
  model: MediaModel;
  revision: number;
  prompt: string;
  session: string;
  references: string[];
  preview: string;
}
export function isMediaRequest(raw: unknown, kind: MediaKind): raw is MediaRequest {
  if (!raw || typeof raw !== "object") return false;
  const r = raw as Partial<MediaRequest>;
  if ("approvedRetryOf" in raw && (typeof r.approvedRetryOf !== "string" ||
    !uuid.test(r.approvedRetryOf) || r.approvedRetryOf === r.id)) return false;
  if ("referenceImage" in raw || ("approvedImage" in raw &&
    (!r.session || !isReferenceImage(r.approvedImage) || !supportsReferenceImage(kind,r.model ?? "")))) return false;
  return typeof r.id === "string" && uuid.test(r.id) && mediaTypes[kind].models.some(m => m === r.model) &&
    Number.isSafeInteger(r.revision) && typeof r.prompt === "string" && !!r.prompt.trim() &&
    r.prompt.length <= maxMediaPrompt && typeof r.preview === "string" && r.preview.length <= maxMediaPrompt &&
    typeof r.session === "string" && (!r.session || uuid.test(r.session)) &&
    Array.isArray(r.references) && r.references.length <= 8 &&
    r.references.every(id => typeof id === "string" && uuid.test(id)) && new Set(r.references).size === r.references.length;
}
export interface MediaJob {
  id: string;
  favorite: boolean;
  adopted: boolean;
  hasSettings: boolean;
  sessionId: string | null;
  sectionId: string | null;
  projectId: string | null;
  model: MediaSettings["model"];
  title: string;
  created: number;
  status: "running" | "completed" | "failed" | "interrupted";
}
export type MediaTask = Pick<MediaJob,"id"|"title"|"created"|"sessionId"|"status"> & {kind:MediaKind};
