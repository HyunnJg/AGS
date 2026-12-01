import { workspaceToolModes } from "../../../packages/contracts/src/providers.ts";
import { createHash } from "node:crypto";
import type { Session } from "../../../packages/contracts/src/sessions.ts";
import type { SearchLocation, WorkspaceRead } from "../../../packages/contracts/src/workspace.ts";
import type { SessionStore } from "./sessions.ts";
import { listToolEntries, validToolFolder, visibleToolEntry, searchWorkspace, readLines, WorkspaceError, type RegisteredRoot } from "./workspace-files.ts";

const maxToolResultBytes = 8 * 1024;
type SearchResult = { limited: boolean; skipped: boolean } & ({ hit: SearchLocation } | { hit: null });
type CandidateResult = { hits: SearchLocation[]; hit?: never; limited: boolean; skipped: boolean };

export function workspaceScope(store: SessionStore, session: Session, connectionRevision?: number) {
  if (!workspaceToolModes[session.provider]) return { reason: "unsupported_provider" };
  const project = session.sectionId && store.sectionProject(session.sectionId);
  if (!project) return { reason: "section_required" };
  const folder = store.project(project);
  if (!folder?.root || !folder.identity) return { reason: "folder_required" };
  const registration = store.rootRegistration(project);
  const scope = createHash("sha256").update(JSON.stringify([
    session.id, session.sectionId, session.sectionRevision, session.provider, session.model, connectionRevision, project, folder.root, folder.identity, registration,
  ])).digest("hex");
  return { grant: { scope, project, registration, root: { path: folder.root, identity: folder.identity } } };
}

type MockWorkspaceRequest = { tool: "list_entries"; path: string } | { tool: "search_workspace"; query: string };

export function mockWorkspaceRequest(message: string): MockWorkspaceRequest {
  const input = message.trim();
  if (input === "폴더 목록") return { tool: "list_entries", path: "" };
  if (/^폴더 목록\s+["“]/u.test(input)) {
    const match = /^폴더 목록\s+(?:"([^"]+)"|“([^”]+)”)$/u.exec(input);
    const path = match?.[1] ?? match?.[2];
    if (!path || !validToolFolder(path)) throw new WorkspaceError(400, "invalid_tool_folder");
    return { tool: "list_entries", path };
  }
  const phrase = (message.match(/"([^"\n]+)"|“([^”\n]+)”/u)?.slice(1).find(Boolean) ?? message).trim();
  if (!phrase || phrase.length > 120 || /[\p{Cc}]/u.test(phrase))
    throw new WorkspaceError(400, "invalid_tool_query");
  return { tool: "search_workspace", query: phrase };
}

export async function workspaceListing(root: RegisteredRoot, path: string, check: () => void,
  record: (row: WorkspaceRead) => void, maxBytes = maxToolResultBytes) {
  let page: Awaited<ReturnType<typeof listToolEntries>>;
  try {
    page = await listToolEntries(root, path, check, maxBytes);
    check();
  } catch (error) {
    record({ tool: "list_entries", path, failed: true });
    throw error;
  }
  record({ tool: "list_entries", path, count: page.entries.length, limited: page.limited });
  return page;
}

export async function workspaceSearchLocation(root: RegisteredRoot, query: string, check: () => void,
  record: (row: WorkspaceRead) => void, matches: "first" | "documents" = "first") {
  const search = { tool: "search_workspace", path: "", query } as const;
  let result: SearchResult | CandidateResult;
  try {
    check();
    const found = await searchWorkspace(root, "", query, check, false, { matches, include: visibleToolEntry });
    check();
    const hits = found.hits.map(({ path, line, version }) => ({ path, line, version }));
    const status = { limited: found.limited, skipped: found.skipped > 0 };
    if (matches === "documents") {
      result = { hits, ...status };
      while (Buffer.byteLength(JSON.stringify(result)) > maxToolResultBytes) {
        if (hits.length === 1) throw new WorkspaceError(413, "tool_result_limit");
        hits.pop();
        result.limited = true;
      }
    } else {
      result = { hit: hits[0] ?? null, ...status };
      if (Buffer.byteLength(JSON.stringify(result)) > maxToolResultBytes) throw new WorkspaceError(413, "tool_result_limit");
    }
  } catch (error) {
    record({ ...search, failed: true });
    throw error;
  }
  record({ ...search, limited: result.limited, skipped: result.skipped, ...("hits" in result
    ? { matched: result.hits.length > 0, hits: result.hits }
    : { matched: !!result.hit, ...(result.hit && { hit: result.hit }) }) });
  return result;
}

