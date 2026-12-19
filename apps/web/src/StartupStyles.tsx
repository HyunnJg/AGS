import { useEffect, useRef, useState, type ReactNode } from "react";

function stylesApplied() {
  // A successful HTTP response can still contain an empty or incomplete stylesheet.
  return getComputedStyle(document.documentElement).getPropertyValue("--ags-styles-ready").trim() === "1";
}

export function StartupStyles({ children }: { children: ReactNode }) {
  const [state, setState] = useState<"ready" | "loading" | "failed">(() => stylesApplied() ? "ready" : "loading");
  const retry = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (state === "failed") retry.current?.focus();
    if (state !== "loading") return;
    let link: HTMLLinkElement | undefined;
    function load() {
      if (stylesApplied()) {
        setState("ready");
        return;
      }
      // Replace only the local entry stylesheet. Never reload the page or repeat an API call.
      const previous = document.querySelector('link[rel="stylesheet"][href="/app.css"]');
      link = document.createElement("link");
      link.rel = "stylesheet";
      link.crossOrigin = "anonymous";
      link.href = "/app.css";
      link.onload = () => setState(stylesApplied() ? "ready" : "failed");
      link.onerror = () => setState("failed");
      if (previous) previous.replaceWith(link);
      else document.head.append(link);
    }
    // Give the original request a chance to finish before making the one automatic retry.
    if (document.readyState === "complete") load();
    else window.addEventListener("load", load, {once:true});
    return () => {
      window.removeEventListener("load", load);
      if (link) {
        link.onload = null;
        link.onerror = null;
      }
    };
  }, [state]);

  if (state === "ready") return children;
  if (state === "loading") return <output>작업실 화면을 준비하고 있습니다.</output>;
  return <main>
    <h1>AGS 작업실</h1>
    <p role="alert">화면 스타일을 불러오지 못했습니다. 다시 시도해도 문제가 계속되면 AGS를 다시 실행하세요.</p>
    <button ref={retry} type="button" onClick={() => setState("loading")}>화면 스타일 다시 불러오기</button>
  </main>;
}
