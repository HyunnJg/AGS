import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import type { WorkflowPath } from "../../../packages/contracts/src/extensions.ts";
import { api } from "./api.ts";

type ReadPath = "/api/sessions" | "/api/providers" | "/api/projects" | `/api/sessions/${string}` | `${WorkflowPath}/history` | `${WorkflowPath}/history/${string}`;
export type ReadState = "loading" | "slow" | "failed" | "ready";

export function useRetryableRead<T>(token: string, path: ReadPath | null, apply: (data: T, signal: AbortSignal) => void | Promise<void>, scope?: string) {
  const [state, setState] = useState<ReadState>("loading");
  const [attempt, setAttempt] = useState(0);
  const active = useRef<AbortController>(null);
  const accept = useEffectEvent(apply);
  // biome-ignore lint/correctness/useExhaustiveDependencies: A new scope or attempt starts a fresh read even if the URL is unchanged.
  useEffect(() => {
    setState("loading");
    if (!path) return;
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    const timer = window.setTimeout(() => setState("slow"), 10_000);
    async function load(url: ReadPath) {
      try {
        const data = await (await api(token, url, "GET", undefined, signal)).json();
        if (signal.aborted) return;
        const pending = accept(data, signal);
        if (pending) await pending;
        if (!signal.aborted) setState("ready");
      } catch {
        if (!signal.aborted) setState("failed");
      } finally {
        clearTimeout(timer);
      }
    }
    void load(path);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [token, path, scope, attempt]);
  const refresh = useCallback(() => {
    active.current?.abort();
    setState("loading");
    setAttempt(previous => previous + 1);
  }, []);
  function retry() {
    if (state === "failed" || state === "slow") refresh();
  }
  return { state, retry, attempt, refresh };
}
