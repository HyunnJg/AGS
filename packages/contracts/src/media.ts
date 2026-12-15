import { checkImageSize, imageLimits, type ImageAspect, type ImageSize } from "./image-size.ts";
export type { ImageSize } from "./image-size.ts";

export const imageModels = ["gpt-image-2.6-flare", "gpt-image-2"] as const;
export type ImageModel = typeof imageModels[number];
export const videoModels = ["gemini-omni-1.2-flash"] as const;
export const mediaTypes = {
  image: { models: imageModels, provider: "openai", path: "/api/images", label: "이미지" },
  video: { models: videoModels, provider: "gemini", path: "/api/videos", label: "영상" },
} as const;
export type MediaKind = keyof typeof mediaTypes;
const retiredImageModel = "gpt-image-1-mini";
export function isRetiredMediaModel(kind:MediaKind, model:unknown):model is typeof retiredImageModel {
  return kind === "image" && model === retiredImageModel;
}
export const mediaInputLimit = 12 * 1024 * 1024;
export function inMediaScope(job: Pick<MediaJob,"sessionId"|"sectionId">, chat: {id:string; sectionId?:string | null}) {
  return job.sectionId ? job.sectionId === chat.sectionId : !chat.sectionId && job.sessionId === chat.id;
}
// First entry is also the wire default for requests and drafts predating ratio selection.
function pngFormat(size:string) {
  return `PNG 1장 · ${size.replace("x"," × ")}`;
}
function imageOutput<R extends string, S extends string>(label:string, aspectRatio:R, size:S) {
  return {label,aspectRatio,size,format:pngFormat(size)};
}
const originalRatios = [
  imageOutput("정사각","1:1","1024x1024"), imageOutput("가로","3:2","1536x1024"), imageOutput("세로","2:3","1024x1536"),
] as const;
export const mediaOutputs = {
  image: [...originalRatios, imageOutput("가로","16:9","1536x864"), imageOutput("세로","9:16","864x1536")],
  video: [{label:"가로",aspectRatio:"16:9"}, {label:"세로",aspectRatio:"9:16"}],
} as const;
type ImageRatio = typeof mediaOutputs.image[number]["aspectRatio"];
const largeSizes = {
  "1:1":"2048x2048","3:2":"3072x2048","2:3":"2048x3072","16:9":"3072x1728","9:16":"1728x3072",
} as const satisfies Record<ImageRatio,string>;
export function imageRatios(model:string) {
  return isRetiredMediaModel("image",model) ? originalRatios : mediaOutputs.image;
}
export function imageSizes(model:string,aspectRatio?:string):readonly ImageSize[] {
  const ratios = imageRatios(model);
  const ratio = aspectRatio === undefined ? ratios[0] : ratios.find(r=>r.aspectRatio===aspectRatio);
  if (!ratio) return [];
  if (imageLimits(model)) return [ratio.size,largeSizes[ratio.aspectRatio]];
  return isRetiredMediaModel("image",model) ? [ratio.size] : [];
}
export type VideoRatio = typeof mediaOutputs.video[number]["aspectRatio"];
type AspectRatio = ImageAspect | VideoRatio;
const commonQuality = ["auto","low","medium","high"] as const;
const flareQuality = [...commonQuality,"xhigh","max"] as const;
export type ImageQuality = typeof flareQuality[number];
export const qualityNames = {auto:"자동",low:"낮음",medium:"보통",high:"높음",xhigh:"매우 높음",max:"최대"};
export function imageQualities(model:string):readonly ImageQuality[] {
  return model === "gpt-image-2.6-flare" ? flareQuality : commonQuality;
}
// AGS sends text or one PNG. First/last frame interpolation has a different duration limit.
export const videoDurations = Array.from({length:13},(_,i)=>i+3);
export const videoResolutions = ["360p","720p","1080p","4k"] as const;
export const resolutionNames = {"360p":"360p","720p":"720p","1080p":"1080p (확대)","4k":"4K (확대)"};
export interface VideoOptions {
  durationSeconds:number;
  resolution:typeof videoResolutions[number];
}
export type MediaOptions = {quality:ImageQuality; size?:ImageSize} | VideoOptions;
const defaultVideo:VideoOptions = {durationSeconds:4,resolution:"720p"};
export function outputLabel(options:MediaOptions) {
  return "quality" in options ? `품질 ${qualityNames[options.quality]}` :
    `${options.durationSeconds}초 · ${resolutionNames[options.resolution]}`;
}
function videoFormat(options:VideoOptions, ratio:VideoRatio) {
  return `MP4 ${outputLabel(options)} · ${ratio}`;
}
export const mediaFormats = {image:mediaOutputs.image[0].format,video:videoFormat(defaultVideo,mediaOutputs.video[0].aspectRatio)};

