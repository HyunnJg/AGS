import { mediaOutputs, type ImageModel, type ImageQuality, type ImageSize } from "../../contracts/src/media.ts";
import { boundedJson } from "./bounded-json.ts";

export async function generateImage(key: string, model: ImageModel, size:ImageSize, quality:ImageQuality,
  prompt: string, signal: AbortSignal, sourcePng?: string): Promise<string> {
  const fields = {model,prompt,size,n:1,output_format:"png",...(quality !== "auto" && {quality})};
  const headers = new Headers({Authorization:`Bearer ${key}`});
  let body: string | FormData;
  if (sourcePng) {
    const form = new FormData();
    for (const [field,value] of Object.entries(fields)) form.set(field,String(value));
    form.set("image",new Blob([Buffer.from(sourcePng,"base64")],{type:"image/png"}),"reference.png");
    body = form;
  } else {
    headers.set("Content-Type","application/json");
    body = JSON.stringify(fields);
  }
  const response = await fetch("https://api.openai.com/v1/images/"+(sourcePng ? "edits" : "generations"), {
    method: "POST", redirect: "error", signal,
    headers, body,
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error("image_provider_failed");
  }
  // A 3072 × 2048 RGBA PNG can approach 24 MiB before base64 and JSON framing.
  const standard = mediaOutputs.image.some(ratio=>ratio.size===size);
  const data = await boundedJson(response, (standard ? 24 : 36) * 1024 * 1024);
  const png = data?.data?.[0]?.b64_json;
  if (typeof png !== "string" || png.length < 44 || png.length % 4 ||
    !png.startsWith("iVBORw0KGgo") || !/^[A-Za-z0-9+/]+={0,2}$/.test(png))
    throw new Error("image_output_invalid");
  const bytes = Buffer.from(png, "base64");
  if (bytes.readUInt32BE(8) !== 13 || bytes.toString("ascii", 12, 16) !== "IHDR" ||
      bytes.toString("ascii", bytes.length - 8, bytes.length - 4) !== "IEND") throw new Error("image_output_invalid");
  return png;
}
