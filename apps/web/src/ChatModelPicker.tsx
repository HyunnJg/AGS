import { useEffect, useState } from "react";
import {
  isModelSelection,
  providerNames,
  type CatalogModel,
  type ModelSelection,
  type ProviderOption,
} from "../../../packages/contracts/src/providers.ts";
import { ChatDialog } from "./ChatDialog.tsx";
import { api } from "./api.ts";

function ProviderModels({
  token,
  option,
  saved,
  current,
  query,
  choose,
  disabled,
}: {
  token: string;
  option: ProviderOption;
  saved: ModelSelection[];
  current: ModelSelection;
  query: string;
  choose: (value: ModelSelection) => void;
  disabled: boolean;
}) {
  const [rows, setRows] = useState<CatalogModel[]>([]);
  const [status, setStatus] = useState(option.id === "mock" ? "" : "목록 불러오는 중…");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (option.id === "mock" || !option.enabled) return;
    const controller = new AbortController();
    setStatus("목록 불러오는 중…");
    api(
      token,
      `/api/providers/${option.id}/models${attempt ? "?refresh=1" : ""}`,
      "GET",
      undefined,
      controller.signal,
    )
      .then((r) => r.json())
      .then((data) => {
        if (!controller.signal.aborted) {
          setRows(data);
          setStatus("");
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setStatus("목록을 불러오지 못했습니다.");
      });
    return () => controller.abort();
  }, [token, option.id, option.enabled, attempt]);
  const models = new Map<string, string>();
  for (const item of saved) if (item.provider === option.id) models.set(item.model, item.model);
  for (const row of rows)
    if (isModelSelection({ provider: option.id, model: row.id })) models.set(row.id, row.name);
  const matches = [...models].filter(([id, name]) =>
    `${providerNames[option.id]} ${id} ${name}`.toLowerCase().includes(query),
  );
  return (
    <section className="model-group">
      <h3>{providerNames[option.id]}</h3>
      {matches.map(([id, name]) => (
        <button
          type="button"
          key={id}
          data-model={id}
          data-provider={option.id}
          aria-pressed={current.provider === option.id && current.model === id}
          disabled={disabled || !option.enabled}
          onClick={() => choose({ provider: option.id, model: id })}
        >
          <span>
            {name || providerNames[option.id]}
            {name && name !== id && <small>{id}</small>}
          </span>
          {current.provider === option.id && current.model === id && <strong>선택됨</strong>}
        </button>
      ))}
      {!option.enabled ? (
        <small>연결 필요</small>
      ) : status ? (
        <small>
          {status}{" "}
          {status.includes("못했습니다") && (
            <button type="button" onClick={() => retry((x) => x + 1)}>
              다시 시도
            </button>
          )}
        </small>
      ) : (
        !matches.length && <small>{query ? "일치하는 모델 없음" : "등록된 모델 없음"}</small>
      )}
    </section>
  );
}

export function ChatModelPicker({
  token,
  options,
  saved,
  current,
  disabled,
  choose,
  close,
}: {
  token: string;
  options: ProviderOption[];
  saved: ModelSelection[];
  current: ModelSelection;
  disabled: boolean;
  choose: (value: ModelSelection) => Promise<boolean>;
  close: () => void;
}) {
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  return (
    <ChatDialog title="대화 모델 선택" close={close}>
      <input
        type="search"
        aria-label="전체 모델 검색"
        placeholder="모델 또는 공급자 검색"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {error && <p role="alert">{error}</p>}
      {options
        .filter((o) => o.enabled || o.id === current.provider)
        .map((option) => (
          <ProviderModels
            key={option.id}
            token={token}
            option={option}
            current={current}
            saved={saved}
            query={query.trim().toLowerCase()}
            disabled={disabled}
            choose={async (value) => {
              if (await choose(value)) close();
              else setError("모델을 적용하지 못했습니다. 연결을 확인하세요.");
            }}
          />
        ))}
    </ChatDialog>
  );
}
