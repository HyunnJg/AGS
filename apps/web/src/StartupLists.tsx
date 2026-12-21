import { useEffect, useEffectEvent, useRef, useState } from "react";
import { isModelSelection } from "../../../packages/contracts/src/providers.ts";
import { isPreset, turnStatusLabels, type Session, type Turn } from "../../../packages/contracts/src/sessions.ts";
import type { WorkspaceCatalog } from "../../../packages/contracts/src/workspace.ts";
import { api } from "./api.ts";

type StartupPath = "/api/sessions" | "/api/providers" | "/api/projects" | `/api/sessions/${string}`;
type StartupList = {
  state: "loading" | "slow" | "failed" | "ready";
  retry(): void;
};

function useStartupRead<T>(token: string, path: StartupPath, apply: (data: T) => void) {
  const [state, setState] = useState<StartupList["state"]>("loading");
  const [attempt, setAttempt] = useState(0);
  const active = useRef<AbortController>(null);
  const accept = useEffectEvent(apply);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Only an explicit retry starts a new read, not the slow notice.
  useEffect(() => {
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    const timer = window.setTimeout(() => setState("slow"), 10_000);
    async function load() {
      try {
        const data = await (await api(token, path, "GET", undefined, signal)).json();
        if (signal.aborted) return;
        accept(data);
        setState("ready");
      } catch {
        if (!signal.aborted) setState("failed");
      } finally {
        clearTimeout(timer);
      }
    }
    void load();
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [token, path, attempt]);
  function retry() {
    if (state !== "failed" && state !== "slow") return;
    active.current?.abort();
    setState("loading");
    setAttempt(previous => previous + 1);
  }
  return { state, retry, attempt };
}

// Only sessions and providers gate the workspace.
export function useStartupList<T>(token: string, path: "/api/sessions" | "/api/providers", apply: (rows: T[]) => void): StartupList {
  return useStartupRead(token, path, rows => {
    if (!Array.isArray(rows)) throw new Error();
    apply(rows);
  });
}

type HistoryResponse = {session: Session; turns: Turn[]};

function useHistoryRead(token: string, sessionId: string, apply: (data: HistoryResponse) => void) {
  return useStartupRead<HistoryResponse>(token, `/api/sessions/${sessionId}`, data => {
    if (data?.session?.id !== sessionId || typeof data.session.title !== "string" || !Array.isArray(data.turns) ||
      data.turns.some(t => typeof t?.id !== "string" || typeof t.message !== "string" ||
        typeof t.reply !== "string" || typeof t.provider !== "string" || typeof t.model !== "string" ||
        !Object.hasOwn(turnStatusLabels, t.status))) throw new Error();
    apply(data);
  });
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

export function SentHistory({token, sessionId, turnId, onStalled, onReady}: {
  token: string;
  sessionId: string;
  turnId: string;
  onStalled(): void;
  onReady(data: HistoryResponse, resumeDraft: boolean): void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const {state, retry, attempt} = useHistoryRead(token, sessionId, data => {
    // An older snapshot must not erase the answer the user just received.
    if (!isModelSelection(data.session) || !isPreset(data.session.preset) ||
      (turnId && !data.turns.some(turn => turn.id === turnId))) throw new Error();
    onReady(data, button.current?.matches(":focus") ?? false);
  });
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
  const {state, retry, attempt} = useStartupRead<WorkspaceCatalog>(token, "/api/projects", catalog => {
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
    {failed && <p className="startup-notice" role="alert">{failed}을 불러오지 못했습니다.</p>}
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
