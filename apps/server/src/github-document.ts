import { createHash } from "node:crypto";
import { githubDocument, type GitHubComparison, type GitHubVersion } from "../../../packages/contracts/src/github-document.ts";
import { boundedJson } from "../../../packages/providers/src/bounded-json.ts";
import { WorkspaceError } from "./workspace-files.ts";
import { cliAccount, cliRead } from "./github-cli.ts";
import type { GitHubAccount } from "../../../packages/contracts/src/web-links.ts";

type Credential = string | GitHubAccount | undefined;

const unsupported = () => new WorkspaceError(422, "github_document_invalid");
const unavailable = () => new WorkspaceError(503, "github_unavailable");

async function read(path: string, signal: AbortSignal, key: Credential) {
  const response = typeof key === "object" ? await cliRead(`repos/${path}`,signal) : await fetch(`https://api.github.com/repos/${path}`, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "AGS-document-compare",
      ...(key && { Authorization: `Bearer ${key}` }) },
    signal, redirect: "error", credentials: "omit", cache: "no-store",
  }).catch(() => { throw unavailable(); });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    if (response.status === 429 || (response.status === 403 &&
        (response.headers.get("x-ratelimit-remaining") === "0" || response.headers.has("retry-after"))))
      throw new WorkspaceError(429, "github_rate_limit");
    if (key && response.status === 401) throw new WorkspaceError(403,"github_auth_invalid");
    if (key && response.status === 403) throw new WorkspaceError(403,"github_access_denied");
    if (response.status === 401 || response.status === 403) throw new WorkspaceError(403, "github_forbidden");
    if (response.status === 404) throw new WorkspaceError(404, "github_document_missing");
    throw unavailable();
  }
  return boundedJson(response, 1024 * 1024).catch(() => { throw signal.aborted ? unavailable() : unsupported(); });
}

export async function githubHead(repository: string, signal: AbortSignal, key: Credential) {
  const commits = await read(`${repository}/commits?per_page=1`, signal, key).catch(error => {
    if (key && error instanceof WorkspaceError && error.status === 404)
      throw new WorkspaceError(404,"github_repository_unavailable");
    throw error;
  });
  const head = commits?.[0]?.sha;
  if (typeof head !== "string" || !/^[a-f0-9]{40}$/.test(head)) throw unsupported();
  if (typeof key === "object" && String(commits[0].url).toLowerCase() !==
      `https://api.github.com/repos/${repository}/commits/${head}`.toLowerCase())
    throw new WorkspaceError(404,"github_repository_unavailable");
  return head;
}

export async function compareGitHubDocument(link: string, key: Credential, check: () => void): Promise<GitHubComparison> {
  const doc = githubDocument(link);
  if (!doc) throw new WorkspaceError(400, "invalid_github_document");
  const { repository, commit, encodedPath, path } = doc;
  const signal = AbortSignal.timeout(15_000);
  // Resolve the default branch once, then address both files by full SHA.
  if (typeof key === "object") await cliAccount(signal,key);
  check();
  const head = await githubHead(repository, signal, key);
  check();
  if (typeof key === "object") {
    await cliAccount(signal,key);
    check();
  }
  async function version(ref: string): Promise<GitHubVersion> {
    const data = await read(`${repository}/contents/${encodedPath}?ref=${ref}`, signal, key);
    if (typeof key === "object" && !String(data?.url).toLowerCase().startsWith(
        `https://api.github.com/repos/${repository}/contents/`.toLowerCase())) throw unsupported();
    if (data?.type !== "file" || data.path !== path || data.encoding !== "base64" ||
        typeof data.content !== "string" || data.size > 512 * 1024) throw unsupported();
    const bytes = Buffer.from(data.content, "base64");
    const blob = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
    if (data.size !== bytes.length || data.sha !== blob || bytes.includes(0)) throw unsupported();
    try {
      return { commit: ref, blob, text: new TextDecoder("utf-8", { fatal:true, ignoreBOM:true }).decode(bytes) };
    } catch { throw unsupported(); }
  }
  const first = version(commit);
  const [pinned, latest] = await Promise.all([first, head === commit ? first : version(head)]);
  if (typeof key === "object") await cliAccount(signal,key);
  return { pinned, latest };
}
