import type { FileReference } from "../../../packages/contracts/src/workspace.ts";

export function referenceVersionLabel(ref: FileReference, references: FileReference[], alwaysShow = false) {
  const otherVersions = references.filter(other =>
    other.project === ref.project && other.path === ref.path &&
    other.start === ref.start && other.end === ref.end && other.version !== ref.version);
  if (!alwaysShow && !otherVersions.length) return "";
  const short = ref.version.slice(0, 8);
  const version = otherVersions.some(other => other.version.startsWith(short)) ? ref.version : short;
  return ` · 원본 버전 ${version}`;
}

export function referenceLocation(ref: FileReference) {
  const project = ref.project.replace(/[\r\n]+/g, " ");
  const range = ref.start === ref.end ? `L${ref.start}` : `L${ref.start}-L${ref.end}`;
  const location = `${project} / ${ref.path}#${range}`;
  return { location, line: `- ${location} (첨부 당시 버전 ${ref.version})` };
}
