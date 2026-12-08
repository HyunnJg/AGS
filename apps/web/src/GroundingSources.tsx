import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Turn } from "../../../packages/contracts/src/sessions.ts";
import type { FilePage, WorkspaceRead } from "../../../packages/contracts/src/workspace.ts";
import { api, SearchResultChanged } from "./api.ts";
import { ChatDialog } from "./ChatDialog.tsx";

type Location = { path: string; version: string; start: number; end: number; searched: boolean };

function sourceLocations(reads: WorkspaceRead[]) {
  const locations: Location[] = [];
  for (const read of reads) {
    if (read.tool === "read_file" && !read.failed)
      locations.push({ ...read, searched: false });
  }
  for (const read of reads) {
    if (read.tool !== "search_workspace" || read.failed) continue;
    for (const hit of read.hits ?? (read.hit ? [read.hit] : [])) {
      if (!locations.some(l => l.path === hit.path && l.version === hit.version && l.start <= hit.line && hit.line <= l.end))
        locations.push({ ...hit, start: hit.line, end: hit.line, searched: true });
    }
  }
  return locations;
}

function locationLabel({ path, start, end }: Pick<Location, "path" | "start" | "end">) {
  return `${path} · ${start === end ? start : `${start}–${end}`}줄`;
}

export function SourceDialog({ token, source, location, close, resume }: {
  token: string;
  source: NonNullable<Turn["workspaceSource"]>;
  location: Omit<Location, "searched" | "end"> & { end?: number };
  close: () => void;
  resume?: { session: string; checkpoint: string };
}) {
  const [page, setPage] = useState<FilePage>();
  const [error, setError] = useState("");
  const { path, version, start, end } = location;
  const session = resume?.session, checkpoint = resume?.checkpoint;
  useEffect(() => {
    const controller = new AbortController();
    async function open() {
      try {
        const route = session ? `/api/sessions/${session}/resume/source` : `/api/projects/${source.project}/file`;
        const response = await api(token, route, "POST", {
          path, version, start, rootKey: source.rootKey,
          ...(session ? { checkpoint, end } : { count: end === undefined ? 80 : end - start + 1 }),
        }, controller.signal);
        const data: FilePage = await response.json();
        if (!controller.signal.aborted) setPage(data);
      } catch (e) {
        if (!controller.signal.aborted) setError(e instanceof SearchResultChanged
          ? "인용 후 원본이 변경됐습니다. 현재 근거가 필요하면 다시 검색하세요."
          : e instanceof Error ? e.message : "원문을 열 수 없습니다.");
      }
    }
    void open();
    return () => controller.abort();
  }, [token, source.project, source.rootKey, path, version, start, end, session, checkpoint]);
  return <ChatDialog title="근거 원문" close={close}>
    <strong>{end === undefined ? path : locationLabel({ path, start, end })}</strong>
    <p>기록한 버전 {version.slice(0, 8)}</p>
    {error ? <p role="alert">{error}</p> : page ? <>
      <pre>{page.text}</pre>
      {page.clipped && <small>긴 줄은 앞부분만 표시합니다.</small>}
    </> : <output>원문을 확인하는 중…</output>}
  </ChatDialog>;
}

export function GroundingSources({ token, reads, source }: {
  token: string; reads: WorkspaceRead[]; source: Turn["workspaceSource"];
}) {
  const [selected, setSelected] = useState<Location>();
  const sourceOpener = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    if (selected) return;
    const opener = sourceOpener.current;
    sourceOpener.current = null;
    if (opener?.isConnected) opener.focus({preventScroll:true});
  }, [selected]);
  const locations = sourceLocations(reads);
  if (!locations.length) {
    if (reads.some(r => r.tool === "search_workspace" && !r.failed && r.matched === false))
      return <p className="grounding-sources">검색한 범위에서 일치하는 근거를 찾지 못했습니다.</p>;
    return null;
  }
  return <section className="grounding-sources" aria-label="답변 근거">
    <strong>작업 폴더 근거</strong>
    <ul>{locations.map(location => <li key={JSON.stringify([location.path, location.version, location.start, location.end])}>
      <span>{location.searched ? "검색 위치" : "읽은 원문"}</span>{" "}
      {source ? <button type="button" aria-haspopup="dialog" onClick={event => {
        sourceOpener.current = event.currentTarget;
        setSelected(location);
      }}>
        {locationLabel(location)} 원문 열기
      </button> : locationLabel(location)}
    </li>)}</ul>
    {!source && <small>이전 조회 기록에는 원본 폴더 식별 정보가 없습니다. 프로젝트에서 다시 검색하세요.</small>}
    {source && selected && <SourceDialog token={token} source={source} location={selected} close={() => setSelected(undefined)} />}
  </section>;
}
