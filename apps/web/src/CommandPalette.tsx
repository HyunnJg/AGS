import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { Project, FileCandidates } from "../../../packages/contracts/src/workspace.ts";
import { isWorkspaceShortcut, type LocalExtension } from "../../../packages/contracts/src/extensions.ts";
import type { Session } from "../../../packages/contracts/src/sessions.ts";
import type { FileStart } from "./ProjectWorkspace.tsx";
import { fileCandidates } from "./ComposerFiles.tsx";
import { railLabels, type Shortcut } from "./rail.ts";
import { WorkspaceIcon } from "./WorkspaceIcon.tsx";
import { originLabel, useSkillList } from "./DocumentSkills.tsx";

const groups = ["전체","명령","작업실","대화","파일","설정","플러그인","절차"] as const;
type Group = typeof groups[number];
type Action = "new" | "tasks" | "records" | "studio" | "image" | "video";
export type Destination =
  | {type:"action"; id:Action}
  | {type:"desktop"; id:"reopen"}
  | {type:"panel"; id:Shortcut}
  | {type:"session" | "settings" | "plugin" | "skill"; id:string}
  | {type:"file"; file:FileStart};
type Entry = {group:Group; label:string; detail?:string; target:Destination};
const fixed:Entry[] = [
  {group:"명령",label:"새 대화",target:{type:"action",id:"new"}},
  {group:"명령",label:"작업 목록",target:{type:"action",id:"tasks"}},
  {group:"명령",label:"기록",target:{type:"action",id:"records"}},
  {group:"작업실",label:"미디어 작업실",detail:"마지막으로 선택한 탭",target:{type:"action",id:"studio"}},
  {group:"작업실",label:"이미지",target:{type:"action",id:"image"}},
  {group:"작업실",label:"영상",target:{type:"action",id:"video"}},
];
const sections = ["AI 제공자","테마","작업 바로가기","모든 대화의 기본값","기억·지식 검색","확장 관리","작업 절차","독립 검토","개발자 API","고급 기능"];
const normalize = (text:string) => text.trim().normalize("NFC").toLowerCase();

function useFiles(token:string, project:Project | undefined, query:string) {
  const [answer,setAnswer] = useState<{key:string; files?:FileCandidates; error?:string}>();
  const projectId = project?.id;
  const root = project?.root;
  const rootKey = project?.rootKey;
  const key = JSON.stringify([projectId,root,rootKey,query]);
  useEffect(() => {
    if (!root || !projectId || !query || !rootKey) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const files = await fileCandidates(token,projectId,{root,query,exact:false},controller.signal);
        if (controller.signal.aborted) return;
        setAnswer(files.rootKey === rootKey ? {key,files} : {key,error:"연결 폴더가 바뀌었습니다. 다시 확인하세요."});
      } catch {
        if (!controller.signal.aborted) setAnswer({key,error:"파일 이름을 찾지 못했습니다. 연결 폴더를 확인하세요."});
      }
    },150);
    return () => {clearTimeout(timer); controller.abort();};
  },[token,projectId,root,rootKey,query,key]);
  return answer?.key === key ? answer : undefined;
}

