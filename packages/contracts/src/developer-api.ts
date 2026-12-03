import type { FileReference } from "./workspace.ts";

export const developerExcerptsPath = "/api/developer/v1/excerpts";
export interface DeveloperKey {
  id: string;
  name: string;
  createdAt: number;
  sessionTitle: string;
  excerpts: Pick<FileReference, "id" | "project" | "path" | "start" | "end" | "paused">[];
}
