import type { FileReference } from "./workspace.ts";
import type { Turn } from "./sessions.ts";
import type { MediaJob, MediaKind } from "./media.ts";
import type { ModelSelection } from "./providers.ts";

export interface ReviewMedia {
  kind: MediaKind;
  id: string;
  sha256: string;
}
export const reviewMediaLimit = 12 * 1024 * 1024;
export function supportsReviewMedia(target: ModelSelection) {
  return target.provider === "gemini" && ["gemini-3.5-flash","gemini-3-flash-preview"].includes(target.model);
}
export function inMediaScope(job: Pick<MediaJob,"sessionId"|"sectionId">, chat: {id:string; sectionId?:string | null}) {
  return job.sectionId ? job.sectionId === chat.sectionId : !chat.sectionId && job.sessionId === chat.id;
}
export function isReviewMedia(value: unknown): value is ReviewMedia {
  const m = value as Partial<ReviewMedia> | null;
  return !!m && (m.kind === "image" || m.kind === "video") && typeof m.id === "string" &&
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(m.id) &&
    typeof m.sha256 === "string" && /^[a-f0-9]{64}$/.test(m.sha256) && Object.keys(m).length === 3;
}

export const reviewInputLimit = 8000;
export const reviewOutputTokens = 4096;
export interface Review extends Pick<Turn, "id" | "provider" | "model" | "message" | "reply" | "status" | "finishReason"> {
  reviewer: string;
  acknowledged: boolean;
  media?: ReviewMedia;
}

export interface ReviewEvidence extends Pick<Review,"id"|"model"|"provider"|"message"|"reply"|"finishReason"> {
  sha256: string;
}

export interface ArrivedReview {
  id: string;
  requester: string;
  sessionTitle: string;
  title: string;
}

export interface ReviewHistoryItem extends Pick<Review, "id" | "reviewer" | "model" | "provider" | "status" | "finishReason"> {
  title: string;
}

export function reviewMessage(objective: string, refs: FileReference[]) {
  return [
    objective.trim(),
    ...refs.map(
      (ref) =>
        `[${ref.kind === "knowledge" ? "지식 발췌" : "파일 발췌"} · ${ref.project} / ${ref.path} · ${ref.start}–${ref.end}줄 · 버전 ${ref.version}]\n${ref.text}`,
    ),
  ].join("\n\n");
}
