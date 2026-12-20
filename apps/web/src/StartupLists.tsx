import { useEffect, useEffectEvent, useRef, useState } from "react";
import { api } from "./api.ts";

type StartupList = {
  state: "loading" | "slow" | "failed" | "ready";
  retry(): void;
};

// The first two lists gate the workspace. Retrying one must never reapply the other's snapshot.
export function useStartupList<T>(token: string, path: "/api/sessions" | "/api/providers", apply: (rows: T[]) => void): StartupList {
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
        const rows = await (await api(token, path, "GET", undefined, signal)).json();
        if (signal.aborted) return;
        if (!Array.isArray(rows)) throw new Error();
        accept(rows);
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
  return { state, retry };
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
