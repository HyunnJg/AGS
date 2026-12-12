import { panelNames, type PanelPage } from "./panelHistory.ts";
import { WorkspaceIcon } from "./WorkspaceIcon.tsx";

type Shortcut = PanelPage | "web";

export function WorkspaceRail({ active, chat, section, handoff, choose }: {
  active: PanelPage | null;
  chat: boolean;
  section: boolean;
  handoff: boolean;
  choose: (page: Shortcut, opener: HTMLButtonElement) => void;
}) {
  function shortcut(page: Shortcut) {
    const label = page === "web" ? "자료 모음" : panelNames[page];
    return <button type="button" aria-label={`${label} 바로가기`}
      aria-pressed={page === "web" ? undefined : active === page}
      aria-haspopup={page === "web" ? "dialog" : undefined}
      onClick={event => choose(page, event.currentTarget)}>
      <WorkspaceIcon name={page === "references" ? "attach" : page} size={21} />
      <span aria-hidden="true">{label}</span>
    </button>;
  }
  return <fieldset className="workspace-rail" aria-label="작업 바로가기">
    {shortcut("files")}
    {chat && shortcut("references")}
    {section && shortcut("web")}
    {shortcut("knowledge")}
    {chat && shortcut("review")}
    {section && shortcut("checkpoint")}
    {chat && handoff && shortcut("handoff")}
  </fieldset>;
}
