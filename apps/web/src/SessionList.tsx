import { useEffect, useState, type ReactNode } from "react";
import type { Session } from "../../../packages/contracts/src/sessions.ts";

type SectionGroup = { name: string; rows: Session[] };
type ProjectGroup = { name: string; sections: Map<string, SectionGroup> };

export function SessionList({ sessions, current, searching, archived, renderRow }: {
  sessions: Session[];
  current?: Session;
  searching: boolean;
  archived: boolean;
  renderRow: (session: Session) => ReactNode;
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

  function group(key: string, name: string, children: ReactNode) {
    const open = !collapsed.has(key);
    return (
      <div key={key} className="session-group">
        <button type="button" className="group-toggle" aria-expanded={open} onClick={() => setCollapsed(previous => {
          const next = new Set(previous);
          if (next.has(key)) next.delete(key);
          else next.add(key);
          return next;
        })}>{name}</button>
        {open && <div className="group-children">{children}</div>}
      </div>
    );
  }

  const projects = new Map<string, ProjectGroup>();
  const unassigned: Session[] = [];
  if (!searching) {
    for (const row of sessions) {
      if (!row.projectId || !row.sectionId || !row.projectName || !row.sectionName) {
        unassigned.push(row);
        continue;
      }
      let owner = projects.get(row.projectId);
      if (!owner) {
        owner = { name: row.projectName, sections: new Map() };
        projects.set(row.projectId, owner);
      }
      let bucket = owner.sections.get(row.sectionId);
      if (!bucket) {
        bucket = { name: row.sectionName, rows: [] };
        owner.sections.set(row.sectionId, bucket);
      }
      bucket.rows.push(row);
    }
  }
  return (
    <nav aria-label="대화 목록" className={projects.size ? "grouped-sessions" : undefined}>
      {(searching || archived) && !sessions.length && <output>일치하는 대화가 없습니다.</output>}
      {projects.size ? <>
        {[...projects].map(([id, owner]) => group(id, owner.name,
          [...owner.sections].map(([key, item]) => group(key, item.name, item.rows.map(renderRow)))))}
        {unassigned.length > 0 && group("unassigned", "미소속 대화", unassigned.map(renderRow))}
      </> : sessions.map(renderRow)}
    </nav>
  );
}
