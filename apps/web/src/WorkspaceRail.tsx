import { useEffect, useId, useRef } from "react";
import { panelNames, type PanelPage } from "./panelHistory.ts";
import { WorkspaceIcon } from "./WorkspaceIcon.tsx";
import { WorkspaceShortcuts, type ShortcutMenu } from "./WorkspaceShortcuts.tsx";

type Shortcut = PanelPage | "web";

export function WorkspaceRail({ active, chat, section, handoff, referenceCount, choose, plugins }: {
  plugins: ShortcutMenu;
  active: PanelPage | null;
  chat: boolean;
  section: boolean;
  handoff: boolean;
  referenceCount: number | undefined;
  choose: (page: Shortcut, opener: HTMLButtonElement) => void;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const wide = window.matchMedia("(min-width: 1000px)");
    const close = () => {
      if (!wide.matches && menu.current?.matches(":popover-open")) menu.current.hidePopover();
    };
    wide.addEventListener("change",close);
    return () => wide.removeEventListener("change",close);
  },[]);
  function shortcut(page: Shortcut) {
    const label = page === "web" ? "자료 모음" : panelNames[page];
    const count = page === "references" ? referenceCount : undefined;
    return <button type="button" aria-label={`${label} 바로가기`}
      aria-description={count === undefined ? undefined : `첨부 자료 ${count}개`}
      aria-pressed={page === "web" ? undefined : active === page}
      aria-haspopup={page === "web" ? "dialog" : undefined}
      onClick={event => choose(page, event.currentTarget)}>
      <WorkspaceIcon name={page === "references" ? "attach" : page} size={21} />
      {count !== undefined && count > 0 && <small aria-hidden="true" className="reference-count">{count}</small>}
      <span aria-hidden="true">{label}</span>
    </button>;
  }
  return <><fieldset className="workspace-rail" aria-label="작업 바로가기">
    {shortcut("files")}
    {chat && shortcut("references")}
    {section && shortcut("web")}
    {shortcut("knowledge")}
    {chat && shortcut("review")}
    {section && shortcut("checkpoint")}
    {chat && handoff && shortcut("handoff")}
    {plugins.items.length > 0 && <button type="button" aria-label="플러그인 작업실 바로가기"
      ref={trigger} popoverTarget={id} aria-haspopup="dialog" disabled={plugins.disabled}>
      <WorkspaceIcon name="plugins" size={21} />
      <span aria-hidden="true">플러그인 작업실</span>
    </button>}
  </fieldset>
  {plugins.items.length > 0 && <dialog popover="auto" id={id} ref={menu}
    className="workspace-launch-menu" aria-label="플러그인 작업실"
    onToggle={event => {
      if (event.currentTarget.matches(":popover-open")) event.currentTarget.querySelector("button")?.focus({preventScroll:true});
    }}>
    <WorkspaceShortcuts items={plugins.items} disabled={plugins.disabled} choose={path => {
      menu.current?.hidePopover();
      if (trigger.current) plugins.open(path,trigger.current);
    }} />
  </dialog>}
  </>;
}
