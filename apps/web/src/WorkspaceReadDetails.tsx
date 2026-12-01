import type { WorkspaceRead } from "../../../packages/contracts/src/workspace.ts";

function searchLabel(read: Extract<WorkspaceRead, { tool: "search_workspace" }>) {
  const label = `본문 검색 · “${read.query}”`;
  if (read.failed) return label;
  if (read.hits?.length) return `${label} · 후보 문서 ${read.hits.length}개`;
  if (read.hit) return `${label} · ${read.hit.path} · ${read.hit.line}줄`;
  return `${label} · ${read.matched ? "일치" : "확인한 범위에 일치 없음"}`;
}

export function WorkspaceReadDetails({ reads }: { reads: WorkspaceRead[] }) {
  if (!reads.length) return null;
  return <details>
    <summary>작업 폴더 조회 · {reads.length}회</summary>
    <ol>{reads.map(read => <li key={`${read.tool}-${read.path}`}>
      {read.tool === "list_entries"
        ? `폴더 목록 · ${read.path || "작업 폴더"}${read.failed ? "" : ` · ${read.count}개`}${read.limited ? " · 범위 제한" : ""}`
        : read.tool === "search_workspace"
        ? `${searchLabel(read)}${read.limited ? " · 범위 제한" : ""}`
        : `파일 읽기 · ${read.path} · ${read.start}–${read.end}줄`}
      {read.tool === "search_workspace" && read.skipped && " · 일부 항목을 검색하지 못함"}
      {read.failed && " · 실패"}
      {read.tool === "search_workspace" && !!read.hits?.length && <ul>{read.hits.map(hit =>
        <li key={hit.path}>{hit.path} · {hit.line}줄 · 버전 {hit.version.slice(0, 8)}</li>)}</ul>}
    </li>)}</ol>
  </details>;
}
