import type { Project } from "../../../packages/contracts/src/workspace.ts";

export function ProjectSelect({ projects, projectId, choose }: {
  projects: Project[];
  projectId: string;
  choose: (id: string) => void;
}) {
  return (
    <label>
      프로젝트 선택
      <select value={projectId} onChange={(e) => choose(e.target.value)}>
        {!projectId && <option value="" disabled>프로젝트 선택</option>}
        {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
    </label>
  );
}
