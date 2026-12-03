import { useLayoutEffect, useRef, useState } from "react";
import { providerNames, type ProviderId } from "../../../packages/contracts/src/providers.ts";
import type { Session } from "../../../packages/contracts/src/sessions.ts";
import { CallHistory } from "./CallHistory.tsx";

export function RecordsCenter({
  token,
  session,
  provider,
  close,
}: {
  token: string;
  session?: Session;
  provider?: ProviderId;
  close: () => void;
}) {
  const [page, setPage] = useState<"provider" | "logs" | "usage">(provider ? "provider" : "logs");
  const dialog = useRef<HTMLDialogElement>(null);
  const layout = useRef<HTMLDivElement>(null);
  const providerTitle = provider && `${providerNames[provider]} 최근 호출`;
  useLayoutEffect(() => {
    const el = dialog.current;
    el?.showModal();
    return () => el?.close();
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Each records page starts at the top of the same scroll area.
  useLayoutEffect(() => {
    if (layout.current) layout.current.scrollTop = 0;
  }, [page]);

  return (
    <dialog
      ref={dialog}
      className="settings-center"
      aria-labelledby="records-title"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <header>
        <h2 id="records-title">기록</h2>
        <button type="button" aria-label={provider ? undefined : "기록 닫기"} onClick={close}>
          {provider ? `${providerNames[provider]} 설정으로 돌아가기` : "대화로 돌아가기"}
        </button>
      </header>
      <div className="settings-layout" ref={layout}>
        <fieldset className="settings-rail" aria-label="기록 분류">
          {provider && (
            <button type="button" aria-pressed={page === "provider"} onClick={() => setPage("provider")}>
              {providerTitle}
            </button>
          )}
          <button type="button" aria-pressed={page === "logs"} onClick={() => setPage("logs")}>
            호출 로그
          </button>
          <button type="button" aria-pressed={page === "usage"} onClick={() => setPage("usage")}>
            API 사용량
          </button>
        </fieldset>
        <section className="settings-detail">
          <h3>{page === "provider" ? providerTitle : page === "logs" ? "호출 로그" : "API 사용량"}</h3>
          <CallHistory
            key={page === "provider" ? provider : "all"}
            token={token}
            currentSession={session}
            view={page === "usage" ? "usage" : "logs"}
            providerScope={page === "provider" ? provider : undefined}
          />
        </section>
      </div>
    </dialog>
  );
}