export async function readSearchLine(root: RegisteredRoot, search: SearchResult & { hit: SearchLocation },
  check: () => void, record: (row: WorkspaceRead) => void) {
  const hit = search.hit;
  const read: WorkspaceRead = { tool: "read_file", path: hit.path, start: hit.line, end: hit.line, version: hit.version };
  let result: { path: string; line: number; text: string };
  try {
    check();
    const page = await readLines(root, hit.path, hit.line, hit.version, 1);
    check();
    result = { path: hit.path, line: hit.line, text: page.text };
    const bytes = Buffer.byteLength(JSON.stringify(search)) + Buffer.byteLength(JSON.stringify(result));
    if (page.clipped || bytes > maxToolResultBytes) throw new WorkspaceError(413, "tool_result_limit");
  } catch (error) {
    record({ ...read, failed: true });
    throw error;
  }
  record(read);
  return result;
}

export async function readSearchContext(root: RegisteredRoot, search: CandidateResult, candidates: number[],
  check: () => void, record: (row: WorkspaceRead) => void) {
  if (!candidates.length || candidates.length > 2 || new Set(candidates).size !== candidates.length)
    throw new WorkspaceError(400, "invalid_search_candidate");
  const selected = candidates.map(id => {
    const hit = search.hits[id - 1];
    if (!hit) throw new WorkspaceError(400, "invalid_search_candidate");
    return hit;
  });
  const excerpts: { path: string; version: string; line: number; start: number; end: number; totalLines: number;
    truncated: boolean; nextStart: number | null; text: string }[] = [];
  const searchBytes = Buffer.byteLength(JSON.stringify(search));
  for (const hit of selected) {
    const start = Math.max(1, hit.line - 2);
    let end = hit.line;
    try {
      check();
      const page = await readLines(root, hit.path, start, hit.version, hit.line + 3 - start);
      check();
      end = page.end;
      excerpts.push({ ...hit, start, end, totalLines: page.total, truncated: start > 1 || end < page.total,
        nextStart: end < page.total ? end + 1 : null, text: page.text });
      if (page.clipped || searchBytes + Buffer.byteLength(JSON.stringify({ excerpts })) > maxToolResultBytes)
        throw new WorkspaceError(413, "tool_result_limit");
    } catch (error) {
      record({ tool: "read_file", path: hit.path, version: hit.version, start, end, failed: true });
      throw error;
    }
  }
  for (const { path, version, start, end } of excerpts) record({ tool: "read_file", path, version, start, end });
  return { excerpts };
}

// A mock turn performs one directory listing, or a search followed by one version-pinned read.
export async function* mockWorkspaceReply(root: RegisteredRoot, request: MockWorkspaceRequest, check: () => void,
  record: (row: WorkspaceRead) => void) {
  if (request.tool === "list_entries") {
    const page = await workspaceListing(root, request.path, check, record);
    const names = page.entries.map(entry => entry.name + (entry.directory ? "/" : ""));
    const lines = [`폴더 목록 · ${request.path || "작업 폴더"}`, ...names];
    if (!names.length) lines.push("확인한 범위에 표시할 폴더나 문서가 없습니다.");
    if (page.limited) lines.push("탐색 또는 반환 한도에 도달해 일부 항목만 표시했습니다.");
    yield lines.join("\n");
    return;
  }
  const { query } = request;
  const found = await workspaceSearchLocation(root, query, check, record);
  const hit = found.hit;
  if (!hit) {
    yield found.limited || found.skipped
      ? "확인한 문서 범위에서 일치하는 줄을 찾지 못했습니다. 일부 파일은 검색하지 못했습니다."
      : "작업 폴더의 Markdown·텍스트 문서에서 일치하는 줄을 찾지 못했습니다.";
    return;
  }
  const { text } = await readSearchLine(root, found, check, record);
  yield `작업 폴더에서 확인한 원문 · ${hit.path} · ${hit.line}줄\n\n${text}`;
}
