export const providerNames = {
  mock: "로컬 mock",
  openrouter: "OpenRouter",
  openai: "OpenAI",
  anthropic: "Anthropic (Claude)",
  gemini: "Google Gemini",
  voyage: "Voyage AI",
  custom: "사용자 지정 API",
} as const;
export type ProviderId = keyof typeof providerNames;
export type ProviderRole = "chat" | "embedding" | "speech" | "image" | "video";
export const providerRoles = {
  openai:     { chat:true,  embedding:true, speech:true, image:true, video:false },
  gemini:     { chat:true,  embedding:true, speech:false, image:false, video:true },
  voyage:     { chat:false, embedding:true, speech:false, image:false, video:false },
  openrouter: { chat:true,  embedding:true, speech:false, image:false, video:false },
  custom:     { chat:true,  embedding:true, speech:false, image:false, video:false },
  anthropic:  { chat:true,  embedding:false, speech:false, image:false, video:false },
  mock:       { chat:true,  embedding:false, speech:false, image:false, video:false },
} as const satisfies Record<ProviderId, Record<ProviderRole, boolean>>;

type ProviderForRole<R extends ProviderRole> = {
  [P in ProviderId]: typeof providerRoles[P][R] extends true ? P : never
}[ProviderId];
export function supportsRole<R extends ProviderRole>(id:unknown, role:R): id is ProviderForRole<R> {
  return typeof id === "string" && Object.hasOwn(providerRoles,id) && providerRoles[id as ProviderId][role];
}

export const workspaceToolModes: Partial<Record<ProviderId, "local" | "share_root_list">> = {
  mock: "local",
  openai: "share_root_list",
  anthropic: "share_root_list",
  gemini: "share_root_list",
};
export const folderShareFlags = {
  openai: "openai_root_names",
  anthropic: "anthropic_root_names",
  gemini: "gemini_root_names",
} as const;
export type FolderProvider = keyof typeof folderShareFlags;
export type FolderTool = "list_entries" | "search_workspace" | "read_file" | "read_search_context";
export const searchShareFlags = {
  openai: "openai_search_location",
  anthropic: "anthropic_search_location",
  gemini: "gemini_search_location",
} as const satisfies Record<FolderProvider, string>;
export function searchShareFor(provider: ProviderId | undefined) {
  if (isFolderProvider(provider)) return searchShareFlags[provider];
  return undefined;
}
export const candidateShareFlags = {
  openai: "openai_search_candidates",
  anthropic: "anthropic_search_candidates",
  gemini: "gemini_search_candidates",
} as const satisfies Record<FolderProvider, string>;
export function candidateShareFor(provider: ProviderId | undefined) {
  return isFolderProvider(provider) ? candidateShareFlags[provider] : undefined;
}
export const contextShareFlags = {
  openai: "openai_search_context",
  anthropic: "anthropic_search_context",
  gemini: "gemini_search_context",
} as const satisfies Record<FolderProvider, string>;
export function contextShareFor(provider: ProviderId | undefined) {
  return isFolderProvider(provider) ? contextShareFlags[provider] : undefined;
}
export const lineShareFlags = {
  openai: "openai_search_line",
  anthropic: "anthropic_search_line",
  gemini: "gemini_search_line",
} as const satisfies Record<FolderProvider, string>;
export function lineShareFor(provider: ProviderId | undefined) {
  if (isFolderProvider(provider)) return lineShareFlags[provider];
  return undefined;
}
export function isFolderProvider(id: ProviderId | undefined): id is FolderProvider {
  return id !== undefined && Object.hasOwn(folderShareFlags, id);
}
export interface ModelSelection {
  provider: ProviderId;
  model: string;
}
export interface ProviderOption {
  id: ProviderId;
  enabled: boolean;
  defaultModel: string;
}
export function isChatProviderList(rows: unknown): rows is ProviderOption[] {
  return Array.isArray(rows) && rows.length > 0 && rows.every(row =>
    supportsRole(row?.id, "chat") && typeof row.enabled === "boolean" && typeof row.defaultModel === "string"
  );
}

export function isModelSelection(value: unknown): value is ModelSelection {
  if (!value || typeof value !== "object" || !("provider" in value) || !("model" in value)) return false;
  if (value.provider === "mock") return value.model === "";
  if (value.provider === "gemini")
    return typeof value.model === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,255}$/.test(value.model);
  return (
    supportsRole(value.provider,"chat") && typeof value.model === "string" && /^[!-~]{1,256}$/.test(value.model)
  );
}

export interface CatalogModel {
  id: string;
  name: string;
  contextLength?: number;
}

export type ConnectionId = Exclude<ProviderId, "mock">;
export function isConnectionId(id: unknown): id is ConnectionId {
  return id === "voyage" || id === "anthropic" || id === "gemini" || id === "openai" || id === "openrouter" || id === "custom";
}
export interface ConnectionView {
  revision: number;
  baseUrl: string;
  defaultModel: string;
  hasKey: boolean;
  needsKey: boolean;
  persistentKeys: boolean;
}
