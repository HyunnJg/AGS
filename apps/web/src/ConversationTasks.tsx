export type ConversationTask = "folder" | "review" | "checkpoint" | "attach" | "web";

export function ConversationTasks({hasSection, choose}: {
  hasSection: boolean;
  choose: (task: ConversationTask) => void;
}) {
  return <fieldset className="section-tasks" aria-label="현재 대화 작업">
    {hasSection && <button type="button" onClick={() => choose("folder")}>폴더 읽기</button>}
    <button type="button" onClick={() => choose("review")}>독립 검토</button>
    {hasSection && <button type="button" onClick={() => choose("checkpoint")}>구간 요약</button>}
    <button type="button" onClick={() => choose("attach")}>파일 줄 첨부</button>
    {hasSection && <button type="button" onClick={() => choose("web")}>웹 작업공간</button>}
  </fieldset>;
}
