import { useEffect, useEffectEvent, useLayoutEffect, useRef, type RefObject } from "react";
import { isModelSelection } from "../../../packages/contracts/src/providers.ts";
import { isPreset, isWorkspaceId, turnStatusLabels, type Session, type Turn } from "../../../packages/contracts/src/sessions.ts";
import type { SearchLocation, WorkspaceCatalog, WorkspaceRead } from "../../../packages/contracts/src/workspace.ts";
import { type ReadFailure, type ReadState, useRetryableRead } from "./useRetryableRead.ts";

export type StartupList = {
  state: ReadState;
  failure: ReadFailure | undefined;
  attempt: number;
  retry(): void;
};

// Draft restoration removes entries for deleted sessions. Never give it a partial list.
function validSessions(rows: Session[]) {
  const ids = new Set<string>();
  for (const row of rows) {
    if (!isWorkspaceId(row?.id) || ids.has(row.id) || typeof row.title !== "string" ||
      !isModelSelection(row) || !isPreset(row.preset) ||
      (row.archived !== undefined && typeof row.archived !== "boolean") ||
      (row.sectionRevision !== undefined && (!Number.isSafeInteger(row.sectionRevision) || row.sectionRevision < 0)) ||
      (row.projectId != null && !isWorkspaceId(row.projectId)) || (row.sectionId != null && !isWorkspaceId(row.sectionId)) ||
      [row.projectName, row.sectionName, row.sectionLabel].some(name => name != null && typeof name !== "string")) {
      return false;
    }
    ids.add(row.id);
  }
  return true;
}

export function useStartupList<T>(token: string, path: "/api/sessions" | "/api/providers", apply: (rows: T[], signal: AbortSignal) => void | Promise<void>): StartupList {
  return useRetryableRead(token, path, (rows, signal) => {
    if (!Array.isArray(rows) || (path === "/api/sessions" && !validSessions(rows))) throw new Error();
    return apply(rows, signal);
  });
}

export type HistoryResponse = {session: Session; turns: Turn[]};

