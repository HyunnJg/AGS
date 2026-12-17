import { useEffect, useId, useRef } from "react";
import type { PanelPage } from "./panelHistory.ts";
import { railLabels, type RailLayout, type Shortcut } from "./rail.ts";
import { WorkspaceIcon } from "./WorkspaceIcon.tsx";
import { WorkspaceShortcuts, type ShortcutMenu } from "./WorkspaceShortcuts.tsx";

export function WorkspaceRail({ active, available, layout, referenceCount, choose, plugins, customize }: {
  plugins: ShortcutMenu;
  active: PanelPage | null;
  available: Shortcut[];
  layout: RailLayout;
  customize: (opener:HTMLButtonElement) => void;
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
    const label = railLabels[page];
    const count = page === "references" ? referenceCount : undefined;
    return <button key={page} type="button" data-shortcut={page} aria-label={`${label} 바로가기`}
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
    {layout.order.map(page => page !== "plugins"
      ? available.includes(page) && !layout.hidden.includes(page) && shortcut(page)
      : plugins.items.length > 0 && <button key={page} type="button" aria-label="플러그인 작업실 바로가기"
      ref={trigger} popoverTarget={id} aria-haspopup="dialog" disabled={plugins.disabled}>
      <WorkspaceIcon name="plugins" size={21} />
      <span aria-hidden="true">플러그인 작업실</span>
    </button>)}
    <button type="button" className="rail-customize" aria-label="작업 바로가기 설정" aria-haspopup="dialog" onClick={event=>customize(event.currentTarget)}>
      <WorkspaceIcon name="adjust" size={20} /><span aria-hidden="true">작업 바로가기 설정</span>
    </button>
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
