import { useState } from "react";
import { providerNames, type ModelSelection, type ProviderOption } from "../../../packages/contracts/src/providers.ts";
import { ChatDialog } from "./ChatDialog.tsx";

export function ChatModelPicker({ options, saved, current, disabled, choose, manage, close }: {
  options: ProviderOption[];
  saved: ModelSelection[];
  current: ModelSelection;
  disabled: boolean;
  choose: (value: ModelSelection) => Promise<boolean>;
  manage: () => void;
  close: () => void;
}) {
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const search = query.trim().toLowerCase();
  const groups = options.map(option => ({
    option,
    models: saved.filter(item => item.provider === option.id &&
      (option.enabled || item.provider === current.provider && item.model === current.model) &&
      `${providerNames[option.id]} ${item.model}`.toLowerCase().includes(search)),
  })).filter(group => group.models.length > 0);
  return (
    <ChatDialog title="대화 모델 선택" close={close}>
      <input type="search" aria-label="등록 모델 검색" placeholder="등록 모델 또는 공급자 검색"
        value={query} onChange={e => setQuery(e.target.value)} />
      {error && <p role="alert">{error}</p>}
      {groups.map(({option, models}) => (
        <section className="model-group" key={option.id}>
          <h3>{providerNames[option.id]}</h3>
          {models.map(({model}) => {
            const selected = current.provider === option.id && current.model === model;
            return <button key={model} type="button" data-provider={option.id} data-model={model}
              aria-pressed={selected} disabled={disabled || !option.enabled}
              onClick={async () => {
                if (await choose({provider: option.id, model})) close();
                else setError("모델을 적용하지 못했습니다. 연결을 확인하세요.");
              }}>
              <span>{model || providerNames.mock}</span>
              {selected && <strong>{option.enabled ? "선택됨" : "연결 필요"}</strong>}
            </button>;
          })}
        </section>
      ))}
      {!groups.length && <p>일치하는 등록 모델이 없습니다.</p>}
      <button className="manage-models" type="button" onClick={manage}>사용할 모델 관리</button>
    </ChatDialog>
  );
}
