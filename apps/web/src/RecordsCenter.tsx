import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { providerNames, type ProviderId } from "../../../packages/contracts/src/providers.ts";
import type { Session } from "../../../packages/contracts/src/sessions.ts";
import { CallHistory, type UsagePosition } from "./CallHistory.tsx";
import type { WorkspaceCatalog } from "../../../packages/contracts/src/workspace.ts";
import { api } from "./api.ts";
import { ProjectSelect } from "./ProjectSelect.tsx";
import { WorkspaceActivity } from "./WorkspaceActivity.tsx";

type HistoryPage = "provider" | "logs" | "usage";
export type { UsagePosition } from "./CallHistory.tsx";
export type RecordsTarget = "all" | ProviderId | { project: string };

function ProjectActivityRecords({ token, initialProject }: { token: string; initialProject?: string | null }) {
  const [catalog, setCatalog] = useState<WorkspaceCatalog>();
  const [selected, setSelected] = useState(initialProject);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: A retry requests a fresh project list.
  useEffect(() => {
    const request = new AbortController();
    api(token, "/api/projects", "GET", undefined, request.signal)
      .then(response => response.json())
      .then(data => { if (!request.signal.aborted) setCatalog(data); })
      .catch(e => {
        if (!request.signal.aborted) setError(e instanceof Error ? e.message : "프로젝트 목록을 읽지 못했습니다.");
      });
    return () => request.abort();
  }, [token, attempt]);
  if (error) return <><p role="alert">{error}</p><button type="button" onClick={() => {
    setError("");
    setAttempt(n => n + 1);
  }}>프로젝트 목록 다시 불러오기</button></>;
  if (!catalog) return <output>프로젝트 목록을 불러오는 중…</output>;
  const project = catalog.projects.find(p => p.id === selected) ?? catalog.projects[0];
  if (!project) return <p>등록된 프로젝트가 없습니다.</p>;
  return <>
    <ProjectSelect projects={catalog.projects} projectId={project.id} choose={setSelected} />
    <WorkspaceActivity key={project.id} token={token} project={project.id} />
  </>;
}

export function RecordsCenter({
  token,
  session,
  target,
  memory,
  close,
}: {
  token: string;
  session?: Session;
  target: RecordsTarget;
  memory: RefObject<UsagePosition>;
  close: () => void;
}) {
  const project = typeof target === "object" ? target.project : undefined;
  const provider = typeof target === "string" && target !== "all" ? target : undefined;
  // Direct shortcuts have their own lifetime, including navigation within that dialog.
  const temporary = useRef<UsagePosition>({});
  const position = target === "all" ? memory : temporary;
  const [resumeUsage] = useState(() => position.current.active);
  const [historyPage, setHistoryPage] = useState<HistoryPage | null>(project ? null : provider ? "provider" : resumeUsage ? "usage" : "logs");
  const [activity, setActivity] = useState(Boolean(project));
  const page = activity ? "activity" : historyPage ?? "logs";
  function showHistory(next: HistoryPage) {
    position.current.active = next === "usage";
    setHistoryPage(next);
    setActivity(false);
  }
  const dialog = useRef<HTMLDialogElement>(null);
  const layout = useRef<HTMLDivElement>(null);
  const providerTitle = provider && `${providerNames[provider]} 최근 호출`;
  useLayoutEffect(() => {
    const el = dialog.current;
    el?.showModal();
    if (resumeUsage) el?.querySelector<HTMLButtonElement>('.settings-rail button[aria-pressed="true"]')?.focus();
    return () => el?.close();
  }, [resumeUsage]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Each records page starts at the top of the same scroll area.
  useLayoutEffect(() => {
    if (layout.current) layout.current.scrollTop = 0;
  }, [page]);

  return (
    <dialog
      ref={dialog}
      className="settings-center records-center"
      aria-labelledby="records-title"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <header>
        <h2 id="records-title">기록</h2>
        <button type="button" aria-label={provider || project ? undefined : "기록 닫기"} onClick={close}>
          {project ? "파일로 돌아가기" : provider ? `${providerNames[provider]} 설정으로 돌아가기` : "대화로 돌아가기"}
        </button>
      </header>
      <div className="settings-layout" ref={layout}>
        <fieldset className="settings-rail" aria-label="기록 분류">
          {provider && (
            <button type="button" aria-pressed={page === "provider"} onClick={() => showHistory("provider")}>
              {providerTitle}
            </button>
          )}
          <button type="button" aria-pressed={page === "logs"} onClick={() => showHistory("logs")}>
            호출 로그
          </button>
          <button type="button" aria-pressed={page === "usage"} onClick={() => showHistory("usage")}>
            API 사용량
          </button>
          <button type="button" aria-pressed={activity} onClick={() => { position.current.active = false; setActivity(true); }}>
            프로젝트 활동
          </button>
        </fieldset>
        <section className="settings-detail">
          <h3>{{ provider: providerTitle, logs: "호출 로그", usage: "API 사용량", activity: "프로젝트 활동" }[page]}</h3>
          {historyPage && <div hidden={activity}>
            <CallHistory
              key={historyPage === "provider" ? provider : "all"}
              active={!activity}
              position={position}
              token={token}
              currentSession={session}
              view={historyPage === "usage" ? "usage" : "logs"}
              providerScope={historyPage === "provider" ? provider : undefined}
            />
          </div>}
          {activity && <ProjectActivityRecords token={token} initialProject={project ?? session?.projectId} />}
        </section>
      </div>
    </dialog>
  );
}
