import { useId, useRef, useState } from "react";
import type { Session } from "../../../packages/contracts/src/sessions.ts";
import type { WorkspaceCatalog } from "../../../packages/contracts/src/workspace.ts";
import { WorkspaceIcon } from "./WorkspaceIcon.tsx";
import { LocationShortcuts } from "./ProjectShortcuts.tsx";
import { RecentAttachments } from "./RecentProjectLocations.tsx";
import { WorkspaceShortcuts, type ShortcutMenu } from "./WorkspaceShortcuts.tsx";
import type { FileStart } from "./ProjectWorkspace.tsx";

type Source = "attach" | "folder" | "web" | "move";

export function ComposerSources({ token, session, catalog, disabled, choose, openLocation, plugins }: {
  plugins: ShortcutMenu;
  token: string;
  openLocation: (file: FileStart, opener: HTMLButtonElement) => void;
  session: Session;
  catalog: WorkspaceCatalog | undefined;
  disabled: boolean;
  choose: (source: Source, opener: HTMLButtonElement) => void;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDialogElement>(null);
  const project = catalog?.projects.find(p => p.id === session.projectId);
  const [shortcuts, setShortcuts] = useState(false);
  const switcher = useRef<HTMLButtonElement>(null);
  function showShortcuts(value: boolean) {
    setShortcuts(value);
    requestAnimationFrame(() => switcher.current?.focus());
  }
  function preview(location: Pick<FileStart, "path" | "folder" | "range">) {
    if (disabled || !trigger.current || !project?.root || !project.rootKey) return;
    menu.current?.hidePopover();
    openLocation({projectId:project.id, root:project.root, rootKey:project.rootKey, ...location},trigger.current);
  }
  function item(source: Source, label: string) {
    return <button type="button" data-source={source} disabled={disabled} onClick={() => {
      menu.current?.hidePopover();
      if (trigger.current) choose(source, trigger.current);
    }}>
      <WorkspaceIcon name={source} size={18} />
      {label}
    </button>;
  }
  return <>
    <button ref={trigger} type="button" className="add-source" aria-label="자료 추가" title="자료 추가"
      aria-haspopup="dialog" popoverTarget={id} disabled={disabled}>
      <svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20" stroke="currentColor"
        strokeWidth="1.8" strokeLinecap="round"><path d="M3 10h14M10 3v14" /></svg>
    </button>
    <dialog ref={menu} id={id} popover="auto" className="composer-sources" aria-label="자료 추가"
      onToggle={e => {
        if (e.currentTarget.matches(":popover-open")) e.currentTarget.querySelector("button")?.focus({preventScroll:true});
        else setShortcuts(false);
      }}>
      <small>{session.sectionLabel ?? "미소속 대화"}</small>
      {shortcuts && project?.root && project.rootKey ? <>
        <button ref={switcher} type="button" onClick={() => showShortcuts(false)}>← 자료 추가</button>
        <RecentAttachments key={project.id + project.rootKey} inline token={token} project={project.id}
          openFile={({path,start,end}) => preview({path,range:{start,end}})} />
        <LocationShortcuts key={"shortcuts-" + project.id + project.rootKey} compact token={token} project={project}
          choose={item => preview({path:item.path,folder:item.kind === "folder"})} />
      </> : <>
        {item("attach","파일 줄 첨부")}
        {session.projectId && session.sectionId ? <>
          {project?.root && project.rootKey ? <button type="button" ref={switcher} disabled={disabled}
            onClick={() => showShortcuts(true)}><WorkspaceIcon name="star" size={18} />최근 자료 · 즐겨찾기</button>
            : item("folder","작업 폴더 연결")}
          {item("web","프로젝트 자료")}
        </> : <>
          {item("folder","작업 폴더 연결")}
          {!!catalog?.sections.length && item("move","기존 섹션에 연결")}
          <small>폴더를 고르면 새 프로젝트를 만들거나 연결된 섹션을 선택할 수 있습니다.</small>
        </>}
        {plugins.items.length > 0 && <WorkspaceShortcuts items={plugins.items} disabled={disabled || plugins.disabled}
          choose={path => {
            menu.current?.hidePopover();
            if (trigger.current) plugins.open(path,trigger.current);
          }} />}
      </>}
    </dialog>
  </>;
}
