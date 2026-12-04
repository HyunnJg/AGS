import type { ProjectPage } from "./ProjectWorkspace.tsx";

export type ConversationTool = "review" | "references" | "checkpoint" | "handoff";
export type PanelPage = ConversationTool | ProjectPage;
export const panelNames: Record<PanelPage, string> = {
  files: "프로젝트 파일", activity: "활동 기록", knowledge: "지식 안내도", references: "첨부 자료",
  review: "독립 검토", checkpoint: "구간 요약", handoff: "인수인계 노트",
};

const prefix = "ags-panel:";
export function isProjectPage(page: PanelPage): page is ProjectPage {
  return page === "files" || page === "activity" || page === "knowledge";
}

export function lastPanelPage(id: string): PanelPage {
  try {
    const value = id && sessionStorage.getItem(prefix + id);
    if (value && Object.hasOwn(panelNames, value)) return value as PanelPage;
  } catch { /* The panel can open even when storage is unavailable. */ }
  return "files";
}

export function rememberPanelPage(id: string, page: PanelPage) {
  if (!id) return;
  try { sessionStorage.setItem(prefix + id, page); } catch { /* Navigation still works. */ }
}

export function forgetPanelPage(id: string) {
  try { sessionStorage.removeItem(prefix + id); } catch { /* Storage may be unavailable. */ }
}
