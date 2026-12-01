import type { FolderTool } from "../../contracts/src/providers.ts";
import { ProviderError } from "./errors.ts";

export interface FolderArguments {
  query?: string;
  candidates?: number[];
}
export function folderArguments(tool: FolderTool, args: unknown): FolderArguments {
  if (!args || typeof args !== "object" || Array.isArray(args)) throw new ProviderError("provider_failed");
  const keys = Object.keys(args);
  if (tool === "read_search_context") {
    if (keys.length !== 1 || !("candidates" in args) || !Array.isArray(args.candidates))
      throw new ProviderError("provider_failed");
    const ids = args.candidates;
    if (ids.length < 1 || ids.length > 2 || !ids.every(id => Number.isInteger(id) && id >= 1 && id <= 3) ||
        new Set(ids).size !== ids.length) throw new ProviderError("provider_failed");
    return { candidates: ids };
  }
  if (tool !== "search_workspace") {
    if (keys.length) throw new ProviderError("provider_failed");
    return {};
  }
  if (keys.length !== 1 || !("query" in args) || typeof args.query !== "string" || !args.query.trim() ||
      args.query.length > 120 || !args.query.isWellFormed() || /[\p{Cc}]/u.test(args.query))
    throw new ProviderError("provider_failed");
  return { query: args.query.trim() };
}
