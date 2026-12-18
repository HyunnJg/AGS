export interface Project {
  rootKey?: string;
  writable: boolean;
  id: string;
  name: string;
  root: string | null;
}
export type ProjectLocation = { kind: "file" | "folder"; path: string };
export type ProjectShortcuts = { favorites: ProjectLocation[]; recentFolders: string[] };
export type RecentRoot = { name: string; root: string };
export const maxProjectShortcuts = 20;
export function canBookmark({ kind, path }: ProjectLocation) {
  const parts = path.split("/");
  return path.length <= 4096 && parts.every((part, i) => !!part && !part.startsWith(".") &&
    ((kind === "file" && i === parts.length - 1) || !["node_modules", "dist"].includes(part.toLowerCase())));
}
export interface Section {
  stateKey: string | null;
  statePath: string | null;
  stateVersion: string | null;
  id: string;
  projectId: string;
  name: string;
}
export interface WorkspaceCatalog {
  folderPicker?: boolean;
  projects: Project[];
  sections: Section[];
}
export interface FolderPreview {
  path: string;
  key: string;
  name: string;
  matches: { sectionId: string; label: string; writable: boolean }[];
}
export type FolderTarget = { writable: boolean } & ({ name: string } | { sectionId: string });
export interface FileCandidates {
  rootKey: string;
  paths: string[];
  limited: boolean;
}
export interface DirectoryPage {
  entries: { name: string; kind: "folder" | "file" }[];
  next: number | null;
}
export interface FilePage {
  version: string;
  start: number;
  end: number;
  total: number;
  text: string;
  clipped: boolean;
}

export interface SearchHit {
  path: string;
  line: number;
  excerpt: string;
  version: string;
  following?: { line: number; excerpt: string };
}
export interface WorkspaceSearch {
  hits: SearchHit[];
  files: number;
  skipped: number;
  limited: boolean;
}
export type SearchLocation = Pick<SearchHit, "path" | "line" | "version">;

export type WorkspaceRead = (
  | { tool: "list_entries"; path: string; count?: number; limited?: boolean }
  | { tool: "search_workspace"; path: ""; query: string; matched?: boolean; limited?: boolean; skipped?: boolean;
      hit?: SearchLocation; hits?: SearchLocation[] }
  | { tool: "read_file"; path: string; version: string; start: number; end: number }
) & { failed?: boolean };

export type FileAction = "tool_list" | "tool_search" | "tool_read" | "entries" | "file" | "search" | "attach" | "write" | "create" | "verify" | "root_changed";
export interface FileActivity {
  backup: string|null;
  id: number;
  time: number;
  action: FileAction;
  path: string | null;
  start: number | null;
  end: number | null;
  error: string | null;
}

export type RecentLocation = { path: string; start: number; end: number };
export type MaterialOverview = ProjectShortcuts & {
  rootKey: string;
  recent: RecentLocation[];
  directory: DirectoryPage;
};

export function recentLocations(rows: FileActivity[]) {
  const locations: RecentLocation[] = [];
  for (const { action, error, path, start, end } of rows) {
    if (action === "root_changed") break;
    if (action !== "attach" || error || !path || start === null || end === null) continue;
    if (locations.some(item => item.path === path && item.start === start && item.end === end)) continue;
    locations.push({ path, start, end });
    if (locations.length === 5) break;
  }
  return locations;
}

export interface ReferenceSourceCheck {
  status: "current" | "changed" | "unavailable";
  linesMatch?: boolean;
  checkedAt: number;
}

export interface FileReference {
  kind: "file" | "knowledge";
  version: string;
  paused: boolean;
  id: string;
  project: string;
  path: string;
  start: number;
  end: number;
  text: string;
}
export const maxReferenceChars = 6000;
export const maxReferences = 8;

export interface WritePreview {
  id: string;
  path: string;
  action: "write" | "create";
  first: number;
  removed: string[];
  added: string[];
}
