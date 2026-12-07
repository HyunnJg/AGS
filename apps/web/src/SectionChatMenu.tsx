import { useEffect, useId, useRef, useState } from "react";
import type { ProviderOption } from "../../../packages/contracts/src/providers.ts";
import type { CustomPresetSummary, ProjectChatPreset } from "../../../packages/contracts/src/sessions.ts";
import { api } from "./api.ts";
import { presetAvailability } from "./ProjectChatPresets.tsx";

export function SectionChatMenu({ token, project, label, disabled, providers, customPresets, create }: {
  token: string;
  project: string;
  label: string;
  disabled: boolean;
  providers: ProviderOption[];
  customPresets: CustomPresetSummary[];
  create: (preset?: string) => void;
}) {
  const id = useId();
  const menu = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [presets, setPresets] = useState<ProjectChatPreset[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (!open) return;
    const request = new AbortController();
    api(token, `/api/projects/${project}/chat-presets`, "GET", undefined, request.signal)
      .then(response => response.json()).then(rows => {
        if (!request.signal.aborted) setPresets(rows);
      }).catch(e => {
        if (!request.signal.aborted) setError(e instanceof Error ? e.message : "작업 템플릿을 읽지 못했습니다.");
      });
    return () => request.abort();
  }, [open, project, token]);

  function choose(preset?: string) {
    menu.current?.hidePopover();
    create(preset);
  }
  return <>
    <button type="button" className="section-create" disabled={disabled} aria-label={`${label} 대화 만들기`}
      title="이 섹션에서 대화 만들기" aria-haspopup="dialog" popoverTarget={id}>＋</button>
    <dialog ref={menu} id={id} popover="auto" className="sidebar-action-menu" aria-label={`${label} 대화 만들기`}
      onToggle={e => {
        const shown = e.currentTarget.matches(":popover-open");
        setOpen(shown);
        if (shown) e.currentTarget.querySelector("button")?.focus({ preventScroll: true });
        else { setPresets(undefined); setError(""); }
      }}>
      <button type="button" disabled={disabled} onClick={() => choose()}>빈 대화</button>
      {!presets && !error && <small>작업 템플릿을 읽는 중…</small>}
      {presets?.map(p => {
        const { archived, disconnected } = presetAvailability(p, providers, customPresets);
        return <button type="button" key={p.id} disabled={disabled || archived || disconnected} onClick={() => choose(p.id)}>
          {p.name}<small>{archived ? "보관된 분야 지침" : disconnected ? "공급자 연결 필요" : `${p.provider} · ${p.model || "기본 모델"}`}</small>
        </button>;
      })}
      {error && <small role="alert">{error}</small>}
    </dialog>
  </>;
}
