import { useEffect, useRef, useState, type RefObject } from "react";
import type { Turn } from "../../../packages/contracts/src/sessions.ts";
import type { MemoryCandidates } from "../../../packages/contracts/src/embeddings.ts";
import {
  handoffKinds,
  handoffText,
  maxHandoffItems,
  maxHandoffText,
  type HandoffItem,
  type HandoffKind,
  type HandoffNote,
  type NoteSource,
} from "../../../packages/contracts/src/handoff.ts";
import { reviewInputLimit } from "../../../packages/contracts/src/reviews.ts";
import { api } from "./api.ts";
import { ChatDialog } from "./ChatDialog.tsx";
import { CheckpointSourceDialog } from "./CheckpointSourceDialog.tsx";
import { usePanelReadingPosition } from "./usePanelReadingPosition.ts";

interface NoteProps {
  token: string;
  session: string;
  title: string;
  turns: Turn[];
  toChat: (text: string) => Promise<void>;
  toReview: (text: string) => boolean;
}
type Selection = { revision: number; ids: string[] };

export function HandoffNotes({ open, ...props }: NoteProps & { open: boolean }) {
  const selection = useRef<Selection | null>(null);
  return open ? <NotePanel {...props} selection={selection} /> : null;
}

function NotePanel({ token, session, title, turns, toChat, toReview, selection }: NoteProps & {
  selection: RefObject<Selection | null>;
}) {
  const [editing, setEditing] = useState(false);
  const path = "/api/sessions/" + session + "/handoff";
  const [saved, setSaved] = useState<HandoffNote>();
  const [items, setItems] = useState<HandoffItem[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [type, setType] = useState<"reply" | "summary">("reply");
  const [sourceId, setSourceId] = useState("");
  const [kind, setKind] = useState<HandoffKind>("결정");
  const [memory, setMemory] = useState<MemoryCandidates>();
  const [sourceError, setSourceError] = useState("");
  const [opened, setOpened] = useState<NoteSource>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const editButton = useRef<HTMLButtonElement>(null);
  const excerpt = useRef<HTMLTextAreaElement>(null);
  const lifecycle = useRef<AbortController | null>(null);
  const list = usePanelReadingPosition<HTMLElement>(session, "handoff", !!saved && !editing, saved?.revision);
  useEffect(() => {
    const c = new AbortController();
    lifecycle.current = c;
    api(token, path, "GET", undefined, c.signal)
      .then((r) => r.json())
      .then((note: HandoffNote) => {
        if (!c.signal.aborted) {
          setSelected(selection.current?.revision === note.revision ? selection.current.ids : []);
          setSaved(note);
          setItems(note.items);
        }
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(e.message);
      });
    return () => c.abort();
  }, [token, path, selection]);
  useEffect(() => {
    if (!editing || type !== "summary") return;
    const c = new AbortController();
    setMemory(undefined);
    setSourceError("");
    api(token, "/api/sessions/" + session + "/memory-comparison", "GET", undefined, c.signal)
      .then((r) => r.json())
      .then((data) => {
        if (!c.signal.aborted) setMemory(data);
      })
      .catch((e) => {
        if (!c.signal.aborted) setSourceError(e.message);
      });
    return () => c.abort();
  }, [token, session, type, editing]);
  const replies = turns.filter((t) => t.status === "completed" && t.reply.trim());
  const sources =
    type === "reply"
      ? replies
          .map((t, i) => ({ id: t.id, label: i + 1 + ". " + t.message.slice(0, 72), text: t.reply }))
          .reverse()
      : (memory?.candidates ?? []).map((c) => ({ id: c.id, label: c.summary.slice(0, 72), text: c.summary }));
  const source = sources.find((row) => row.id === sourceId) ?? sources[0];
  const dirty = !!saved && JSON.stringify(items) !== JSON.stringify(saved.items);
  const outgoing = handoffText(items.filter((item) => selected.includes(item.id)));
  const incomplete = items.some((item) => !item.text.trim());
  const chatTooLong = new Blob([JSON.stringify({ message: outgoing })]).size > 65536;
  function edit(next: HandoffItem[]) {
    setItems(next);
    setError("");
    setNotice("");
  }
  function add() {
    if (!source || !excerpt.current) return;
    const { selectionStart, selectionEnd } = excerpt.current;
    const text = (
      selectionStart === selectionEnd ? source.text : source.text.slice(selectionStart, selectionEnd)
    ).trim();
    if (!text || text.length > maxHandoffText) {
      setError("원문에서 8,000자 이내의 내용을 선택하세요.");
      return;
    }
    const origin: NoteSource =
      type === "summary" && memory
        ? { type: "summary", scope: memory.scope, id: source.id }
        : { type: "reply", id: source.id };
    edit([...items, { id: crypto.randomUUID(), kind, text, source: origin }]);
  }
  async function commit(destination?: "chat" | "review") {
    if (busy || !saved) return;
    const signal = lifecycle.current?.signal;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      let current = saved;
      if (dirty) {
        current = await (await api(token, path, "PUT", { revision: saved.revision, items }, signal)).json();
        if (signal?.aborted) return;
        selection.current = { revision: current.revision, ids: selected };
        setSaved(current);
        setItems(current.items);
      }
      if (!destination) {
        setNotice("노트를 저장했습니다.");
        return;
      }
      const { text } = await (
        await api(token, path + "/transfer", "POST", { revision: current.revision, ids: selected }, signal)
      ).json();
      if (signal?.aborted) return;
      if (destination === "chat") await toChat(text);
      else if (!toReview(text)) return;
      selection.current = null;
    } catch (e) {
      if (!signal?.aborted) setError(e instanceof Error ? e.message : "노트 요청에 실패했습니다.");
    } finally {
      if (!signal?.aborted) setBusy(false);
    }
  }
  const original = opened?.type === "reply" && replies.find((t) => t.id === opened.id);
  function chooseItem(item: HandoffItem, index: number) {
    return (
      <label className="match-case">
        <input type="checkbox" checked={selected.includes(item.id)} onChange={event => {
          const ids = event.target.checked ? [...selected, item.id] : selected.filter(id => id !== item.id);
          setSelected(ids);
          if (!dirty && saved) selection.current = { revision: saved.revision, ids };
        }} />
        전달할 항목 {index + 1}
      </label>
    );
  }
  function sourceButton(item: HandoffItem) {
    return <button type="button" onClick={() => setOpened(item.source)}>
      {item.source.type === "summary" ? "요약의 원본 대화 열기" : "답변 원문 열기"}
    </button>;
  }
  const transferButtons = <>
    <button type="button" disabled={!outgoing || incomplete || chatTooLong} onClick={() => void commit("chat")}>
      새 대화 초안으로
    </button>
    <button type="button" disabled={!outgoing || incomplete || outgoing.length > reviewInputLimit}
      onClick={() => void commit("review")}>
      독립 검토 초안으로
    </button>
    {chatTooLong && <small>새 대화에 담을 항목 수나 문구 길이를 줄이세요.</small>}
    {outgoing.length > reviewInputLimit && <small>독립 검토는 8,000자까지 전달할 수 있습니다.</small>}
  </>;
  return <>
    {!editing && <section className="handoff-overview" aria-label="인수인계 항목" ref={list}>
      <button type="button" ref={editButton} disabled={!saved || busy} onClick={() => { setNotice(""); setEditing(true); }}>노트 편집</button>
      {!saved && !error && <p>노트를 읽는 중…</p>}
      {saved && !items.length && <p>아직 인수인계 항목이 없습니다. 노트 편집에서 답변이나 구간 요약을 추가하세요.</p>}
      <fieldset disabled={busy}>
        {items.map((item, index) => <div className="handoff-entry" key={item.id} data-reading-item={item.id}>
          <strong>{item.kind}</strong>
          <p>{item.text}</p>
          {chooseItem(item, index)}
          {sourceButton(item)}
        </div>)}
        {items.length > 0 && <section><h3>선택한 내용 전달</h3>
          {outgoing && <pre>{outgoing}</pre>}
          {transferButtons}
        </section>}
      </fieldset>
      {error && <p role="alert">{error}</p>}
    </section>}
    {editing && <ChatDialog
      title="인수인계 노트 편집"
      className="handoff-dialog"
      pending={busy}
      close={() => {
        if (dirty && !window.confirm("저장하지 않은 노트 편집을 닫을까요?")) return;
        if (saved) {
          setItems(saved.items);
          setSelected(selection.current?.revision === saved.revision ? selection.current.ids : []);
        }
        setError("");
        setEditing(false);
        requestAnimationFrame(() => editButton.current?.focus({ preventScroll: true }));
      }}
    >
      <p>{title}</p>
      <fieldset disabled={busy || !saved} className="handoff-editor">
        <section>
          <h3>자료 고르기</h3>
          <label>
            자료 종류
            <select
              value={type}
              onChange={(e) => {
                setType(e.target.value as typeof type);
                setSourceId("");
              }}
            >
              <option value="reply">완료된 답변</option>
              <option value="summary">구간 요약</option>
            </select>
          </label>
          {source ? (
            <>
              <label>
                출처 선택
                <select value={source.id} onChange={(e) => setSourceId(e.target.value)}>
                  {sources.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                항목으로 가져올 원문
                <textarea key={source.id} ref={excerpt} readOnly rows={5} value={source.text} />
              </label>
              <small>일부만 가져오려면 원문에서 해당 부분을 선택하세요.</small>
              <label>
                추가할 분류
                <select value={kind} onChange={(e) => setKind(e.target.value as HandoffKind)}>
                  {handoffKinds.map((k) => (
                    <option key={k}>{k}</option>
                  ))}
                </select>
              </label>
              <button type="button" disabled={items.length >= maxHandoffItems} onClick={add}>
                노트에 항목 추가
              </button>
            </>
          ) : (
            <p>
              {type === "summary"
                ? sourceError || (memory ? "사용할 구간 요약이 없습니다." : "구간 요약을 읽는 중…")
                : "완료된 답변이 없습니다."}
            </p>
          )}
        </section>
        <section>
          <h3>인수인계 항목</h3>
          {!items.length && <p>답변이나 구간 요약을 골라 첫 항목을 추가하세요.</p>}
          {items.map((item, i) => (
            <fieldset key={item.id}>
              <legend>항목 {i + 1}</legend>
              <label>
                분류
                <select
                  value={item.kind}
                  onChange={(e) =>
                    edit(
                      items.map((row) =>
                        row.id === item.id ? { ...row, kind: e.target.value as HandoffKind } : row,
                      ),
                    )
                  }
                >
                  {handoffKinds.map((k) => (
                    <option key={k}>{k}</option>
                  ))}
                </select>
              </label>
              <label>
                내용
                <textarea
                  rows={3}
                  maxLength={maxHandoffText}
                  value={item.text}
                  onChange={(e) =>
                    edit(items.map((row) => (row.id === item.id ? { ...row, text: e.target.value } : row)))
                  }
                />
              </label>
              <div>
                {sourceButton(item)}
                <button
                  type="button"
                  onClick={() => {
                    edit(items.filter((row) => row.id !== item.id));
                    setSelected((ids) => ids.filter((id) => id !== item.id));
                  }}
                >
                  항목 빼기
                </button>
              </div>
              {chooseItem(item, i)}
            </fieldset>
          ))}
        </section>
        <section>
          <h3>선택한 내용 전달</h3>
          {outgoing ? <pre>{outgoing}</pre> : <p>보낼 항목을 체크하면 여기에 표시됩니다.</p>}
          <button type="button" disabled={!dirty || incomplete} onClick={() => void commit()}>
            노트 저장
          </button>
          {transferButtons}
        </section>
      </fieldset>
      {notice && <output>{notice}</output>}
      {error && <p role="alert">{error}</p>}
    </ChatDialog>}
      {opened?.type === "reply" && (
        <ChatDialog title="답변 원문" close={() => setOpened(undefined)}>
          <pre>{original ? original.reply : "원문을 찾을 수 없습니다."}</pre>
        </ChatDialog>
      )}
      {opened?.type === "summary" && (
        <CheckpointSourceDialog
          token={token}
          sessionId={session}
          version={opened.id.split(":")[1] ?? ""}
          close={() => setOpened(undefined)}
        />
      )}
  </>;
}
