import { isWorkspaceId } from "./sessions.ts";

export interface Project {
  rootKey?: string;
  writable: boolean;
  id: string;
  name: string;
  root: string | null;
}

export function isProjectList(projects: unknown): projects is Project[] {
  if (!Array.isArray(projects)) return false;
  const ids = new Set<string>();
  for (const project of projects) {
    if (!isWorkspaceId(project?.id) || ids.has(project.id) ||
      typeof project.name !== "string" || !project.name.trim() || typeof project.writable !== "boolean" ||
      (project.root !== null && typeof project.root !== "string") ||
      (project.rootKey !== undefined && typeof project.rootKey !== "string")) return false;
    ids.add(project.id);
  }
  return true;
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

export function isWorkspaceCatalog(data: unknown): data is WorkspaceCatalog {
  if (!data || typeof data !== "object" || !("projects" in data) || !isProjectList(data.projects) ||
    !("sections" in data) || !Array.isArray(data.sections) ||
    ("folderPicker" in data && typeof data.folderPicker !== "boolean")) return false;
  const projects = new Set<string>();
  for (const project of data.projects) {
    if ((project.root !== null && !project.root) ||
      (project.rootKey !== undefined && (!project.root || !/^[a-f0-9]{64}$/.test(project.rootKey)))) return false;
    projects.add(project.id);
  }
  const ids = new Set<string>();
  const owners = new Set<string>();
  for (const section of data.sections) {
    if (!isWorkspaceId(section?.id) || ids.has(section.id) || !projects.has(section.projectId) ||
      typeof section.name !== "string" || !section.name.trim()) return false;
    const { stateKey, statePath, stateVersion } = section;
    if (!(stateKey === null && statePath === null && stateVersion === null) &&
      !(isWorkspaceId(stateKey) && statePath && isRelativePath(statePath) &&
        typeof stateVersion === "string" && /^[a-f0-9]{64}$/.test(stateVersion))) return false;
    ids.add(section.id);
    owners.add(section.projectId);
  }
  // Project creation always includes its initial section.
  return owners.size === projects.size;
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

const fileActions = ["tool_list", "tool_search", "tool_read", "entries", "file", "search", "attach", "write", "create", "verify", "root_changed"] as const;
export type FileAction = typeof fileActions[number];
export interface FileActivity {
  projectId: string;
  backup: string|null;
  id: number;
  time: number;
  action: FileAction;
  path: string | null;
  start: number | null;
  end: number | null;
  error: string | null;
}

function isRelativePath(path: unknown) {
  return typeof path === "string" && !/[\\:\p{Cc}]/u.test(path) &&
    path.split("/").every(part => part && part !== "." && part !== "..");
}

export function isFileActivityList(rows: unknown, project: string): rows is FileActivity[] {
  if (!isWorkspaceId(project) || !Array.isArray(rows) || rows.length > 100) return false;
  let previous = Infinity;
  for (const row of rows) {
    if (row?.projectId !== project || !Number.isSafeInteger(row.id) || row.id <= 0 || row.id >= previous ||
      !Number.isSafeInteger(row.time) || row.time < 0 || !Number.isFinite(new Date(row.time).getTime()) ||
      !fileActions.includes(row.action) || (row.path !== null && row.path !== "" && !isRelativePath(row.path)) ||
      (row.error !== null && (typeof row.error !== "string" || !row.error)) ||
      (row.backup !== null && (typeof row.backup !== "string" || !row.backup.endsWith(".bak") ||
        !isWorkspaceId(row.backup.slice(0, -4))))) return false;
    const { start, end } = row;
    if (!(start === null && end === null) &&
      !(Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 1 && end >= start)) return false;
    previous = row.id;
  }
  return true;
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
