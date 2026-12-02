import type { FileReference } from "../../../packages/contracts/src/workspace.ts";

export function referenceLocation(ref: FileReference) {
  const project = ref.project.replace(/[\r\n]+/g, " ");
  const range = ref.start === ref.end ? `L${ref.start}` : `L${ref.start}-L${ref.end}`;
  const location = `${project} / ${ref.path}#${range}`;
  return { location, line: `- ${location} (첨부 당시 버전 ${ref.version})` };
}
