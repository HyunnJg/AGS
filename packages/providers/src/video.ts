import { setTimeout as delay } from "node:timers/promises";
import { videoModels, type VideoOptions, type VideoRatio } from "../../contracts/src/media.ts";
import { boundedJson } from "./bounded-json.ts";

const origin = "https://generativelanguage.googleapis.com";
const base = origin + "/v1beta/";
export async function generateVideo(key: string, aspectRatio: VideoRatio, options: VideoOptions,
  prompt: string, signal: AbortSignal, sourcePng?: string): Promise<Response> {
  const headers = { "x-goog-api-key": key };
  async function json(path: string, init?: RequestInit) {
    const response = await fetch(base + path, { headers, signal, redirect: "error", ...init });
    if (!response.ok) { await response.body?.cancel(); throw new Error("video_provider_failed"); }
    return boundedJson(response, 1024 * 1024);
  }
  const input = sourcePng ? [{type:"image",mime_type:"image/png",data:sourcePng},{type:"text",text:prompt}] : prompt;
  const interaction = await json("interactions", { method: "POST", headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ model: videoModels[0], input,
      response_format: { type: "video", delivery: "uri", duration: `${options.durationSeconds}s`,
        aspect_ratio: aspectRatio, resolution: options.resolution } }) });
  const outputs = Array.isArray(interaction.steps) ? interaction.steps
    .filter((step: {type?: string}) => step.type === "model_output")
    .flatMap((step: {content?: unknown[]}) => step.content ?? []) : [];
  const uri = outputs.find((item: {type?: string}) => item.type === "video")?.uri ?? interaction.output_video?.uri;
  if (typeof uri !== "string") throw new Error("invalid_video_result");
  const url = new URL(uri, base);
  const id = /^\/v1beta\/files\/([a-zA-Z0-9_-]+)(?::download)?$/.exec(url.pathname)?.[1];
  if (url.origin !== origin || !id) throw new Error("invalid_video_result");
  const file = "files/" + id;
  for (;;) {
    const info = await json(file);
    if (info.state === "ACTIVE") break;
    if (info.state !== "PROCESSING") throw new Error("video_provider_failed");
    await delay(3000, undefined, { signal });
  }
  let target = new URL(base + file + ":download?alt=media");
  for (let hop = 0; hop < 4; hop++) {
    const response = await fetch(target, { ...(target.origin === origin && { headers }), signal, redirect: "manual" });
    if (response.ok && response.body) return response;
    const location = response.headers.get("location");
    await response.body?.cancel();
    if (!location || ![301,302,303,307,308].includes(response.status)) throw new Error("video_download_failed");
    target = new URL(location, target);
    if (target.protocol !== "https:" || target.username || target.password ||
        !(target.origin === origin || target.hostname.endsWith(".googleusercontent.com") || target.hostname === "storage.googleapis.com"))
      throw new Error("invalid_video_download");
  }
  throw new Error("video_download_failed");
}