export function CommandPalette({token,available,sessions,session,project,extensions,workspaceMenu,choose,cancel}:{
  token:string;
  session:string;
  available:Shortcut[];
  sessions:Session[];
  project:Project | undefined;
  extensions:LocalExtension[];
  workspaceMenu:boolean;
  choose:(target:Destination)=>void;
  cancel:()=>void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useId();
  const [text,setText] = useState("");
  const [group,setGroup] = useState<Group>("전체");
  const [cursor,setCursor] = useState<string>();
  const [composing,setComposing] = useState(false);
  const query = text.trim();
  const fileQuery = (group === "전체" || group === "파일") && !composing ? query : "";
  const answer = useFiles(token,project,fileQuery);
  const skills = useSkillList(token,true,session);
  const entries:Entry[] = [...fixed];
  if (workspaceMenu) entries.push({
    group:"작업실",label:"다른 작업실 열기",detail:"최근 작업실 전환 · 폴더에서 선택",
    target:{type:"desktop",id:"reopen"},
  });
  for (const id of available) entries.push({
    group:"명령", target:{type:"panel",id},
    label:railLabels[id],
    ...(id==="web" && {detail:"전체 화면 · 자료 모음 · 검색 · 파일 · 웹 링크"}),
    ...(id==="references" && {detail:"작업 패널 · 첨부 자료"}),
  });
  for (const id of sections) entries.push({group:"설정",label:id,target:{type:"settings",id}});
  for (const item of extensions) {
    if (!item.enabled || !item.available) continue;
    const studio = item.slots.includes("workspace");
    if (studio && (!item.workspaceRecords || !item.fields)) continue;
    const alias = studio && isWorkspaceShortcut(item.values) && item.values.label.trim();
    entries.push({group:"플러그인",label:item.title,detail:studio ? alias || "작업실" : "설정",
      target:{type:studio ? "plugin" : "settings", id:item.id}});
  }
  for (const skill of skills.items ?? []) {
    const resume=skill.resumeStep===undefined ? "" : `이어하기 · ${skill.resumeStep+1}단계 · `;
    entries.push({group:"절차",label:skill.title,detail:`${resume}${originLabel(skill)} · ${skill.name} · ${skill.description}`,
      target:{type:"skill",id:skill.id}});
  }
  for (const chat of sessions) {
    if (!chat.archived) entries.push({group:"대화",label:chat.title,detail:chat.sectionLabel || "미소속",target:{type:"session",id:chat.id}});
  }
  const normalized = normalize(query);
  const terms = normalized.split(/\s+/);
  const results = entries.filter(row => {
    if (group !== "전체" && group !== row.group) return false;
    const value = normalize([row.label,row.detail,row.group].join(" "));
    return terms.every(term => value.includes(term));
  });
  // "프로젝트 파일" also matches words in the description for "프로젝트 자료".
  const exact = results.findIndex(row => row.target.type === "panel" && normalize(row.label) === normalized);
  if (exact > 0) results.unshift(...results.splice(exact,1));
  if (fileQuery && project?.root && answer?.files) {
    for (const path of answer.files.paths) {
      results.push({group:"파일",label:path,detail:project.name,target:{type:"file",file:{
        projectId:project.id,root:project.root,rootKey:answer.files.rootKey,path,
      }}});
    }
  }
  const idOf = ({target}:Entry) => target.type === "file" ? `file:${target.file.path}` : `${target.type}:${target.id}`;
  const index = Math.max(0,results.findIndex(item => idOf(item) === cursor));
  const current = results[index];
  const activeId = current ? `${list}-${index}` : undefined;
  useLayoutEffect(() => {
    const el = dialog.current;
    // Closing a native dialog can reset the selection in the draft or sidebar search.
    const origin = document.activeElement;
    const range = origin instanceof HTMLTextAreaElement || (origin instanceof HTMLInputElement && origin.type === "search")
      ? {input:origin, value:origin.value, start:origin.selectionStart, end:origin.selectionEnd, direction:origin.selectionDirection}
      : undefined;
    el?.showModal();
    input.current?.focus();
    return () => {
      el?.close();
      if (range && document.activeElement === range.input && range.input.value === range.value &&
          range.start !== null && range.end !== null)
        range.input.setSelectionRange(range.start,range.end,range.direction ?? "none");
    };
  },[]);
  useLayoutEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({block:"nearest"});
  },[activeId]);
  const fileNotice = group === "파일" && !project?.root ? "폴더가 연결된 프로젝트 대화에서 파일을 찾을 수 있습니다."
    : group === "파일" && !query ? "연결 폴더의 파일 이름을 입력하세요."
    : fileQuery && project?.root && project.rootKey && !answer ? "파일 이름 검색 중…"
    : answer?.error || (answer?.files?.limited ? "일부 파일만 표시합니다. 검색어를 더 입력하세요." : "");
  return <dialog ref={dialog} aria-label="명령 팔레트" className="command-palette" onCancel={event=>{
    event.preventDefault();
    if (!composing) cancel();
  }}>
    <div className="command-search">
      <WorkspaceIcon name="search" size={21}/>
      <input ref={input} role="combobox" aria-label="명령 검색" autoComplete="off" aria-autocomplete="list"
        data-ags-backup={!composing && current?.target.type==="desktop" ? current.target.id : undefined}
        aria-controls={list} aria-expanded="true" aria-activedescendant={activeId} value={text} maxLength={255}
        placeholder="명령, 대화, 파일 찾기" onChange={e=>{setText(e.target.value);setCursor(undefined);}}
        onCompositionStart={()=>setComposing(true)} onCompositionEnd={()=>setComposing(false)}
        onKeyDown={e=>{
          if (composing || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
          if (e.key === "Enter") {
            e.preventDefault();
            if (current && !e.repeat && (current.target.type!=="desktop" || e.isTrusted)) choose(current.target);
          } else if (current && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();
            setCursor(idOf(results[(index+(e.key === "ArrowDown" ? 1 : -1)+results.length)%results.length]));
          }
        }}/>
      <button type="button" aria-label="명령 팔레트 닫기" onClick={cancel}>닫기</button>
    </div>
    <div className="command-groups">
      {groups.map(name=><button type="button" key={name} aria-pressed={name===group}
        onClick={()=>{setGroup(name);setCursor(undefined);input.current?.focus();}}>{name}</button>)}
    </div>
    <div role="listbox" aria-label="검색 결과" id={list} className="command-list">
      {results.map((row,i)=><button type="button" key={idOf(row)} role="option" tabIndex={-1}
        data-ags-backup={row.target.type==="desktop" ? row.target.id : undefined}
        aria-selected={i===index} id={`${list}-${i}`} onClick={e=>{
          if (row.target.type!=="desktop" || e.isTrusted) choose(row.target);
        }}>
        <span>{row.label}{row.detail && row.detail!==row.label && <small>{row.detail}</small>}</span>
        <small>{row.group}</small>
      </button>)}
    </div>
    <output>{fileNotice || (group==="절차" && (skills.error || (!skills.items && "절차를 찾는 중…"))) ||
      (!current ? "일치하는 항목이 없습니다." : `${results.length}개 · ↑ ↓ 이동 · Enter 열기 · Esc 닫기`)}</output>
  </dialog>;
}