// Normalize incoming JSON before it reaches a provider, a fingerprint or a saved job.
export function mediaOutput(kind:MediaKind, input:{model?:unknown;aspectRatio?:unknown;options?:unknown}) {
  const {model,aspectRatio,options} = input;
  if (options !== undefined && (!options || typeof options !== "object" || Array.isArray(options))) return;
  if (kind === "image") {
    const ratio = aspectRatio === undefined ? mediaOutputs.image[0] : mediaOutputs.image.find(item=>item.aspectRatio === aspectRatio);
    if (typeof model !== "string" ||
      (options && (!("quality" in options) || Object.keys(options).some(key=>key!=="quality" && key!=="size")))) return;
    const quality = options ? imageQualities(model).find(q=>q === options.quality) : "auto";
    if (!quality) return;
    const requested = options && "size" in options ? options.size : ratio?.size;
    const preset = ratio && imageSizes(model,ratio.aspectRatio).find(s=>s===requested);
    const spec = preset && ratio && isRetiredMediaModel("image",model)
      ? {...ratio,experimental:false} : checkImageSize(model,requested);
    if ("error" in spec || (!preset && aspectRatio!==spec.aspectRatio)) return;
    const {size} = spec;
    // Keep saved settings and fingerprints identical for omitted and explicit default sizes.
    const explicit = size!==ratio?.size;
    const detail = `${pngFormat(size)} · ${outputLabel({quality})}`;
    const key = [quality !== "auto" && `quality=${quality}`,explicit && `size=${size}`].filter(Boolean).join("/");
    return {...spec,custom:!preset,
      summary:`${spec.aspectRatio} · ${detail}`,format:quality === "auto" ? pngFormat(size) : detail,
      options:{quality,...(explicit && {size})},key};
  }
  const ratio = aspectRatio === undefined ? mediaOutputs.video[0] : mediaOutputs.video.find(item=>item.aspectRatio === aspectRatio);
  if (!ratio || (options && (Object.keys(options).length !== 2 || !("durationSeconds" in options) || !("resolution" in options)))) return;
  const durationSeconds = options ? videoDurations.find(n=>n === options.durationSeconds) : defaultVideo.durationSeconds;
  const resolution = options ? videoResolutions.find(r=>r === options.resolution) : defaultVideo.resolution;
  if (!durationSeconds || !resolution) return;
  const format = videoFormat({durationSeconds,resolution},ratio.aspectRatio);
  return {...ratio,format,summary:format,options:{durationSeconds,resolution},
    key:durationSeconds === defaultVideo.durationSeconds && resolution === defaultVideo.resolution ? "" : `video=${durationSeconds}s/${resolution}`};
}
export interface MediaSettings {
  // Keep retired choices readable without approving a replacement model.
  model: MediaModel | typeof retiredImageModel;
  format: string;
  aspectRatio?: AspectRatio | undefined;
  options?: MediaOptions | undefined;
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

export type AdoptionRequest = {
  session:string; skillId:string; digest:string; step:number; sha256:string; reviewId:string|null;
  reason:string; remaining:string; approved:true;
};
export type MediaAdoption = Omit<AdoptionRequest,"session"|"skillId"|"approved"> & {
  id:string; skill:string; created:number;
};
export function isAdoptionRequest(value:unknown):value is AdoptionRequest {
  const r=value as Partial<AdoptionRequest>|null;
  return !!r && Object.keys(r).length===9 && r.approved===true &&
    typeof r.session==="string" && uuid.test(r.session) && typeof r.skillId==="string" && uuid.test(r.skillId) &&
    typeof r.digest==="string" && /^[a-f0-9]{64}$/.test(r.digest) &&
    typeof r.step==="number" && Number.isInteger(r.step) && r.step>=0 && r.step<20 &&
    typeof r.sha256==="string" && /^[a-f0-9]{64}$/.test(r.sha256) &&
    (r.reviewId===null || (typeof r.reviewId==="string" && uuid.test(r.reviewId))) &&
    typeof r.reason==="string" && !!r.reason.trim() && r.reason.length<=1000 &&
    typeof r.remaining==="string" && r.remaining.length<=1000;
}
export type MediaModel = ImageModel | typeof videoModels[number];
export const maxMediaPrompt = 8000;
export function mediaPrompt(prompt: string, excerpts: string[]) {
  return [prompt.trim(), ...excerpts].join("\n\n");
}

export interface MediaRequest {
  aspectRatio?: AspectRatio | undefined;
  options?: MediaOptions | undefined;
  approvedImage?: ReferenceImage | undefined;
  approvedRetryOf?: string;
  replacesModel?: typeof retiredImageModel;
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
  const output = mediaOutput(kind,r);
  if (!output || ("format" in raw && raw.format !== output.format) ||
    "retryOf" in raw || "attempt" in raw || "originUnavailable" in raw ||
    "size" in raw || "width" in raw || "height" in raw || "quality" in raw || "duration" in raw ||
    "durationSeconds" in raw || "resolution" in raw || "aspect_ratio" in raw) return false;
  if ("approvedRetryOf" in raw && (typeof r.approvedRetryOf !== "string" ||
    !uuid.test(r.approvedRetryOf) || r.approvedRetryOf === r.id)) return false;
  if ("replacesModel" in raw && (!r.approvedRetryOf || !isRetiredMediaModel(kind,r.replacesModel))) return false;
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
  attempt?: {taskId:string; parent:string | null};
  originUnavailable?: true;
  aspectRatio?: AspectRatio;
  options?: MediaOptions;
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
