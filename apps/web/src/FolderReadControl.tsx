import { type Ref, useLayoutEffect, useRef, useState } from "react";
import {
  candidateShareFor, contextShareFor, lineShareFor, providerNames, searchShareFor, workspaceToolModes,
  type ProviderId,
} from "../../../packages/contracts/src/providers.ts";
import type { Session } from "../../../packages/contracts/src/sessions.ts";
import { api } from "./api.ts";

type GrantMode = "default" | NonNullable<ReturnType<typeof searchShareFor | typeof lineShareFor | typeof candidateShareFor | typeof contextShareFor>>;
export type ReadGrant = { scope: string; folder: string; mode: GrantMode };
export type FolderAction = "connect" | "attach" | "model";

function optionsFor(provider: ProviderId) {
  const options: {mode: GrantMode | undefined; short: string; label: string; calls: number; detail: string}[] = [
    {mode:"default", short:"이름만", label:"최상위 이름", calls:2,
      detail:"최상위 폴더와 문서의 이름을 최대 30개까지 보냅니다. 파일 본문은 보내지 않습니다."},
    {mode:searchShareFor(provider), short:"일치 위치", label:"첫 일치 위치", calls:2,
      detail:"하위 폴더의 Markdown·텍스트 문서에서 첫 일치 항목의 상대 경로·줄 번호·버전을 전송합니다."},
    {mode:candidateShareFor(provider), short:"후보 위치", label:"최대 3개 문서의 일치 위치", calls:2,
      detail:"서로 다른 문서에서 첫 일치 줄의 상대 경로·줄 번호·버전만 보냅니다."},
    {mode:lineShareFor(provider), short:"원문 한 줄", label:"첫 일치 줄 원문", calls:3,
      detail:"검색 위치를 전송하고, 모델이 요청하면 해당 버전의 원문 한 줄을 추가로 보냅니다."},
    {mode:contextShareFor(provider), short:"주변 원문", label:"최대 2개 문서의 주변 원문", calls:3,
      detail:"후보 문서 최대 3개의 위치를 보내고, 모델이 고른 최대 2개에서 일치 줄과 앞뒤 두 줄씩을 보냅니다."},
  ];
  return options;
}

export function grantLabel(provider: ProviderId, grant: ReadGrant) {
  if (workspaceToolModes[provider] === "local") return "로컬 폴더 조회";
  const option = optionsFor(provider).find(item => item.mode === grant.mode);
  return `${providerNames[provider]}에 ${option?.label ?? "폴더 정보"} 공유`;
}

export function readStatus(provider: ProviderId, connected: boolean, folder: string | null | undefined) {
  if (!workspaceToolModes[provider]) return "미지원";
  return connected && folder ? "끔" : "연결 필요";
}

export function FolderReadControl({ ref, token, session, folder, connected, grant, apply, navigate }: {
  ref: Ref<HTMLElement>;
  token: string;
  session: Session;
  folder: string | null | undefined;
  connected: boolean;
  grant: ReadGrant | undefined;
  apply: (grant: ReadGrant | undefined) => void;
  navigate: (action: FolderAction) => void;
}) {
  const {provider,model} = session;
  const name = providerNames[provider];
  const supported = workspaceToolModes[provider];
  const local = supported === "local";
  const [mode, setMode] = useState<GrantMode | undefined>(grant?.mode ?? (local ? "default" : undefined));
  const [loading,setLoading] = useState(false);
  const [error,setError] = useState("");
  const request = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => request.current?.abort(), []);
  const options = optionsFor(provider);
  const selected = options.find(option => option.mode && option.mode === mode);
  const status = grant
    ? mode === grant.mode ? "이번 전송 허용" : `${options.find(option => option.mode === grant.mode)?.short} 허용 중`
    : readStatus(provider,connected,folder);

  async function approve() {
    if (!mode || !folder || loading) return;
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError("");
    try {
      const data = await (await api(token, `/api/sessions/${session.id}/workspace-read`, "GET", undefined, controller.signal)).json();
      if (controller.signal.aborted) return;
      if (data.provider !== provider || data.model !== model || data.sectionId !== session.sectionId ||
          data.sectionRevision !== session.sectionRevision || data.folder !== folder) {
        throw new Error("대화 모델이나 연결 폴더가 바뀌었습니다. 새로고침 후 다시 확인하세요.");
      }
      apply({scope:data.scope, folder, mode});
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "폴더 연결을 확인하지 못했습니다.");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  return <section ref={ref} tabIndex={-1} className="read-permission" aria-label="이번 전송의 폴더 읽기">
    <div className="read-heading"><strong>폴더 읽기</strong><span>{status}</span></div>
    {!supported ? <>
      <p>{name} 연결에서는 작업 폴더 자동 조회를 지원하지 않습니다. 파일에서 필요한 줄을 선택해 ‘현재 대화에 첨부’를 누르세요.</p>
      <button type="button" onClick={() => navigate("attach")}>파일 줄 첨부</button>
    </> : !connected ? <>
      <p>{name} 연결을 확인하거나 연결된 모델을 고르세요.</p>
      <button type="button" onClick={() => navigate("model")}>등록 모델 선택</button>
    </> : !session.sectionId || !folder ? <>
      <p>{session.sectionId ? "이 프로젝트에 연결된 작업 폴더가 없습니다." : "미소속 대화입니다. 작업 폴더를 연결하거나 ＋에서 기존 섹션을 고르세요."} 연결한 뒤에도 읽기는 따로 허용해야 합니다.</p>
      <button type="button" onClick={() => navigate("connect")}>작업 폴더 연결</button>
    </> : <>
      <p className="read-target">{local ? "로컬 조회 · 외부 전송 없음" : `외부 공유 · ${name} · ${model}`}</p>
      <p className="read-path">{folder}</p>
      {local ? <>
        <p>목록을 한 번 조회하거나 문구를 한 번 검색해 일치한 한 줄을 읽습니다.</p>
        <p>문구 검색은 “검색어”, 목록 조회는 폴더 목록 또는 폴더 목록 “자료”를 입력하세요.</p>
      </> : <>
        <fieldset disabled={loading}><legend>공유 범위 · API 호출 한도</legend>
          {options.map(option => option.mode && <label key={option.mode}>
            <input type="radio" name="read-scope" checked={option.mode === mode} onChange={() => setMode(option.mode)} />
            {option.label}<small>최대 {option.calls}회</small>
          </label>)}
        </fieldset>
        <p>{selected?.detail ?? "모델이 요청할 때 보낼 범위를 하나 고르세요."}</p>
      </>}
      {error && <p role="alert">{error}</p>}
      <small>허용한 범위는 다음 메시지를 한 번 보내면 해제됩니다.</small>
      <footer>
        {grant && <button type="button" onClick={() => apply(undefined)}>이번 전송 허용 해제</button>}
        {(!grant || mode !== grant.mode) && <button type="button" className="primary" disabled={!mode || loading} onClick={() => void approve()}>
          {loading ? "확인 중…" : grant ? "허용 범위 변경" : "이번 전송에 허용"}
        </button>}
      </footer>
    </>}
  </section>;
}