function validDigest(value: unknown) {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

function validLocation(hit: SearchLocation) {
  return typeof hit?.path === "string" && hit.path.length > 0 && validDigest(hit.version) &&
    Number.isSafeInteger(hit.line) && hit.line > 0;
}

function validWorkspaceRead(read: WorkspaceRead) {
  if (typeof read?.path !== "string" || (read.failed !== undefined && typeof read.failed !== "boolean")) return false;
  switch (read.tool) {
    case "read_file":
      return read.path.length > 0 && validDigest(read.version) && Number.isSafeInteger(read.start) &&
        read.start > 0 && Number.isSafeInteger(read.end) && read.end >= read.start;
    case "list_entries":
      return (read.limited === undefined || typeof read.limited === "boolean") &&
        (read.count === undefined ? read.failed === true : Number.isSafeInteger(read.count) && read.count >= 0);
    case "search_workspace":
      // Older searches may record only a match flag or a single location.
      return read.path === "" && typeof read.query === "string" &&
        [read.matched, read.limited, read.skipped].every(flag => flag === undefined || typeof flag === "boolean") &&
        (read.hit === undefined || validLocation(read.hit)) &&
        (read.hits === undefined || (Array.isArray(read.hits) && read.hits.every(validLocation)));
    default:
      return false;
  }
}

export function checkedHistory(data: HistoryResponse, sessionId: string, previous: readonly Turn[] = []): HistoryResponse {
  if (data?.session?.id !== sessionId || typeof data.session.title !== "string" || !Array.isArray(data.turns)) {
    throw new Error();
  }
  // The server returns the full conversation in insertion order, including any live turn.
  if (previous.some((turn, index) => data.turns[index]?.id !== turn.id)) throw new Error();
  const ids = new Set<string>();
  for (const turn of data.turns) {
    if (typeof turn?.id !== "string" || !turn.id || ids.has(turn.id) || typeof turn.message !== "string" ||
      typeof turn.reply !== "string" || typeof turn.provider !== "string" || typeof turn.model !== "string" ||
      typeof turn.status !== "string" || !Object.hasOwn(turnStatusLabels, turn.status)) throw new Error();
    const { workspaceReads, workspaceSource } = turn;
    if (workspaceReads !== undefined && (!Array.isArray(workspaceReads) || !workspaceReads.every(validWorkspaceRead))) {
      throw new Error();
    }
    if (workspaceSource !== undefined && (!isWorkspaceId(workspaceSource?.project) || !validDigest(workspaceSource.rootKey))) {
      throw new Error();
    }
    ids.add(turn.id);
  }
  return data;
}

function useHistoryRead(token: string, sessionId: string, apply: (data: HistoryResponse) => void, previous?: readonly Turn[]) {
  return useRetryableRead<HistoryResponse>(token, `/api/sessions/${sessionId}`, data => apply(checkedHistory(data, sessionId, previous)));
}

export function StartupHistory({token, sessionId, onReady}: {
  token: string;
  sessionId: string;
  onReady(data: HistoryResponse, resumeDraft: boolean): void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const {state, retry, attempt} = useHistoryRead(token, sessionId, data => {
    onReady(data, button.current?.matches(":focus") ?? false);
  });
  useEffect(() => {
    if ((state === "failed" || state === "slow") && document.activeElement === document.body) {
      button.current?.focus({preventScroll:true});
    }
  }, [state]);
  return <div className="column startup-history">
    {state === "failed"
      ? <p className="startup-notice" role="alert">대화 내용을 불러오지 못했습니다.</p>
      : <output className="startup-notice">{state === "slow" ? "대화 내용을 기다리고 있습니다." : "대화 내용을 불러오고 있습니다."}</output>}
    {(state !== "loading" || attempt > 0) && <button type="button" ref={button} aria-disabled={state === "loading"} onClick={retry}>
      대화 내용 다시 불러오기
    </button>}
  </div>;
}

export function SentHistory({token, sessionId, turnId, previous, onStalled, onReady}: {
  token: string;
  sessionId: string;
  turnId: string;
  previous: readonly Turn[];
  onStalled(): void;
  onReady(data: HistoryResponse, resumeDraft: boolean): void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const {state, retry, attempt} = useHistoryRead(token, sessionId, data => {
    // Another window may have sent a message before this turn reached the server.
    if (!isModelSelection(data.session) || !isPreset(data.session.preset) ||
      (turnId && !data.turns.some((turn, index) => index >= previous.length && turn.id === turnId))) throw new Error();
    onReady(data, button.current?.matches(":focus") ?? false);
  }, previous);
  const stalled = useEffectEvent(onStalled);
  useEffect(() => {
    if (state === "failed" || state === "slow") stalled();
  }, [state]);
  if (state === "loading" && !attempt) return null;
  return <div className="send-controls sent-history">
    {state === "failed"
      ? <span role="alert">저장 기록을 확인하지 못했습니다.</span>
      : <output>{state === "slow" ? "저장 기록 확인이 늦어지고 있습니다." : "저장 기록을 확인하고 있습니다."}</output>}
    <button ref={button} type="button" aria-disabled={state === "loading"} onClick={retry}
      aria-description="메시지를 다시 보내지 않고 저장 기록만 불러옵니다.">
      기록 다시 확인
    </button>
  </div>;
}

export function StartupProjects({token, onCatalog}: {token: string; onCatalog(catalog: WorkspaceCatalog): void}) {
  const button = useRef<HTMLButtonElement>(null);
  const {state, retry, attempt} = useRetryableRead<WorkspaceCatalog>(token, "/api/projects", catalog => {
    // Verify the fields the sidebar needs before replacing the tree built from sessions.
    if (!Array.isArray(catalog?.projects) || !Array.isArray(catalog.sections) ||
      catalog.projects.some(p => typeof p?.id !== "string" || typeof p.name !== "string") ||
      catalog.sections.some(s => typeof s?.id !== "string" || typeof s.projectId !== "string" || typeof s.name !== "string")) {
      throw new Error();
    }
    if (button.current && document.activeElement === button.current) {
      button.current.closest("aside")?.querySelector<HTMLInputElement>(".session-search input")?.focus();
    }
    onCatalog(catalog);
  });
  if (state === "ready" || (state === "loading" && !attempt)) return null;
  return <div className="sidebar-project-retry">
    {state === "failed"
      ? <span role="alert">프로젝트 목록을 불러오지 못했습니다.</span>
      : <output>{state === "slow" ? "프로젝트 목록을 기다리고 있습니다." : "프로젝트 목록을 다시 읽고 있습니다."}</output>}
    <button type="button" aria-disabled={state === "loading"} ref={button} onClick={retry}>
      프로젝트 목록 다시 불러오기
    </button>
  </div>;
}

function modelListNotice(failure: ReadFailure | undefined, inChat = false) {
  if (failure === "connection") return "모델 목록을 받지 못했습니다. 작업실 연결을 확인하세요.";
  if (failure === "response") return "모델 목록 응답을 확인할 수 없습니다.";
  return inChat ? "모델 목록을 불러오지 못해 전송할 수 없습니다." : "모델 목록을 불러오지 못했습니다.";
}

export function StartupModels({providers, input}: {providers: StartupList; input: RefObject<HTMLTextAreaElement | null>}) {
  const {state, attempt, retry} = providers;
  const button = useRef<HTMLButtonElement>(null);
  const resume = useRef(false);
  useLayoutEffect(() => {
    if (document.activeElement !== document.body) return;
    if (state === "failed" || state === "slow") button.current?.focus({preventScroll:true});
    if (state === "ready" && resume.current) input.current?.focus({preventScroll:true});
  }, [state, input]);
  if (state === "ready") return null;
  return <div className="send-controls sent-history">
    {state === "failed"
      ? <span role="alert">{modelListNotice(providers.failure, true)}</span>
      : <output>{state === "slow" ? "모델 목록을 기다리고 있습니다." : "모델 목록을 불러오고 있습니다."}</output>}
    {(state !== "loading" || attempt > 0) && <button ref={button} type="button" aria-disabled={state === "loading"}
      onFocus={() => { resume.current = true; }} onBlur={() => { resume.current = false; }}
      onClick={retry} aria-description="모델 목록만 다시 읽습니다. 작성 중인 메시지는 전송하지 않습니다.">
      다시 불러오기
    </button>}
  </div>;
}

export function StartupLists({ sessions, providers }: { sessions: StartupList; providers: StartupList }) {
  const retry = useRef<HTMLButtonElement>(null);
  const names = (state: StartupList["state"]) => [
    sessions.state === state && "대화 목록",
    providers.state === state && "모델 목록",
  ].filter(Boolean).join("과 ");
  const failed = names("failed");
  const slow = names("slow");
  useEffect(() => {
    if ((failed || slow) && document.activeElement === document.body) retry.current?.focus();
  }, [failed, slow]);

  if (!failed && !slow) return <output>작업실을 열고 있습니다.</output>;
  return <>
    {failed && <p className="startup-notice" role="alert">
      {sessions.state === "failed" ? `${failed}을 불러오지 못했습니다.` : modelListNotice(providers.failure)}
    </p>}
    {slow && <output className="startup-notice">
      {slow}을 기다리고 있습니다.
      <span>{failed ? "버튼을 누르면 두 목록을 다시 읽습니다." : "기다리거나 다시 불러올 수 있습니다."}</span>
    </output>}
    <button ref={retry} type="button" className="primary" onClick={() => {
      sessions.retry();
      providers.retry();
    }}>다시 불러오기</button>
  </>;
}
