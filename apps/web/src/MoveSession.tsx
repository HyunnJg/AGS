import { useEffect, useState } from "react";
import type { Session } from "../../../packages/contracts/src/sessions.ts";
import type { WorkspaceCatalog } from "../../../packages/contracts/src/workspace.ts";
import { api, changeSessionSection } from "./api.ts";
import { ChatDialog } from "./ChatDialog.tsx";

export function MoveSession({ token, session, running, changed, close }: {
  token: string;
  session: Session;
  running: boolean;
  changed: (session: Session) => void;
  close: () => void;
}) {
  const [source, setSource] = useState(session);
  const [target, setTarget] = useState(session.sectionId ?? "");
  const [catalog, setCatalog] = useState<WorkspaceCatalog>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const request = new AbortController();
    api(token, "/api/projects", "GET", undefined, request.signal).then(r => r.json()).then(data => {
      if (!request.signal.aborted) setCatalog(data);
    }).catch(e => {
      if (!request.signal.aborted) setError(e instanceof Error ? e.message : "섹션 목록을 읽지 못했습니다.");
    });
    return () => request.abort();
  }, [token]);

  async function move() {
    setPending(true);
    setError("");
    try {
      changed(await changeSessionSection(token, source, target || null));
      close();
    } catch (e) {
      setError(e instanceof Error ? e.message : "대화를 이동하지 못했습니다.");
      try {
        const { session: latest } = await (await api(token, `/api/sessions/${source.id}`)).json();
        setSource(latest);
        setTarget(latest.sectionId ?? "");
        changed(latest);
      } catch { /* Keep the original move error visible. */ }
    } finally {
      setPending(false);
    }
  }

  return (
    <ChatDialog title="섹션으로 이동" close={close} pending={pending}>
      <p><strong>{session.title}</strong> · 현재 소속 {source.sectionLabel ?? "미소속"}</p>
      {catalog && catalog.sections.length > 0 && <form className="section-move" onSubmit={e => { e.preventDefault(); void move(); }}>
        <label>이동할 섹션
          <select value={target} disabled={pending} onChange={e => setTarget(e.target.value)}>
            <option value="">미소속 대화</option>
            {catalog.projects.map(project => <optgroup key={project.id} label={project.name}>
              {catalog.sections.filter(s => s.projectId === project.id).map(section =>
                <option key={section.id} value={section.id}>{project.name} / {section.name}</option>)}
            </optgroup>)}
          </select>
        </label>
        {source.sectionId && <small>저장한 구간 요약은 원래 섹션에 남습니다.</small>}
        <button type="submit" className="primary" disabled={pending || running || target === (source.sectionId ?? "")}>이동</button>
      </form>}
      {!catalog && !error && <output>섹션 목록을 읽는 중…</output>}
      {catalog?.sections.length === 0 && <p>작업 패널의 프로젝트 파일에서 프로젝트를 만들면 섹션을 선택할 수 있습니다.</p>}
      {error && <p role="alert">{error}</p>}
    </ChatDialog>
  );
}
