import { useEffect, useState } from "react";
import { canBookmark, type Project, type ProjectLocation, type ProjectShortcuts } from "../../../packages/contracts/src/workspace.ts";
import { api } from "./api.ts";
import { WorkspaceIcon } from "./WorkspaceIcon.tsx";

type Props = {
  token: string;
  project: Project;
  choose: (location: ProjectLocation) => void;
};
type Snapshot = ProjectShortcuts & { rootKey: string };
const changed = "ags-project-shortcuts";

function ShortcutList({ data, choose, remove, disabled }: {
  data: Snapshot;
  choose: Props["choose"];
  remove?: (item: ProjectLocation) => void;
  disabled: boolean;
}) {
  const folders = data.favorites.filter(item => item.kind === "folder");
  const files = data.favorites.filter(item => item.kind === "file");
  function group(label: string, items: ProjectLocation[], favorite = true) {
    if (!items.length) return null;
    return <section aria-label={label}>
      <small>{label}</small>
      {items.map(item => <div className="shortcut-row" key={item.path}>
        <button type="button" disabled={disabled} onClick={() => choose(item)}>
          <WorkspaceIcon name={item.kind === "folder" ? "files" : "attach"} size={16} />
          <span>{item.path}{item.kind === "folder" ? "/" : ""}</span>
        </button>
        {remove && favorite && <button type="button" className="shortcut-remove" disabled={disabled}
          aria-label={item.path + " 바로가기 해제"} title="바로가기 해제" onClick={() => remove(item)}>★</button>}
      </div>)}
    </section>;
  }
  return <div className="shortcut-list">
    {group("폴더 즐겨찾기",folders)}
    {group("파일 바로가기",files)}
    {group("최근 폴더",data.recentFolders.map(path => ({kind:"folder",path})),false)}
    {!data.favorites.length && <small>프로젝트 파일에서 폴더나 파일을 열고 ☆를 눌러 추가하세요.</small>}
  </div>;
}

export function LocationShortcuts({ token, project, choose, current, compact = false }: Props & {
  current?: ProjectLocation;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(compact);
  const [data, setData] = useState<Snapshot>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const path = "/api/projects/" + project.id + "/shortcuts";
  const rootKey = project.rootKey;
  const showPin = current && canBookmark(current);
  useEffect(() => {
    if (!open && !showPin) return;
    const controller = new AbortController();
    async function refresh() {
      setError("");
      try {
        const response = await api(token,path,"GET",undefined,controller.signal);
        const snapshot: Snapshot = await response.json();
        if (snapshot.rootKey !== rootKey) throw new Error("연결 폴더가 바뀌었습니다. 작업공간을 다시 열어 주세요.");
        if (!controller.signal.aborted) setData(snapshot);
      } catch (e) {
        if (!controller.signal.aborted) {
          setData(undefined);
          setError(e instanceof Error ? e.message : "바로가기를 불러오지 못했습니다.");
        }
      }
    }
    // The excerpt picker can change a star while the project panel remains open.
    function sync(event: Event) {
      const detail = (event as CustomEvent<{path: string; data: Snapshot}>).detail;
      if (detail.path !== path || detail.data.rootKey !== rootKey) return;
      controller.abort();
      setError("");
      setData(detail.data);
    }
    window.addEventListener(changed,sync);
    void refresh();
    return () => {
      controller.abort();
      window.removeEventListener(changed,sync);
    };
  }, [token,path,rootKey,open,showPin]);

  async function update(item: ProjectLocation, pinned: boolean) {
    setError("");
    setSaving(true);
    try {
      const response = await api(token,path,"PUT",{...item,rootKey,pinned});
      const data: Snapshot = await response.json();
      window.dispatchEvent(new CustomEvent(changed,{detail:{path,data}}));
    } catch (e) {
      setError(e instanceof Error ? e.message : "바로가기를 변경하지 못했습니다.");
    } finally {
      setSaving(false);
    }
  }
  const selected = current && data?.favorites.some(item => item.path === current.path && item.kind === current.kind);
  const label = current?.kind === "file" ? "파일 바로가기" : "폴더 즐겨찾기";
  const list = data ? <ShortcutList data={data} choose={item => { setOpen(false); choose(item); }} disabled={saving}
    remove={compact ? undefined : item => void update(item,false)} /> : !error && <output>불러오는 중…</output>;
  return <div className="location-shortcuts">
    {compact ? list : <>
      <div className="shortcut-controls">
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span>즐겨찾기 · 최근 폴더</span><span aria-hidden="true">{open ? "▴" : "▾"}</span>
        </button>
        {showPin && <button type="button" disabled={!data || saving} aria-pressed={!!selected}
          aria-label={label + (selected ? " 해제" : " 추가")} title={label + (selected ? " 해제" : " 추가")}
          onClick={() => void update(current,!selected)}>
          <span aria-hidden="true">{selected ? "★" : "☆"}</span>{current.kind === "file" ? "바로가기" : "즐겨찾기"}
        </button>}
      </div>
      {open && list}
    </>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
