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
// First entry is also the wire default for requests and drafts predating ratio selection.
function imageOutput<R extends string, S extends string>(label:string, aspectRatio:R, size:S) {
  return {label,aspectRatio,size,format:`PNG 1장 · ${size.replace("x"," × ")}`};
}
function videoOutput<R extends string>(label:string, aspectRatio:R) {
  return {label,aspectRatio,format:`MP4 4초 · 720p · ${aspectRatio}`};
}
export const mediaOutputs = {
  image: [imageOutput("정사각","1:1","1024x1024"), imageOutput("가로","3:2","1536x1024"), imageOutput("세로","2:3","1024x1536")],
  video: [videoOutput("가로","16:9"), videoOutput("세로","9:16")],
} as const;
export type ImageSize = typeof mediaOutputs.image[number]["size"];
export type VideoRatio = typeof mediaOutputs.video[number]["aspectRatio"];
type AspectRatio = typeof mediaOutputs[MediaKind][number]["aspectRatio"];
export const mediaFormats = {image:mediaOutputs.image[0].format,video:mediaOutputs.video[0].format};
export function mediaOutput(kind:MediaKind, aspectRatio:unknown) {
  const outputs = mediaOutputs[kind];
  return aspectRatio === undefined ? outputs[0] : outputs.find(item=>item.aspectRatio === aspectRatio);
}
export interface MediaSettings {
  // Keep retired choices readable without approving a replacement model.
  model: MediaModel | "gpt-image-1-mini";
  format: string;
  aspectRatio?: AspectRatio | undefined;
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
  aspectRatio?: AspectRatio | undefined;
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
  const output = mediaOutput(kind,r.aspectRatio);
  if (!output || ("format" in raw && raw.format !== output.format) ||
    "size" in raw || "quality" in raw || "duration" in raw || "resolution" in raw || "aspect_ratio" in raw) return false;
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
  aspectRatio?: AspectRatio;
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
