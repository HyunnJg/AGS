import { useLayoutEffect } from "react";

type Resume = {
  version: 1;
  session: string;
  drafts: [string, string][];
  theme: string | null;
  palette: string | null;
  width: string | null;
  rail?: string | null;
};

declare global {
  interface Window {
    agsDesktop?: {
      droppedPath(): string;
      restore(): Resume | null;
      save(state: Resume): boolean;
      copyText(text: string): Promise<boolean> | false;
    };
  }
}

export const desktop = window.agsDesktop;
export const restored = desktop?.restore();

// Only restore the allowlisted display settings.
if (restored) {
  try {
    for (const [key, value] of Object.entries({
      "ags-theme": restored.theme, "ags-palette": restored.palette, "ags-chat-width": restored.width,
      "ags-rail": restored.rail ?? null,
    })) {
      if (value !== null) localStorage.setItem(key, value);
    }
  } catch { /* Display storage must not block access to drafts. */ }
}

function displaySettings() {
  try {
    return {
      theme: localStorage.getItem("ags-theme"), palette: localStorage.getItem("ags-palette"),
      width: localStorage.getItem("ags-chat-width"),
      rail: localStorage.getItem("ags-rail"),
    };
  } catch {
    return { theme: restored?.theme ?? null, palette: restored?.palette ?? null, width: restored?.width ?? null, rail: restored?.rail ?? null };
  }
}

export function useDesktopResume(ready: boolean, session: string, drafts: Record<string, { text: string }>) {
  useLayoutEffect(() => {
    const bridge = desktop;
    if (!bridge || !ready) return;
    const save = (event: BeforeUnloadEvent) => {
      try {
        const entries: [string, string][] = [];
        for (const [id, draft] of Object.entries(drafts)) {
          if (draft.text) entries.push([id, draft.text]);
        }
        if (bridge.save({ version: 1, session, drafts: entries, ...displaySettings() })) return;
      } catch { /* Let the native confirmation protect unsaved edits on IPC/storage errors. */ }
      event.preventDefault();
    };
    window.addEventListener("beforeunload", save);
    return () => window.removeEventListener("beforeunload", save);
  }, [ready, session, drafts]);
}
