import { useEffect, useState, type ReactNode } from "react";
import type { Session } from "../../../packages/contracts/src/sessions.ts";
import type { WorkspaceCatalog } from "../../../packages/contracts/src/workspace.ts";
import { ProjectActions, type ProjectAction } from "./ProjectActions.tsx";

type SectionGroup = { name: string; rows: Session[] };
type ProjectGroup = { name: string; sections: Map<string, SectionGroup> };

export function SessionList({ sessions, catalog, current, searching, archived, renderRow, sectionAction, manageProject }: {
  sessions: Session[];
  catalog: WorkspaceCatalog | undefined;
  current?: Session;
  searching: boolean;
  archived: boolean;
  renderRow: (session: Session) => ReactNode;
  sectionAction: (project: string, section: string, label: string, chats: Session[], name: string) => ReactNode;
  manageProject: (project: string, action: ProjectAction, opener: HTMLButtonElement) => void;
}) {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const project = current?.projectId;
  const section = current?.sectionId;
  const currentId = current?.id;
  useEffect(() => {
    if (!currentId || searching) return;
    setCollapsed(previous => {
      const parents = project && section ? [project, section] : ["unassigned"];
      if (!parents.some(key => previous.has(key))) return previous;
      return new Set([...previous].filter(key => !parents.includes(key)));
    });
  }, [currentId, project, section, searching]);

  function group(key: string, name: string, children: ReactNode, action?: ReactNode) {
    const open = !collapsed.has(key);
    return (
      <div key={key} className="session-group">
        <div className="group-heading">
          <button type="button" className="group-toggle" aria-expanded={open} onClick={() => setCollapsed(previous => {
            const next = new Set(previous);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
          })}>{name}</button>
          {action}
        </div>
        {open && <div className="group-children">{children}</div>}
      </div>
    );
  }

  const projects = new Map<string, ProjectGroup>();
  function sectionRows(projectId: string, projectName: string, sectionId: string, sectionName: string) {
    let owner = projects.get(projectId);
    if (!owner) {
      owner = { name: projectName, sections: new Map() };
      projects.set(projectId, owner);
    }
    let bucket = owner.sections.get(sectionId);
    if (!bucket) {
      bucket = { name: sectionName, rows: [] };
      owner.sections.set(sectionId, bucket);
    }
    return bucket.rows;
  }
  const unassigned: Session[] = [];
  if (!searching) {
    for (const row of sessions) {
      if (!row.projectId || !row.sectionId || !row.projectName || !row.sectionName) {
        unassigned.push(row);
        continue;
      }
      sectionRows(row.projectId, row.projectName, row.sectionId, row.sectionName).push(row);
    }
    if (!archived && catalog) {
      const names = new Map(catalog.projects.map(p => [p.id, p.name]));
      for (const item of catalog.sections) {
        const name = names.get(item.projectId);
        if (name) sectionRows(item.projectId, name, item.id, item.name);
      }
    }
  }
  return (
    <nav aria-label="대화 목록" className={projects.size ? "grouped-sessions" : undefined}>
      {(searching || archived) && !sessions.length && <output>일치하는 대화가 없습니다.</output>}
      {projects.size ? <>
        {[...projects].map(([id, owner]) => group(id, owner.name,
          [...owner.sections].map(([key, item]) => group(key, item.name, item.rows.map(renderRow),
            sectionAction(id, key, `${owner.name} / ${item.name}`, item.rows, item.name))),
          <ProjectActions name={owner.name} open={(action, opener) => manageProject(id, action, opener)} />))}
        {unassigned.length > 0 && group("unassigned", "미소속 대화", unassigned.map(renderRow))}
      </> : sessions.map(renderRow)}
    </nav>
  );
}
