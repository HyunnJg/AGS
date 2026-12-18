import { useState } from "react";
import type { Session } from "../../../packages/contracts/src/sessions.ts";
import type { FileReference, Project, Section } from "../../../packages/contracts/src/workspace.ts";
import { ApprovedSummary } from "./ApprovedSummary.tsx";
import { CheckpointSourceDialog } from "./CheckpointSourceDialog.tsx";
import { EmbeddingComparison } from "./EmbeddingSearch.tsx";
import { MaterialSplit } from "./MaterialSplit.tsx";
import { MemoryComparison, useMemoryCandidates } from "./MemoryComparison.tsx";
import { MaterialFileSearch } from "./ProjectWorkspace.tsx";
import type { SearchReturn } from "./WorkspaceSearch.tsx";
import type { DirectoryNavigation } from "./material-location.ts";

// Mount on first selection only. Hidden pages retain form values, scroll and results.
export function useMaterialTabs<T extends string>(initial: T) {
  // The default follows the project lookup only until the user picks a tab.
  const [selection,setSelection] = useState<{tab:T; visited:Set<T>}>();
  const tab = selection?.tab ?? initial;
  const visited = selection?.visited ?? new Set([tab]);
  function show(next:T) {
    setSelection({tab:next, visited:visited.has(next) ? visited : new Set(visited).add(next)});
  }
  return {tab,show,visited};
}

export function MaterialSummaries({token, session, edit}: {
  token: string; session: string; edit: () => void;
}) {
  const {data, error} = useMemoryCandidates(token,session);
  const [source,setSource] = useState("");
  return <>
    <MaterialSplit label="구간 요약" list={(selected,select) => <>
      <h3>승인한 구간 요약</h3>
      <p>이 섹션의 최근 저장 기록 8건 중 원본과 일치하는 요약입니다.</p>
      <button type="button" onClick={edit}>구간 요약 작성</button>
      {error && <p role="alert">{error}</p>}
      {!data && !error && <output>요약 확인 중…</output>}
      {data && !data.candidates.length && <p>확인 가능한 요약이 없습니다.</p>}
      {data?.candidates.map(row => <button type="button" key={row.id} className="material-ref"
        aria-current={row.id===selected || undefined} onClick={()=>select(row.id)}>
        <strong>{row.savedAt === null ? "저장 시각 미상" : new Date(row.savedAt).toLocaleString()}</strong>
        <span>{row.summary.slice(0,120)}</span>
      </button>)}
    </>} detail={id=>{
      const row=data?.candidates.find(c=>c.id===id);
      return row && <>
        <header className="summary-origin">
          <strong>승인한 요약 · {row.version.slice(0,8)}</strong>
          <button type="button" aria-haspopup="dialog" onClick={()=>setSource(row.version)}>원본 대화 열기</button>
        </header>
        <ApprovedSummary text={row.summary} />
      </>;
    }}/>
    {source && <CheckpointSourceDialog token={token} sessionId={session} version={source} close={()=>setSource("")}/>}
  </>;
}

const targets = [["file","파일 내용"],["excerpt","첨부 발췌"],["memory","섹션 기억"]] as const;

export function MaterialSearch({token,session,scope,refs,openFiles,searchReturn}: {
  searchReturn: SearchReturn;
  token: string; session: Session; refs: FileReference[]; openFiles: () => void;
  scope: {project:Project;section:Section;directory:DirectoryNavigation};
}) {
  const {tab,show,visited}=useMaterialTabs<typeof targets[number][0]>("file");
  return <div className="material-search">
    <fieldset aria-label="검색 대상">
      {targets.map(([key,label])=><button key={key} type="button" aria-pressed={tab===key}
        onClick={()=>show(key)}>{label}</button>)}
    </fieldset>
    <div className="material-page" hidden={tab!=="file"}>
      {scope.project.root ? <MaterialFileSearch key={scope.project.rootKey} token={token} session={session} {...scope} searchReturn={searchReturn}/>
        : <p className="material-empty">작업 폴더를 연결하면 파일 내용을 검색할 수 있습니다.</p>}
    </div>
    <div className="material-page material-ranking" hidden={tab!=="excerpt"}>
      {visited.has("excerpt") && (refs.length
        ? <EmbeddingComparison token={token} session={session.id} refs={refs}/>
        : <div className="material-empty"><p>먼저 대화에 자료를 첨부하세요.</p>
          <button type="button" onClick={openFiles}>파일에서 줄 고르기</button></div>)}
    </div>
    <div className="material-page material-ranking" hidden={tab!=="memory"}>
      {visited.has("memory") && <MemoryComparison token={token} session={session.id}/>}
    </div>
  </div>;
}
