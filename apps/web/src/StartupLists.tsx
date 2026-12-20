import { useEffect, useEffectEvent, useRef, useState } from "react";
import { api } from "./api.ts";

type StartupList = {
  state: "loading" | "failed" | "ready";
  retry(): void;
};

// The first two lists gate the workspace. Retrying one must never reapply the other's snapshot.
export function useStartupList<T>(token: string, path: "/api/sessions" | "/api/providers", apply: (rows: T[]) => void): StartupList {
  const [state, setState] = useState<StartupList["state"]>("loading");
  const accept = useEffectEvent(apply);
  useEffect(() => {
    if (state !== "loading") return;
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      try {
        const rows = await (await api(token, path, "GET", undefined, signal)).json();
        if (signal.aborted) return;
        if (!Array.isArray(rows)) throw new Error();
        accept(rows);
        setState("ready");
      } catch {
        if (!signal.aborted) setState("failed");
      }
    }
    void load();
    return () => controller.abort();
  }, [token, path, state]);
  return { state, retry: () => { if (state === "failed") setState("loading"); } };
}

export function StartupLists({ sessions, providers }: { sessions: StartupList; providers: StartupList }) {
  const retry = useRef<HTMLButtonElement>(null);
  const failed = [
    sessions.state === "failed" && "대화 목록",
    providers.state === "failed" && "모델 목록",
  ].filter(Boolean).join("과 ");
  useEffect(() => {
    if (failed && document.activeElement === document.body) retry.current?.focus();
  }, [failed]);

  if (!failed) return <output>작업실을 열고 있습니다.</output>;
  return <>
    <p role="alert">{failed}을 불러오지 못했습니다.</p>
    <button ref={retry} type="button" className="primary" onClick={() => {
      sessions.retry();
      providers.retry();
    }}>다시 불러오기</button>
  </>;
}
