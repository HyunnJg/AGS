import type { RefObject } from "react";
import type { MaterialOverview, Project } from "../../../packages/contracts/src/workspace.ts";
import { api } from "./api.ts";

export type DirectoryPagePosition = { path: string; offset: number };
export type MaterialLocation = DirectoryPagePosition & {
  tab: "search" | "files";
  scope: string;
  selected: string;
  top: number;
};

// Only the location is kept by the conversation. The listing belongs to this open dialog.
export type DirectoryNavigation = {
  memory: RefObject<MaterialLocation | undefined>;
  scope: string;
  restored: (MaterialLocation & { overview: MaterialOverview }) | undefined;
};

export async function restoreDirectory(token: string, project: Project, place: MaterialLocation, signal: AbortSignal) {
  const { path, offset, selected } = place;
  const response = await api(token, `/api/projects/${project.id}/materials`, "POST",
    { rootKey: project.rootKey, path, offset }, signal);
  const overview: MaterialOverview = await response.json();
  if (overview.rootKey !== project.rootKey || (offset && !overview.directory.entries.length)) return;
  const missing = selected && !overview.directory.entries.some(entry =>
    entry.kind === "file" && [path, entry.name].filter(Boolean).join("/") === selected);
  return { ...place, overview, ...(missing && { selected: "", top: 0 }) };
}
