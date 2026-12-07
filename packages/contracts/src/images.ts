export const imageModels = ["gpt-image-1-mini", "gpt-image-2"] as const;
export type ImageModel = typeof imageModels[number];
export const maxImagePrompt = 8000;
export function imagePrompt(prompt: string, excerpts: string[]) {
  return [prompt.trim(), ...excerpts].join("\n\n");
}

export interface ImageRequest {
  id: string;
  model: ImageModel;
  revision: number;
  prompt: string;
  session: string;
  references: string[];
  preview: string;
}
export function isImageRequest(raw: unknown): raw is ImageRequest {
  if (!raw || typeof raw !== "object") return false;
  const r = raw as Partial<ImageRequest>;
  const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  return typeof r.id === "string" && uuid.test(r.id) && imageModels.some(m => m === r.model) &&
    Number.isSafeInteger(r.revision) && typeof r.prompt === "string" && !!r.prompt.trim() &&
    r.prompt.length <= maxImagePrompt && typeof r.preview === "string" && r.preview.length <= maxImagePrompt &&
    typeof r.session === "string" && (!r.session || uuid.test(r.session)) &&
    Array.isArray(r.references) && r.references.length <= 8 &&
    r.references.every(id => typeof id === "string" && uuid.test(id)) && new Set(r.references).size === r.references.length;
}
export interface ImageJob {
  id: string;
  model: ImageModel;
  title: string;
  created: number;
  status: "running" | "completed" | "failed" | "interrupted";
}
