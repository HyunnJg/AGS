import type { ModelSelection } from "./providers.ts";

export interface CheckpointPlan {
  pending: number;
  count: number;
  selection: string;
  state: "new" | "ready" | "uncertain" | "changed";
  busy: boolean;
  previous?: ModelSelection;
  previousMayCost?: true;
}

export interface CheckpointRange {
  binding: string;
  first: string;
  last: string;
  count: number;
  path: string;
}
export interface CheckpointDraft extends CheckpointRange {
  selection: string;
  sources: { id: string; question: string; reply: string }[];
  omittedFolderReplies?: number;
  summary: string;
}
export const maxSummary = 2400;
export const maxCheckpointTurns = 8;

export interface CheckpointSource {
  summary: string;
  turns: { id: string; message: string; reply: string }[];
}

export interface CompletionRecord {
  text: string;
  path: string;
  version: string;
  start: number;
  end: number;
  excerpt: string;
}

export interface SectionResume {
  checkpoint: { version: string; summary: string | null };
  source: { project: string; rootKey: string };
  state: { path: string; version: string } | null;
  completed: CompletionRecord[];
}

export interface SectionStateWelcome {
  stateFile: { path: string; version: string; text: string | null };
}
