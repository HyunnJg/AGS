import { isWorkspaceId, validSessionTitle } from "./sessions.ts";

export type WebLinkInput = { name: string; url: string };
export type GitHubAccount = { id: number; login: string };
const githubAccessStates = ["cli", "connected", "temporary", "rejected", "disconnected"] as const;
export type GitHubAccessState = typeof githubAccessStates[number];
export type WebLink = WebLinkInput & { id: string; revision: number; github?: GitHubAccessState; githubAccount?: GitHubAccount };

export function validAccount(value: unknown): value is GitHubAccount {
  return !!value && typeof value === "object" && "id" in value && typeof value.id === "number" &&
    Number.isSafeInteger(value.id) && value.id > 0 && "login" in value && typeof value.login === "string" &&
    /^[a-zA-Z0-9-]{1,39}$/.test(value.login);
}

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

export function isWebLinkList(rows: unknown): rows is WebLink[] {
  if (!Array.isArray(rows)) return false;
  const ids = new Set<string>();
  for (const row of rows) {
    const input = webLinkInput(row);
    if (!input || input.name !== row.name || input.url !== row.url ||
      !isWorkspaceId(row.id) || ids.has(row.id) || !Number.isSafeInteger(row.revision) || row.revision < 1 ||
      (row.github !== undefined && !githubAccessStates.includes(row.github)) ||
      (row.github === "cli" ? !validAccount(row.githubAccount) : row.githubAccount !== undefined)) return false;
    ids.add(row.id);
  }
  return true;
}

// Reject pasted tokens on new writes without making a legacy list impossible to open or edit.
export function newWebLinkInput(value: unknown) {
  const input = webLinkInput(value);
  if (!input) return;
  const decoded = [input.name,input.url].join(" ").replace(/%([a-f0-9]{2})/gi,
    (_, hex: string) => String.fromCharCode(Number.parseInt(hex,16)));
  return /(?:github_pat_|ghp_)[a-z0-9_]{16,}/i.test(decoded) ? undefined : input;
}
