import { useEffect, useState } from "react";
import { panelNames, type PanelPage } from "./panelHistory.ts";

export type Shortcut = PanelPage | "web";
export type RailItem = Shortcut | "plugins";
export const railLabels = { ...panelNames, web:"자료 모음", plugins:"플러그인 작업실" };
export const railOrder: RailItem[] = ["files","references","web","knowledge","review","checkpoint","handoff","plugins"];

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
export const defaultRail: RailLayout = { order: railOrder, hidden: [] };

function readRail(): RailLayout {
  try {
    const {order,hidden} = JSON.parse(localStorage.getItem(key) ?? "null") ?? {};
    if (Array.isArray(order) && order.length === railOrder.length && railOrder.every(id => order.includes(id)) &&
        Array.isArray(hidden) && hidden.length < railOrder.length && hidden.every(id => id !== "plugins" && railOrder.includes(id)) &&
        new Set(hidden).size === hidden.length) return {order,hidden};
  } catch { /* A damaged preference should not hide navigation. */ }
  return defaultRail;
}

export function useRail() {
  const [layout, setLayout] = useState(readRail);
  const [unsaved,setUnsaved] = useState(false);
  useEffect(() => {
    const refresh = (event:StorageEvent) => {
      if (event.key === key || event.key === null) {
        setLayout(readRail());
        setUnsaved(false);
      }
    };
    window.addEventListener("storage", refresh);
    return () => window.removeEventListener("storage", refresh);
  },[]);
  function save(next:RailLayout) {
    setLayout(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
      setUnsaved(false);
    } catch { setUnsaved(true); }
  }
  return {layout,save,unsaved};
}
