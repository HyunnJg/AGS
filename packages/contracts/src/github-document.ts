export interface GitHubDocument {
  repository: string;
  commit: string;
  path: string;
  encodedPath: string;
}
export type GitHubVersion = { commit: string; blob: string; text: string };
export type GitHubComparison = { pinned: GitHubVersion; latest: GitHubVersion };

// A branch link can drift. Only a permalink identifies which version the user chose.
export function githubDocument(value: string): GitHubDocument | undefined {
  try {
    const url = new URL(value);
    if (url.origin !== "https://github.com" || url.username || url.password || url.search ||
        (url.hash && !/^#L\d+(?:-L\d+)?$/.test(url.hash))) return;
    const match = /^\/([a-z0-9-]+\/[a-z0-9_.-]+)\/blob\/([a-f0-9]{40})\/(.+)$/i.exec(url.pathname);
    if (!match?.[1] || !match[2] || !match[3]) return;
    const parts = match[3].split("/").map(decodeURIComponent);
    if (parts.some(p => !p || p === "." || p === ".." || /[\\/\p{Cc}]/u.test(p))) return;
    const path = parts.join("/");
    if (!/\.(md|mdx|txt|rst)$/i.test(path)) return;
    return { repository: match[1], commit: match[2].toLowerCase(), path, encodedPath: parts.map(encodeURIComponent).join("/") };
  } catch { return; }
}
