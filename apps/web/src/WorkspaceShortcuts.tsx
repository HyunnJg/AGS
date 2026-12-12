import { isWorkspaceShortcut, type LocalExtension } from "../../../packages/contracts/src/extensions.ts";

export function workspaceShortcuts(items: LocalExtension[], location: "composer" | "rail") {
  return items.flatMap(item => {
    const values = item.values;
    if (!item.enabled || !item.available || !item.workspaceRecords || !item.fields || !item.slots.includes("workspace") ||
        !isWorkspaceShortcut(values) || (values.placement !== "both" && values.placement !== location)) return [];
    const permissions = ["기록"];
    if (item.permissions.includes("models:invoke")) permissions.push("모델 호출");
    if (item.permissions.includes("draft:insert")) permissions.push("초안 추가");
    return [{id:item.id, title:item.title, label:values.label.trim(), order:values.order,
      path:item.workspaceRecords, permissions:permissions.join(" · ")}];
  }).sort((a,b) => a.order - b.order || a.label.localeCompare(b.label,"ko") || a.id.localeCompare(b.id,"en"));
}

export type ShortcutMenu = {
  items: ReturnType<typeof workspaceShortcuts>;
  disabled: boolean;
  open: (path: string, opener: HTMLButtonElement) => void;
};

export function WorkspaceShortcuts({items, disabled, choose}: Pick<ShortcutMenu,"items"|"disabled"> & {
  choose: (path:string) => void;
}) {
  return <section className="workspace-shortcuts" aria-label="플러그인 작업실">
    <small>플러그인 작업실</small>
    {items.map(item => <button key={item.id} type="button" aria-haspopup="dialog" disabled={disabled}
      aria-label={item.label + " 열기"} aria-description={item.title + " · " + item.permissions}
      onClick={() => choose(item.path)}>
      <span>{item.label}{item.title !== item.label && <small>{item.title}</small>}</span>
      <small>{item.permissions}</small>
    </button>)}
  </section>;
}
