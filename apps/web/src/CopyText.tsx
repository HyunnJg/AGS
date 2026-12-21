import { useEffect, useState } from "react";
import { WorkspaceIcon } from "./WorkspaceIcon.tsx";

const titles = {
  "개발자 키 복사": "발급한 외부 앱 전용 키 복사",
  "코드 복사": "코드 내용만 복사",
  "답변 복사": "현재 답변의 Markdown 텍스트 복사",
  "결과 복사": "완료된 순차 처리의 결과 본문만 복사",
  "인계문 복사": "편집한 인계문을 Markdown으로 복사",
  "상대 경로 복사": "작업 폴더 기준 파일 경로 복사",
  "첨부 위치 복사": "프로젝트 이름, 상대 경로, 줄 범위와 첨부 당시 버전을 한 줄로 복사",
};

export function CopyText({ text, label }: { text: string; label: keyof typeof titles }) {
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState<"copied" | "denied">();
  const showManualLocation = status === "denied" && label === "첨부 위치 복사";
  useEffect(() => {
    if (!status || showManualLocation) return;
    const timeout = setTimeout(() => setStatus(undefined), 4000);
    return () => clearTimeout(timeout);
  }, [status, showManualLocation]);
  async function copy() {
    setStatus(undefined);
    setPending(true);
    try {
      if (window.agsDesktop) {
        if (!await window.agsDesktop.copyText(text)) throw new Error("Copy denied");
      } else {
        await navigator.clipboard.writeText(text);
      }
      setStatus("copied");
    } catch {
      setStatus("denied");
    } finally {
      setPending(false);
    }
  }
  return (
    <>
      <button className="raw-reply" data-ags-copy="" type="button" title={titles[label]} disabled={pending} onClick={() => void copy()}>
        {label === "답변 복사" && <WorkspaceIcon name="copy" size={16}/>}{label}
      </button>
      <output>
        {status === "copied" && "복사했습니다."}
        {status === "denied" && "클립보드에 복사할 수 없습니다. 텍스트를 선택해 직접 복사하세요."}
      </output>
      {showManualLocation && <input aria-label="복사할 첨부 위치" readOnly value={text} onFocus={e => e.currentTarget.select()} />}
    </>
  );
}
