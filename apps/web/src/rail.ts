import { useEffect, useState } from "react";
import { panelNames, type PanelPage } from "./panelHistory.ts";

export type Shortcut = PanelPage | "web";
export type RailItem = Shortcut | "plugins";
export const railLabels = { ...panelNames, web:"프로젝트 자료", references:"현재 대화 첨부", plugins:"플러그인 작업실" };
export const railOrder: RailItem[] = ["web","files","references","review","checkpoint","handoff","knowledge","plugins"];

export function railIcon(page: RailItem) {
  if (page === "web") return "materials";
  return page === "references" ? "attach" : page;
}

export function availableShortcuts(chat:boolean, section:boolean, handoff:boolean) {
  return railOrder.filter((id): id is Shortcut => {
    switch (id) {
      case "references": case "review": return chat;
      case "web": case "checkpoint": return section;
      case "handoff": return chat && handoff;
      case "plugins": return false;
      default: return true;
    }
  });
}

const key = "ags-rail";
export type RailLayout = { order: RailItem[]; hidden: Shortcut[] };
const projectRail: RailLayout = { order: railOrder, hidden: ["files","knowledge"] };
const unscopedRail: RailLayout = { order: railOrder, hidden: ["knowledge"] };

function readRail(): RailLayout | undefined {
  try {
    const {order,hidden} = JSON.parse(localStorage.getItem(key) ?? "null") ?? {};
    if (Array.isArray(order) && order.length === railOrder.length && railOrder.every(id => order.includes(id)) &&
        Array.isArray(hidden) && hidden.length < railOrder.length && hidden.every(id => id !== "plugins" && railOrder.includes(id)) &&
        new Set(hidden).size === hidden.length) return {order,hidden};
  } catch { /* A damaged preference should not hide navigation. */ }
  return undefined;
}

export function useRail(inSection: boolean) {
  const [custom, setCustom] = useState(readRail);
  const layout = custom ?? (inSection ? projectRail : unscopedRail);
  const [unsaved,setUnsaved] = useState(false);
  useEffect(() => {
    const refresh = (event:StorageEvent) => {
      if (event.key === key || event.key === null) {
        setCustom(readRail());
        setUnsaved(false);
      }
    };
    window.addEventListener("storage", refresh);
    return () => window.removeEventListener("storage", refresh);
  },[]);
  function save(next?:RailLayout) {
    setCustom(next);
    try {
      if (next) localStorage.setItem(key, JSON.stringify(next));
      else localStorage.removeItem(key);
      setUnsaved(false);
    } catch { setUnsaved(true); }
  }
  return {layout,save,unsaved};
}
