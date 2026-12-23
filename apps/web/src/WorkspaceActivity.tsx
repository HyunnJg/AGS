import { fileActivityError } from "./api.ts";
import { useFileActivity } from "./useFileActivity.ts";

const labels = {
  root_changed: "연결 폴더 변경",
  tool_list: "대화 도구 · 폴더 목록",
  tool_search: "대화 도구 · 본문 검색",
  tool_read: "대화 도구 · 파일 읽기",
  entries: "폴더 탐색",
  file: "파일 읽기",
  search: "본문 검색",
  write: "파일 수정",
  create: "파일 생성",
  verify: "첨부 원본 확인",
  attach: "대화에 첨부",
};
export function WorkspaceActivity({ token, project }: { token: string; project: string }) {
  const { rows, state, refresh } = useFileActivity(token, project);
  const waiting = state === "loading";
  const ready = state === "ready";
  return (
    <section aria-label="프로젝트 활동 기록" className="activity-list">
      <div className="call-read-status">
        <button type="button" aria-disabled={waiting} onClick={() => { if (!waiting) refresh(); }}>
          {ready ? "기록 새로고침" : "활동 기록 다시 불러오기"}
        </button>
        {!ready && (state === "failed" ? <p role="alert">활동 기록을 불러오지 못했습니다.</p>
          : <output>{waiting ? "활동 기록을 불러오는 중…" : "활동 기록 조회가 지연되고 있습니다."}</output>)}
        {!ready && !!rows?.length && <small>이전 기록을 표시합니다.</small>}
      </div>
      {ready && rows?.length === 0 && <p>아직 파일 활동이 없습니다.</p>}
      {rows && (
        <ol>
          {rows.map((r) => (
            <li key={r.id}>
              <strong>{labels[r.action]}</strong> ·{" "}
              {r.error
                ? r.error === "write_pending"
                  ? "결과 확인 필요"
                  : r.error === "search_cancelled"
                    ? "중단"
                    : "실패"
                : "완료"}
              <time dateTime={new Date(r.time).toISOString()}>
                {new Date(r.time).toLocaleString("ko-KR")}
              </time>
              {r.path !== null && (
                <span>
                  {r.path || "작업 폴더"}
                  {r.start !== null && ` · ${r.start}–${r.end}줄`}
                </span>
              )}
              {r.backup && <small>직전 백업 · backups/{r.backup}</small>}
              {r.error && <small>{fileActivityError(r.error)}</small>}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
