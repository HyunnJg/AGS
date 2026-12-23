import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { providerNames, type ProviderId } from "../../../packages/contracts/src/providers.ts";
import type { Session } from "../../../packages/contracts/src/sessions.ts";
import { CallHistory, type UsagePosition } from "./CallHistory.tsx";
import { isProjectList, type Project, type WorkspaceCatalog } from "../../../packages/contracts/src/workspace.ts";
import { useRetryableRead } from "./useRetryableRead.ts";
import { ProjectSelect } from "./ProjectSelect.tsx";
import { WorkspaceActivity } from "./WorkspaceActivity.tsx";

type HistoryPage = "provider" | "logs" | "usage";
export type { UsagePosition } from "./CallHistory.tsx";
export type RecordsTarget = "all" | ProviderId | { project: string };

function ProjectActivityRecords({ token, initialProject }: { token: string; initialProject?: string | null }) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [selected, setSelected] = useState(initialProject);
  const picker = useRef<HTMLSelectElement>(null);
  const retry = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const read = useRetryableRead<WorkspaceCatalog>(token, "/api/projects", data => {
    if (!isProjectList(data?.projects)) throw new Error();
    restoreFocus.current = retry.current?.matches(":focus") ?? false;
    setProjects(data.projects);
  });
  useLayoutEffect(() => {
    if (read.state === "ready" && restoreFocus.current) {
      restoreFocus.current = false;
      picker.current?.focus();
    }
  }, [read.state]);

  const ready = read.state === "ready";
  const waiting = read.state === "loading";
  const project = selected == null ? projects[0] : projects.find(p => p.id === selected);
  const missing = ready && !project && selected != null;
  return <>
    {ready && projects.length > 0 &&
      <ProjectSelect ref={picker} projects={projects} projectId={project?.id ?? ""} choose={setSelected} />}
    {ready && !project && !missing && <p>등록된 프로젝트가 없습니다.</p>}
    {(!ready || missing) && <div className="call-read-status">
      {missing ? <p role="alert">지정한 프로젝트가 목록에 없습니다. {projects.length
        ? "목록을 다시 불러오거나 다른 프로젝트를 선택하세요." : "목록을 다시 불러오세요."}</p>
        : read.state === "failed" ? <p role="alert">프로젝트 목록을 불러오지 못했습니다.</p>
        : <output>{waiting ? "프로젝트 목록을 불러오는 중…" : "프로젝트 목록 조회가 지연되고 있습니다."}</output>}
      {(!waiting || read.attempt > 0) &&
        <button type="button" ref={retry} aria-disabled={waiting} onClick={() => { if (!waiting) read.refresh(); }}>
          프로젝트 목록 다시 불러오기
        </button>}
    </div>}
    {ready && project && <WorkspaceActivity key={project.id} token={token} project={project.id} />}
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
          {activity && <ProjectActivityRecords key={project ?? session?.projectId} token={token} initialProject={project ?? session?.projectId} />}
        </section>
      </div>
    </dialog>
  );
}
