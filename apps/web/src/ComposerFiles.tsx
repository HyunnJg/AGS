import { useCallback, useEffect, useId, useRef, useState, type DragEvent, type KeyboardEvent, type RefObject } from "react";
import type { FileCandidates, Project } from "../../../packages/contracts/src/workspace.ts";
import { api } from "./api.ts";
import { desktop } from "./desktop.ts";
import type { FolderDrop } from "./FolderStart.tsx";
import type { FileStart } from "./ProjectWorkspace.tsx";
import { WorkspaceIcon } from "./WorkspaceIcon.tsx";

export type Mention = { draft: string; start: number; end: number };
type Lookup = { query: string; mention?: Mention; droppedPath?: string };

export async function fileCandidates(token:string, projectId:string,
  body:{root:string; query:string; exact:boolean} | {root:string; droppedPath:string}, signal:AbortSignal):Promise<FileCandidates> {
  return (await api(token,`/api/projects/${projectId}/file-names`,"POST",body,signal)).json();
}

function mentionAt(input: HTMLTextAreaElement): Lookup | undefined {
  const { value: draft, selectionStart: end, selectionEnd } = input;
  if (selectionEnd !== end || (end < draft.length && !/\s/.test(draft[end]))) return;
  const match = /(?:^|\s)@([^\s@]{0,255})$/.exec(draft.slice(0, end));
  if (!match) return;
  const query = match[1];
  return { query, mention: { draft, start: end - query.length - 1, end } };
}

