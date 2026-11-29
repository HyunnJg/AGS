import type { FolderTool } from "../../contracts/src/providers.ts";
import { ProviderError } from "./errors.ts";

export function folderQuery(tool: FolderTool, args: unknown): string | undefined {
  if (!args || typeof args !== "object" || Array.isArray(args)) throw new ProviderError("provider_failed");
  const keys = Object.keys(args);
  if (tool !== "search_workspace") {
    if (keys.length) throw new ProviderError("provider_failed");
    return undefined;
  }
  if (keys.length !== 1 || !("query" in args) || typeof args.query !== "string" || !args.query.trim() ||
      args.query.length > 120 || !args.query.isWellFormed() || /[\p{Cc}]/u.test(args.query))
    throw new ProviderError("provider_failed");
  return args.query.trim();
}
