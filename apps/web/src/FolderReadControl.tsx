import type { RefObject } from "react";
import { createPortal } from "react-dom";
import {
  candidateShareFor, contextShareFor, lineShareFor, providerNames, searchShareFor, workspaceToolModes,
  type ProviderId,
} from "../../../packages/contracts/src/providers.ts";

export type GrantMode = "default" | NonNullable<ReturnType<typeof searchShareFor | typeof lineShareFor | typeof candidateShareFor | typeof contextShareFor>>;
export type ReadGrant = { scope: string; folder: string; mode: GrantMode };

export function FolderReadControl({ dialog, id, provider, grant, loading, disabled, error, toggle, onRevoke }: {
  dialog: RefObject<HTMLDialogElement | null>; id: string; provider: ProviderId; grant: ReadGrant | undefined; loading: boolean; disabled: boolean;
  onRevoke: () => void; error: string; toggle: (mode: GrantMode) => Promise<void>;
}) {
  const name = providerNames[provider];
  const supported = workspaceToolModes[provider];
  const local = supported === "local";
  const options: { mode: GrantMode | undefined; short: string; scopeLabel: string; label: string; detail: string }[] = [
    { mode: "default", short: local ? "로컬 조회" : "이름만", scopeLabel: local ? "로컬 폴더 조회" : "최상위 이름",
      label: local ? "이번 요청에서 작업 폴더 읽기 허용" : `이번 요청에서 최상위 폴더·문서 이름을 ${name}에 공유 허용`,
      detail: local ? "문구 검색은 “검색어”, 목록 조회는 폴더 목록 또는 폴더 목록 “자료”를 입력하세요."
        : `모델이 목록을 요청하면 이름을 전송합니다. ${name} API 호출은 최대 2회입니다.` },
    { mode: searchShareFor(provider), short: "일치 위치", scopeLabel: "첫 일치 위치", label: `이번 요청에서 문서 본문 검색 후 일치 위치를 ${name}에 전송`,
      detail: `하위 폴더의 Markdown·텍스트 문서에서 첫 일치 항목의 상대 경로·줄 번호·버전을 전송합니다. ${name} API 호출은 최대 2회입니다.` },
    { mode: candidateShareFor(provider), short: "후보 위치", scopeLabel: "최대 3개 문서의 일치 위치", label: `이번 요청에서 문서 최대 3개의 일치 위치를 ${name}에 전송`,
      detail: `서로 다른 문서에서 첫 일치 줄의 상대 경로·줄 번호·버전만 보냅니다. ${name} API 호출은 최대 2회입니다.` },
    { mode: lineShareFor(provider), short: "원문 한 줄", scopeLabel: "첫 일치 줄 원문", label: `이번 요청에서 첫 일치 줄의 원문을 ${name}에 공유 허용`,
      detail: `검색 위치를 전송하고, 모델이 요청하면 해당 버전의 원문 한 줄을 추가로 보냅니다. ${name} API 호출은 최대 3회입니다.` },
    { mode: contextShareFor(provider), short: "주변 원문", scopeLabel: "최대 2개 문서의 주변 원문", label: `이번 요청에서 최대 두 문서의 주변 원문을 ${name}에 공유 허용`,
      detail: `후보 문서 최대 3개의 위치를 보내고, 모델이 고른 최대 2개에서 일치 줄과 앞뒤 두 줄씩을 보냅니다. ${name} API 호출은 최대 3회입니다.` },
  ];
  const selected = grant && options.find(option => option.mode === grant.mode);
  const status = loading ? "확인 중" : selected?.short ?? (supported ? "끔" : "미지원");
  return <>
    {selected && <button type="button" className="folder-grant" aria-haspopup="dialog" popoverTarget={id}
      title="폴더 읽기 승인 범위 확인 또는 해제">
      이번 전송 · {local ? selected.scopeLabel : `${name}에 ${selected.scopeLabel} 공유`}
    </button>}
    {createPortal(<dialog ref={dialog} id={id} popover="auto" className="folder-read-options" aria-label="이번 전송의 폴더 읽기">
      <header><strong>이번 전송의 폴더 읽기</strong>
        <button type="button" popoverTarget={id} popoverTargetAction="hide" aria-label="폴더 읽기 옵션 닫기">닫기</button>
      </header>
      <output>폴더 읽기 · {status}{selected && " (이번 전송)"}</output>
      {supported ? options.map(({mode, label}) => mode && <label key={mode}>
        <input type="checkbox" checked={grant?.mode === mode} disabled={disabled || loading}
          onChange={() => void toggle(mode)} />{label}
      </label>) : <p>{name} 연결에서는 작업 폴더 자동 조회를 지원하지 않습니다. 프로젝트에서 파일을 열고 필요한 줄을 선택해 ‘현재 대화에 첨부’를 누르세요.</p>}
      {error && <p role="alert">{error}</p>}
      {selected && <p>{grant?.folder} · {selected.detail}</p>}
      {selected && <button type="button" onClick={onRevoke}>이번 전송 허용 해제</button>}
    </dialog>, document.body)}
  </>;
}
