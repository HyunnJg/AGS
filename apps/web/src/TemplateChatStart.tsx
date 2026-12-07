import { useEffect, useId, useRef, useState } from "react";
import type { ProviderOption } from "../../../packages/contracts/src/providers.ts";
import type { CustomPresetSummary, ProjectChatPreset } from "../../../packages/contracts/src/sessions.ts";

export type RestorePreset = (id: CustomPresetSummary["id"]) => Promise<void>;

export function TemplateChatStart({ template, providers, customPresets, restorePreset, start, disabled = false, compact = false }: {
  template: ProjectChatPreset;
  providers: ProviderOption[];
  customPresets: CustomPresetSummary[];
  restorePreset: RestorePreset;
  start: () => void;
  disabled?: boolean;
  compact?: boolean;
}) {
  const archived = customPresets.find(p => p.id === template.preset && p.archived);
  const disconnected = providers.some(p => p.id === template.provider && !p.enabled);
  const [restoring, setRestoring] = useState(false);
  const [error, setError] = useState("");
  const reason = useId();
  const startButton = useRef<HTMLButtonElement>(null);
  const connectionNotice = useRef<HTMLElement>(null);
  const returnFocus = useRef(false);
  useEffect(() => {
    if (archived || !returnFocus.current) return;
    returnFocus.current = false;
    (disconnected ? connectionNotice.current : startButton.current)?.focus({ preventScroll: true });
  }, [archived, disconnected]);
  async function restore() {
    if (!archived || restoring) return;
    setRestoring(true);
    setError("");
    returnFocus.current = true;
    try {
      await restorePreset(archived.id);
    } catch (e) {
      returnFocus.current = false;
      setError(e instanceof Error ? e.message : "분야 프리셋을 복원하지 못했습니다.");
    } finally {
      setRestoring(false);
    }
  }
  return <>
    <button ref={startButton} type="button" disabled={disabled || !!archived || disconnected}
      aria-label={compact ? undefined : `${template.name} 설정으로 새 대화`}
      aria-describedby={archived || disconnected ? reason : undefined} onClick={start}>
      {compact ? template.name : "이 설정으로 새 대화"}
      {compact && !archived && !disconnected && <small>{template.provider} · {template.model || "기본 모델"}</small>}
    </button>
    {(archived || disconnected) && <div id={reason}>
      {archived && <small>‘{archived.name}’ 분야 지침이 보관되어 있습니다. 복원하면 모든 대화의 선택 목록에 다시 표시됩니다.</small>}
      {disconnected && <small ref={connectionNotice} tabIndex={-1}>공급자가 연결되어 있지 않습니다. 설정 → AI 제공자에서 연결하세요.</small>}
    </div>}
    {archived && <button type="button" disabled={disabled} aria-disabled={disabled || restoring}
      onBlur={e => { if (e.relatedTarget) returnFocus.current = false; }}
      aria-label={`${template.name}의 분야 프리셋 복원`} onClick={() => void restore()}>
      {restoring ? "복원 중…" : "분야 프리셋 복원"}
    </button>}
    {archived && error && <small role="alert">{error}</small>}
  </>;
}
