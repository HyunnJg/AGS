import { validSessionTitle } from "./sessions.ts";

export type WebLinkInput = { name: string; url: string };
export type GitHubAccount = { id: number; login: string };
export type GitHubAccessState = "cli" | "connected" | "temporary" | "rejected" | "disconnected";
export type WebLink = WebLinkInput & { id: string; revision: number; github?: GitHubAccessState; githubAccount?: GitHubAccount };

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

// Reject pasted tokens on new writes without making a legacy list impossible to open or edit.
export function newWebLinkInput(value: unknown) {
  const input = webLinkInput(value);
  if (!input) return;
  const decoded = [input.name,input.url].join(" ").replace(/%([a-f0-9]{2})/gi,
    (_, hex: string) => String.fromCharCode(Number.parseInt(hex,16)));
  return /(?:github_pat_|ghp_)[a-z0-9_]{16,}/i.test(decoded) ? undefined : input;
}
