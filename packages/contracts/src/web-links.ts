import { validSessionTitle } from "./sessions.ts";

export type WebLinkInput = { name: string; url: string };
export type WebLink = WebLinkInput & { id: string; revision: number };

// The same check applies to pasted links and links read from a restored workspace.
export function webLinkInput(value: unknown): WebLinkInput | undefined {
  if (!value || typeof value !== "object" || !("name" in value) || !validSessionTitle(value.name) ||
      !("url" in value) || typeof value.url !== "string") return;
  const raw = value.url.trim();
  if (!/^https:\/\/[^/]/i.test(raw) || raw.length > 2048 || !raw.isWellFormed() || /[\s\p{Cc}\\]/u.test(raw)) return;
  try {
    const url = new URL(raw);
    if (url.username || url.password || url.href.length > 2048) return;
    for (const key of [...url.searchParams.keys(), ...new URLSearchParams(url.hash.slice(1)).keys()]) {
      if (/^(?:access_token|refresh_token|id_token|token|api[_-]?key|password|signature|x-amz-signature|x-goog-signature)$/i.test(key)) return;
    }
    return { name: value.name.trim(), url: url.href };
  } catch { return; }
}
