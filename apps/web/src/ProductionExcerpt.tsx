import { useMemo, useState } from "react";
import { mediaTypes, maxMediaPrompt, type MediaKind } from "../../../packages/contracts/src/media.ts";
import { ChatDialog } from "./ChatDialog.tsx";

export function ProductionExcerpt({reply,excerpt,add,close}: {
  reply:string;
  excerpt:string;
  add:(kind:MediaKind,text:string) => boolean;
  close:() => void;
}) {
  const sentences = useMemo(() => Array.from(new Intl.Segmenter("ko",{granularity:"sentence"}).segment(reply),
    part => ({offset:part.index,text:part.segment.trim()})).filter(part=>part.text),[reply]);
  const [text,setText] = useState(excerpt || sentences[0]?.text || "");
  const [error,setError] = useState("");
  return <ChatDialog title="답변에서 미디어 제작" close={close}>
    <div className="production-excerpt">
      <label>제작할 문장
        <select value={sentences.findIndex(part=>part.text === text)} onChange={e => {setText(sentences[Number(e.target.value)]?.text ?? ""); setError("");}}>
          <option disabled value="-1">선택하거나 편집한 내용</option>
          {sentences.map((part,i) => <option key={part.offset} value={i}>{i+1}. {part.text.slice(0,90)}</option>)}
        </select>
      </label>
      <label>제작 초안에 넣을 내용<textarea rows={5} value={text} onChange={e => {setText(e.target.value); setError("");}} /></label>
      <small>이 내용만 작업실 초안에 추가합니다. 생성 전에 모델과 전송 내용을 확인할 수 있습니다.</small>
      {text.length > maxMediaPrompt && <p role="alert">8,000자 이내로 줄여 주세요.</p>}
      {error && <p role="alert">{error}</p>}
      <div className="media-row-actions">{(["image","video"] as const).map(kind =>
        <button key={kind} type="button" disabled={!text.trim() || text.length > maxMediaPrompt} onClick={() => {
          try { if (add(kind,text.trim())) close(); }
          catch (e) { setError(e instanceof Error ? e.message : "초안을 확인하세요."); }
        }}>{mediaTypes[kind].label} 초안에 추가</button>)}</div>
    </div>
  </ChatDialog>;
}
