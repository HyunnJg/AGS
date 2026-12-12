import { useId, useRef } from "react";
import type { Session } from "../../../packages/contracts/src/sessions.ts";
import type { WorkspaceCatalog } from "../../../packages/contracts/src/workspace.ts";
import { WorkspaceIcon } from "./WorkspaceIcon.tsx";

type Source = "attach" | "files" | "folder" | "knowledge" | "web" | "move";

export function ComposerSources({ session, catalog, disabled, choose }: {
  session: Session;
  catalog: WorkspaceCatalog | undefined;
  disabled: boolean;
  choose: (source: Source, opener: HTMLButtonElement) => void;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDialogElement>(null);
  const connected = catalog?.projects.find(p => p.id === session.projectId)?.root;
  function item(source: Source, label: string) {
    return <button type="button" disabled={disabled} onClick={() => {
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
      }}>
      <small>{session.sectionLabel ?? "미소속 대화"}</small>
      {item("attach","파일 줄 첨부")}
      {session.projectId && session.sectionId ? <>
        {item("files","프로젝트 파일 열기")}
        {item("folder",connected ? "연결 폴더 변경" : "작업 폴더 연결")}
        {item("knowledge","지식 안내도")}
        {item("web","웹 링크 · GitHub")}
      </> : <>
        {item("folder","작업 폴더 연결")}
        {!!catalog?.sections.length && item("move","기존 섹션에 연결")}
        <small>폴더 연결은 새 프로젝트에서 시작합니다. 대화를 섹션에 연결하면 파일과 웹 링크를 열 수 있습니다.</small>
      </>}
    </dialog>
  </>;
}