export function useComposerFiles({ token, input, project, enabled, openFolder, openFile }: {
  token: string;
  input: RefObject<HTMLTextAreaElement | null>;
  project?: Project;
  enabled: boolean;
  openFolder: (drop?: FolderDrop) => void;
  openFile: (file: FileStart, mention?: Mention) => void;
}) {
  const id = useId();
  const [dragging, setDragging] = useState(false);
  const [lookup, setLookup] = useState<Lookup>();
  const [notice, setNotice] = useState("");
  const [index, setIndex] = useState(0);
  const [answer, setAnswer] = useState<{ lookup: Lookup; files?: FileCandidates; error?: string }>();
  const menu = useRef<HTMLDivElement>(null);
  const projectId = project?.id;
  const root = project?.root;
  const dismiss = useCallback(() => {
    setLookup(undefined);
    setAnswer(undefined);
    setNotice("");
    setDragging(false);
  }, []);
  function start(next?: Lookup) {
    dismiss();
    setIndex(0);
    if (enabled) setLookup(next);
  }
  const scope = useRef({ projectId, root });
  useEffect(() => {
    if (!enabled || scope.current.projectId !== projectId || scope.current.root !== root) dismiss();
    scope.current = { projectId, root };
  }, [enabled, projectId, root, dismiss]);
  useEffect(() => {
    if (!lookup || !projectId || !root || !enabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(async () => {
      try {
        const body = lookup.droppedPath ? {root, droppedPath:lookup.droppedPath}
          : {root, query:lookup.query, exact:!lookup.mention};
        const files = await fileCandidates(token,projectId,body,signal);
        if (!signal.aborted) setAnswer({lookup, files});
      } catch (e) {
        if (!signal.aborted) setAnswer({lookup, error:e instanceof Error ? e.message : "파일을 찾지 못했습니다."});
      }
    }, lookup.mention ? 150 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [lookup, projectId, root, token, enabled]);

  const result = lookup && answer?.lookup === lookup ? answer : undefined;
  const files = result?.files;
  const paths = files?.paths ?? [];
  useEffect(() => {
    if (files?.paths[index]) menu.current?.querySelectorAll('[role="option"]')[index]?.scrollIntoView({block:"nearest"});
  }, [index, files]);
  function choose(path: string) {
    if (!enabled || !files || !projectId || !root) return;
    dismiss();
    openFile({ projectId, root, path, rootKey:files.rootKey }, lookup?.mention);
  }
  function intercept(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return true;
    if (!lookup && !notice) {
      if (!enabled || event.key !== "ArrowDown") return false;
      const next = mentionAt(event.currentTarget);
      if (!next) return false;
      event.preventDefault();
      start(next);
      return true;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      dismiss();
      return true;
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (paths[index]) choose(paths[index]);
      else if (lookup && !root) { dismiss(); openFolder(); }
      else if (!lookup || result) dismiss();
      return true;
    }
    if (paths.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      setIndex(i => (i + paths.length + (event.key === "ArrowDown" ? 1 : -1)) % paths.length);
      return true;
    }
    return false;
  }
  function drop(event: DragEvent<HTMLFormElement>) {
    const data = event.dataTransfer;
    if (!data.types.includes("Files")) return;
    event.preventDefault();
    dismiss();
    if (!enabled) return;
    input.current?.focus();
    if (data.files.length !== 1) return setNotice("파일이나 폴더를 하나씩 놓으세요.");
    const name = data.files[0].name;
    const path = desktop?.droppedPath() ?? "";
    const item = Array.from(data.items).find(i => i.kind === "file");
    if (item?.webkitGetAsEntry?.()?.isDirectory) openFolder({name, path});
    else if (desktop && !path) setNotice("경로를 확인할 수 없습니다. ＋에서 파일을 선택하세요.");
    else start({ query:name, droppedPath:path });
  }
  const message = notice || (!root ? "먼저 작업 폴더를 연결하세요."
    : !result ? "파일을 찾는 중…" : result.error || (!paths.length ? "일치하는 파일이 없습니다." : ""));
  return {
    form: {
      "data-file-drag": dragging || undefined,
      onDragOver(event: DragEvent<HTMLFormElement>) {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = enabled ? "copy" : "none";
        setDragging(enabled);
      },
      onDragLeave(event: DragEvent<HTMLFormElement>) {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
      },
      onDrop: drop,
    },
    changed: (el: HTMLTextAreaElement) => start(mentionAt(el)),
    moved(el: HTMLTextAreaElement) {
      const mention = lookup?.mention;
      if (mention && (el.selectionStart !== mention.end || el.selectionEnd !== mention.end || el.value !== mention.draft)) dismiss();
    },
    intercept,
    inputProps: {
      "aria-autocomplete": "list" as const,
      "aria-controls": paths.length ? id : undefined,
      "aria-activedescendant": paths[index] ? id + "-" + index : undefined,
      onBlur: () => dismiss(),
    },
    menu: enabled && (lookup || notice) && <div className="file-suggestions" ref={menu}>
      <div className="file-suggestions-heading">
        <strong>{lookup?.mention ? "＠ 파일 검색" : lookup ? "놓은 파일 · " + lookup.query : "자료 추가"}</strong>
        <button type="button" tabIndex={-1} aria-label="파일 검색 닫기" onMouseDown={e => e.preventDefault()} onClick={dismiss}>×</button>
      </div>
      {lookup && !lookup.mention && !lookup.droppedPath && root &&
        <small>브라우저에서는 파일명만 확인됩니다. 연결 폴더에서 경로를 선택하세요.</small>}
      <output>{message || paths.length + "개 · 미리보고 줄 선택"}</output>
      {lookup && !root && <button type="button" tabIndex={-1} onMouseDown={e => e.preventDefault()}
        onClick={() => { dismiss(); openFolder(); }}>작업 폴더 연결</button>}
      {!!paths.length && <div role="listbox" id={id} aria-label="연결 폴더 파일">
        {paths.map((path, i) => <button key={path} type="button" tabIndex={-1} role="option"
          id={id + "-" + i} aria-selected={i === index} onMouseDown={e => e.preventDefault()} onClick={() => choose(path)}>
          <WorkspaceIcon name="attach" size={16} />{path}
        </button>)}
      </div>}
      {files?.limited && <small>일부만 검색했습니다. ＋에서 파일을 직접 찾을 수 있습니다.</small>}
    </div>,
  };
}
