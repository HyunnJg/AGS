import { useEffect, useState, type FormEvent } from "react";
import { presetsText } from "../../../packages/contracts/src/context.ts";
import {
  isBuiltinPreset,
  isPresetDraft,
  maxPresetName,
  maxPresetText,
  presets,
  type CustomPreset,
  type Preset,
} from "../../../packages/contracts/src/sessions.ts";
import { ChatDialog } from "./ChatDialog.tsx";
import { api } from "./api.ts";

export function ChatPresetEditor({
  token,
  preset,
  apply,
  close,
  disabled,
}: {
  token: string;
  preset: Preset;
  apply: (saved: CustomPreset) => Promise<boolean>;
  close: () => void;
  disabled: boolean;
}) {
  const [source, setSource] = useState("");
  const [name, setName] = useState("");
  const [instructions, setInstructions] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    function load(title: string, body: string) {
      setSource(title);
      setName(`${title.slice(0, maxPresetName - 4)} 수정본`);
      setInstructions(body);
    }
    if (isBuiltinPreset(preset)) load(presets[preset], presetsText[preset]);
    else
      api(token, `/api/settings/presets/${preset}`, "GET", undefined, controller.signal)
        .then((r) => r.json())
        .then((p: CustomPreset) => {
          if (!controller.signal.aborted) load(p.name, p.instructions);
        })
        .catch((e) => {
          if (!controller.signal.aborted) setError(e.message);
        });
    return () => controller.abort();
  }, [token, preset]);
  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || disabled) return;
    setBusy(true);
    setError("");
    try {
      const saved: CustomPreset = await (
        await api(token, "/api/settings/presets", "POST", { name, instructions })
      ).json();
      if (await apply(saved)) close();
      else setError("프리셋을 저장했습니다. 대화에 다시 적용하세요.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "프리셋을 저장하지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <ChatDialog title="프리셋 지침 편집" close={close} pending={busy}>
      {source && <p>‘{source}’의 지침을 새 프리셋으로 저장하고 이 대화에 적용합니다.</p>}
      <form className="preset-editor-form" onSubmit={save}>
        <label>
          프리셋 이름
          <input
            disabled={!source || busy}
            value={name}
            maxLength={maxPresetName}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label>
          분야 지침
          <textarea
            disabled={!source || busy}
            rows={8}
            value={instructions}
            maxLength={maxPresetText}
            onChange={(e) => setInstructions(e.target.value)}
          />
        </label>
        {error && <p role="alert">{error}</p>}
        <button
          type="submit"
          className="primary"
          disabled={!source || busy || disabled || !isPresetDraft({ name, instructions })}
        >
          저장하고 적용
        </button>
      </form>
    </ChatDialog>
  );
}
