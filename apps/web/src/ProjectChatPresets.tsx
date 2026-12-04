import { useEffect, useState } from "react";
import {
  isBuiltinPreset,
  maxSessionTitle,
  presets,
  validSessionTitle,
  type CustomPresetSummary,
  type Preset,
  type ProjectChatPreset,
  type Session,
} from "../../../packages/contracts/src/sessions.ts";
import { api, createSectionChat } from "./api.ts";
import type { ProviderOption } from "../../../packages/contracts/src/providers.ts";

export function presetAvailability(preset: ProjectChatPreset, providers: ProviderOption[], customPresets: CustomPresetSummary[]) {
  const archived = customPresets.some(item => item.id === preset.preset && item.archived);
  const disconnected = providers.some(option => option.id === preset.provider && !option.enabled);
  return { archived, disconnected };
}

export function ProjectChatPresets({
  token,
  project,
  section,
  current,
  providers,
  customPresets,
  openSession,
}: {
  token: string;
  project: string;
  section: string;
  current: Session | undefined;
  providers: ProviderOption[];
  customPresets: CustomPresetSummary[];
  openSession: (session: Session) => void;
}) {
  const path = `/api/projects/${project}/chat-presets`;
  const [rows, setRows] = useState<ProjectChatPreset[]>([]);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setLoaded(false);
    setError("");
    api(token, path, "GET", undefined, controller.signal)
      .then((r) => r.json())
      .then((data) => {
        if (!controller.signal.aborted) {
          setRows(data);
          setLoaded(true);
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [open, path, token]);
  const label = (preset: Preset) =>
    isBuiltinPreset(preset)
      ? presets[preset]
      : (customPresets.find((p) => p.id === preset)?.name ?? "사용자 프리셋");
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : "작업 템플릿을 처리하지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <details data-project-action="presets" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>작업 템플릿</summary>
      {open && (
        <fieldset className="source-fields" disabled={busy || !loaded}>
          {current && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!validSessionTitle(name)) return;
                void run(async () => {
                  const { provider, model, preset } = current;
                  const saved: ProjectChatPreset = await (
                    await api(token, path, "POST", { name, provider, model, preset })
                  ).json();
                  setRows((prev) => [...prev.filter((p) => p.id !== saved.id), saved]);
                  setName("");
                });
              }}
            >
              <small>
                현재 대화 설정 · {current.provider} {current.model} · {label(current.preset)}
              </small>
              <label>
                작업 템플릿 이름
                <input value={name} maxLength={maxSessionTitle} onChange={(e) => setName(e.target.value)} />
              </label>
              <button type="submit" disabled={!validSessionTitle(name)}>
                현재 모델·분야 저장
              </button>
            </form>
          )}
          {loaded && !rows.length && <small>이 프로젝트에 저장한 작업 템플릿이 없습니다.</small>}
          {loaded &&
            rows.map((p) => {
              const { archived, disconnected } = presetAvailability(p, providers, customPresets);
              const unavailable = archived || disconnected;
              return (
                <div key={p.id}>
                  <strong>{p.name}</strong>
                  <small>
                    {p.provider} {p.model} · {label(p.preset)}
                  </small>
                  {unavailable && <div id={`unavailable-${p.id}`}>
                    {archived && <small>분야 지침이 보관되어 있습니다. 설정 → 대화 설정 → 분야 프리셋에서 복원하세요.</small>}
                    {disconnected && <small>공급자가 연결되어 있지 않습니다. 설정 → AI 제공자에서 연결하세요.</small>}
                  </div>}
                  <button
                    type="button"
                    aria-label={`${p.name} 설정으로 새 대화`}
                    aria-describedby={unavailable ? `unavailable-${p.id}` : undefined}
                    disabled={unavailable}
                    onClick={() =>
                      void run(async () => {
                        openSession(await createSectionChat(token, section, p.id));
                      })
                    }
                  >
                    이 설정으로 새 대화
                  </button>
                  <button
                    type="button"
                    aria-label={`${p.name} 템플릿 삭제`}
                    onClick={() =>
                      void run(async () => {
                        await api(token, `${path}/${p.id}`, "DELETE");
                        setRows((prev) => prev.filter((row) => row.id !== p.id));
                      })
                    }
                  >
                    템플릿 삭제
                  </button>
                </div>
              );
            })}
        </fieldset>
      )}
      {open && error && <p role="alert">{error}</p>}
    </details>
  );
}
