import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Turn } from "../../../packages/contracts/src/sessions.ts";
import type { FilePage, WorkspaceRead } from "../../../packages/contracts/src/workspace.ts";
import { api, SearchResultChanged } from "./api.ts";
import { SourceReader } from "./SourceReader.tsx";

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

type SourceProps = {
  token: string;
  source: NonNullable<Turn["workspaceSource"]>;
  location: Omit<Location, "searched" | "end"> & { end?: number };
  resume?: { session: string; checkpoint: string };
};

export function SourceDialog({ close, ...props }: SourceProps & { close: () => void }) {
  const { source, location, resume } = props;
  return <SourceReader title="근거 원문" heading={location.path.split("/").at(-1) || location.path} close={close}>
    <FilePassage key={JSON.stringify([source.project, source.rootKey, location.path, location.version,
      location.start, location.end, resume?.session, resume?.checkpoint])} {...props} />
  </SourceReader>;
}

function FilePassage({ token, source, location, resume }: SourceProps) {
  const [expanded, setExpanded] = useState(false);
  const [result, setResult] = useState<{ expanded: boolean; page: FilePage }>();
  const [error, setError] = useState("");
  const { path, version, start, end } = location;
  const session = resume?.session, checkpoint = resume?.checkpoint;
  useEffect(() => {
    const controller = new AbortController();
    async function open() {
      try {
        const route = session ? `/api/sessions/${session}/resume/source` : `/api/projects/${source.project}/file`;
        const response = await api(token, route, "POST", {
          path, version, start, rootKey: source.rootKey, ...(expanded && { context: true }),
          ...(session ? { checkpoint, end } : { count: end === undefined ? 80 : end - start + 1 }),
        }, controller.signal);
        const data: FilePage = await response.json();
        if (!controller.signal.aborted) {
          setError("");
          setResult({ expanded, page: data });
        }
      } catch (e) {
        if (!controller.signal.aborted) setError(e instanceof SearchResultChanged
          ? "인용 후 원본이 변경됐습니다. 기록한 버전의 원문을 열 수 없습니다."
          : e instanceof Error ? e.message : "원문을 열 수 없습니다.");
      }
    }
    void open();
    return () => controller.abort();
  }, [token, source.project, source.rootKey, path, version, start, end, session, checkpoint, expanded]);
  const page = result?.expanded === expanded ? result.page : undefined;
  const hasContext = end !== undefined && result && (start > 1 || result.page.total > end);
  return <>
    <div className="reader-tools">
      <small>{path.includes("/") && `${path} · `}기록한 버전 {version.slice(0, 8)}</small>
      {hasContext && !error && <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? "앞뒤 문맥 접기" : "앞뒤 문맥 펼치기"}
      </button>}
    </div>
    {error ? <p role="alert">{error}</p> : page ? <>
      {end === undefined ? <pre>{page.text}</pre> : <EvidenceLines page={page} start={start} end={end} />}
      {page.clipped && <small>긴 줄은 앞부분만 표시합니다.</small>}
    </> : <output>원문을 확인하는 중…</output>}
  </>;
}

function EvidenceLines({ page, start, end }: { page: FilePage; start: number; end: number }) {
  const lines = page.text.split("\n");
  function passage(label: string, first: number, last: number, className?: string) {
    if (first > last) return null;
    return <section className={className}>
      <h3>{label} · {first === last ? first : `${first}–${last}`}줄</h3>
      <pre>{lines.slice(first - page.start, last - page.start + 1).join("\n")}</pre>
    </section>;
  }
  return <div className="reader-passages">
    {passage("앞 문맥", page.start, start - 1)}
    {passage("기록한 근거", start, Math.min(end, page.end), "reader-evidence")}
    {passage("뒤 문맥", end + 1, page.end)}
  </div>;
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
