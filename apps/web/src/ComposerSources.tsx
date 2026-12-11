import { useId, useRef } from "react";
import type { Session } from "../../../packages/contracts/src/sessions.ts";
import type { WorkspaceCatalog } from "../../../packages/contracts/src/workspace.ts";

const icons = {
  attach: "M20 11 11 20a6 6 0 0 1-8-9l9-9a4 4 0 0 1 6 6l-9 9a2 2 0 0 1-3-3l9-9",
  files: "M3 18V5a1 1 0 0 1 1-1h5l3 3h7a1 1 0 0 1 1 1v2M3 19h16l3-8H6z",
  folder: "M2 18V5a1 1 0 0 1 1-1h6l3 3h9a1 1 0 0 1 1 1v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2M12 10v7m-3.5-3.5h7",
  knowledge: "M3 5q5-2 9 1 4-3 9-1v14q-5-2-9 1-4-3-9-1zM12 6v14",
  web: "M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2",
  move: "M4 4v10a3 3 0 0 0 3 3h13m-5-5 5 5-5 5",
};
type Source = keyof typeof icons;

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
      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={icons[source]} /></svg>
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
