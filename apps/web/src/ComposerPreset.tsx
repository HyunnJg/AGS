import type { RefObject } from "react";
import { isCustomPresetId, presets, type CustomPresetSummary, type Preset } from "../../../packages/contracts/src/sessions.ts";

function optionName(item: CustomPresetSummary) {
  return item.archived ? `${item.name} (보관됨)` : item.name;
}

export function ComposerPreset({ value, customPresets, disabled, change, edit, editButton }: {
  value: Preset; customPresets: CustomPresetSummary[]; disabled: boolean;
  change: (preset: Preset) => void; edit: () => void; editButton: RefObject<HTMLButtonElement | null>;
}) {
  const custom = isCustomPresetId(value);
  const available = customPresets.filter(item => !item.archived || item.id === value);
  const selected = available.find(item => item.id === value);
  const name = custom ? (selected ? optionName(selected) : "사용자 프리셋") : presets[value];
  return <fieldset className="composer-preset" aria-label="대화 프리셋" disabled={disabled}>
    <label className="composer-chip" title={name}>
      <span className="chip-label" aria-hidden="true">{custom ? "내 분야 프리셋" : "분야 프리셋"}</span>
      <span className="chip-value" aria-hidden="true">{name}</span>
      <span aria-hidden="true">▾</span>
      <select aria-label="분야 프리셋" value={value} onChange={event => {
        if (event.target.value === "edit-instructions") edit();
        else change(event.target.value as Preset);
      }}>
        {Object.entries(presets).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        {custom && !selected && <option value={value}>사용자 프리셋</option>}
        {available.length > 0 && <optgroup label="사용자 프리셋">
          {available.map(item => <option key={item.id} value={item.id}>{optionName(item)}</option>)}
        </optgroup>}
        <option value="edit-instructions">지침 편집…</option>
      </select>
    </label>
    <button className="composer-chip" ref={editButton} type="button" aria-haspopup="dialog" onClick={edit}>지침 편집</button>
  </fieldset>;
}
