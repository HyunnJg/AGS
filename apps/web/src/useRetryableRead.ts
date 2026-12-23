import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import type { WorkflowPath } from "../../../packages/contracts/src/extensions.ts";
import { api, MissingCallLog } from "./api.ts";

type ReadPath = "/api/sessions" | "/api/providers" | "/api/projects" | "/api/settings/call-logs" | `/api/sessions/${string}` |
  "/api/call-logs?usage=1" | `/api/call-logs/${string}` | `/api/usage/monthly?month=${string}` |
  `/api/projects/${string}/activity` | `/api/projects/${string}/sections/${string}/web-links` |
  `${WorkflowPath}/history` | `${WorkflowPath}/history/${string}`;
export type ReadState = "loading" | "slow" | "failed" | "ready";
export type ReadFailure = "connection" | "request" | "response" | "missing";

export function useRetryableRead<T>(token: string, path: ReadPath | null, apply: (data: T, signal: AbortSignal, headers: Headers) => void | Promise<void>, scope?: string) {
  const [state, setState] = useState<ReadState>("loading");
  const [failure, setFailure] = useState<ReadFailure>();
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
      let received = false;
      try {
        const response = await api(token, url, "GET", undefined, signal);
        received = true;
        const data = await response.json();
        if (signal.aborted) return;
        const pending = accept(data, signal, response.headers);
        if (pending) await pending;
        if (!signal.aborted) setState("ready");
      } catch (error) {
        if (!signal.aborted) {
          setFailure(received ? "response" : error instanceof MissingCallLog ? "missing" :
            error instanceof TypeError ? "connection" : "request");
          setState("failed");
        }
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
  return { state, failure: state === "failed" ? failure : undefined, retry, attempt, refresh };
}
