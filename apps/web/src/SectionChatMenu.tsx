import { useEffect, useId, useRef, useState } from "react";
import type { ProviderOption } from "../../../packages/contracts/src/providers.ts";
import type { CustomPresetSummary, ProjectChatPreset } from "../../../packages/contracts/src/sessions.ts";
import { api } from "./api.ts";
import { TemplateChatStart, type RestorePreset } from "./TemplateChatStart.tsx";

export function SectionChatMenu({ token, project, label, disabled, providers, customPresets, restorePreset, create }: {
  token: string;
  project: string;
  label: string;
  disabled: boolean;
  providers: ProviderOption[];
  customPresets: CustomPresetSummary[];
  restorePreset: RestorePreset;
  create: (preset?: string) => void;
}) {
  const id = useId();
  const menu = useRef<HTMLDialogElement & { showPopover(options: { source: HTMLElement }): void }>(null);
  const pending = useRef<AbortController | null>(null);
  const [loading, setLoading] = useState(false);
  const [presets, setPresets] = useState<ProjectChatPreset[]>([]);
  const [error, setError] = useState("");
  // biome-ignore lint/correctness/useExhaustiveDependencies: A lookup must expire when its project, credentials or availability changes.
  useEffect(() => () => pending.current?.abort(), [project, token, disabled]);

  async function start(button: HTMLButtonElement) {
    if (pending.current) return;
    button.focus({ preventScroll: true });
    const request = new AbortController();
    pending.current = request;
    setLoading(true);
    try {
      const response = await api(token, `/api/projects/${project}/chat-presets`, "GET", undefined, request.signal);
      const rows: ProjectChatPreset[] = await response.json();
      if (request.signal.aborted) return;
      if (!rows.length) {
        create();
        return;
      }
      setPresets(rows);
      setError("");
    } catch (e) {
      if (request.signal.aborted) return;
      setPresets([]);
      setError(e instanceof Error ? e.message : "작업 템플릿을 읽지 못했습니다.");
    } finally {
      pending.current = null;
      setLoading(false);
    }
    menu.current?.showPopover({ source: button });
  }

  function choose(preset?: string) {
    menu.current?.hidePopover();
    create(preset);
  }
  return <>
    <button type="button" className="section-create" disabled={disabled} aria-label={`${label} 대화 만들기`}
      title={loading ? "작업 템플릿 확인 중" : "이 섹션에서 대화 만들기"} aria-haspopup="dialog" aria-busy={loading} popoverTarget={id}
      onBlur={() => pending.current?.abort()} onKeyDown={e => { if (e.key === "Escape") pending.current?.abort(); }}
      onClick={e => {
        if (menu.current?.matches(":popover-open")) return;
        e.preventDefault();
        void start(e.currentTarget);
      }}>{loading ? "…" : "＋"}</button>
    <dialog ref={menu} id={id} popover="auto" className="sidebar-action-menu" aria-label={`${label} 대화 만들기`}
      onToggle={e => {
        if (e.currentTarget.matches(":popover-open")) e.currentTarget.querySelector("button")?.focus({ preventScroll: true });
      }}>
      <button type="button" disabled={disabled} onClick={() => choose()}>빈 대화</button>
      {presets.map(p => <TemplateChatStart key={p.id} template={p} providers={providers}
        customPresets={customPresets} restorePreset={restorePreset} compact disabled={disabled} start={() => choose(p.id)} />)}
      {error && <small role="alert">{error}</small>}
    </dialog>
  </>;
}
