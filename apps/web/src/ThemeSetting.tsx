import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { palettes, parseThemeJson, maxThemeBytes, type TokenTheme, type BuiltinPalette } from "../../../packages/contracts/src/theme.ts";
import { createPortal } from "react-dom";
import { ChatDialog } from "./ChatDialog.tsx";
import { downloadBlob } from "./download.ts";
import { exportBuiltinTheme } from "./theme-export.ts";
import {
  currentMode, currentPalette, modes, modeValue, savePreferences, subscribe, themeProperties,
  type Mode, type PalettePreference, type Selection,
} from "./theme-preferences.ts";

function PaletteEditor({ mode, palette, close }: { mode: Mode; palette: PalettePreference; close: () => void }) {
  const [modeDraft, setModeDraft] = useState<Mode>();
  const [paletteDraft, setPaletteDraft] = useState<Selection>();
  const [imported, setImported] = useState<TokenTheme>();
  const [error, setError] = useState("");
  const [reading, setReading] = useState(false);
  const request = useRef(0);
  const preview = useRef<HTMLDivElement>(null);
  const custom = imported ?? palette.custom;
  const previewMode = modeDraft ?? mode;
  // A storage reset in another tab can remove the custom slot while this editor is open.
  const selected = paletteDraft === "custom" && !custom ? palette.selected : paletteDraft ?? palette.selected;
  const previewCustom = selected === "custom" ? custom : null;
  const base = selected === "custom" ? custom?.base ?? "white" : selected;
  const name = previewCustom?.name ?? palettes[base];
  const paletteChanged = selected !== palette.selected || (selected === "custom" && !!imported);
  const changed = previewMode !== mode || paletteChanged;

  function choose(id: Selection) {
    request.current++;
    setReading(false);
    setError("");
    setPaletteDraft(id);
  }
  async function importFile(file: File) {
    const id = ++request.current;
    setReading(true);
    setError("");
    try {
      if (file.size > maxThemeBytes) throw new Error("16 KiB 이하의 테마 파일을 선택하세요.");
      const bytes = await file.arrayBuffer();
      let text: string;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        throw new Error("UTF-8로 저장한 테마 JSON을 선택하세요.");
      }
      const theme = parseThemeJson(text);
      if (id === request.current) {
        setImported(theme);
        setPaletteDraft("custom");
      }
    } catch (e) {
      if (id === request.current) setError(e instanceof Error ? e.message : "테마 파일을 읽지 못했습니다.");
    } finally {
      if (id === request.current) setReading(false);
    }
  }
  function exportFile() {
    if (!preview.current) return;
    try {
      const theme = previewCustom ?? exportBuiltinTheme(base, preview.current);
      const json = new Blob([JSON.stringify(theme, null, 2) + "\n"], { type: "application/json" });
      downloadBlob(json, "AGS-theme.json");
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "테마를 내보내지 못했습니다.");
    }
  }

  return <ChatDialog title="테마" close={close} className="palette-editor">
    <div className="palette-content">
      <div className="palette-controls">
        <label className="palette-mode">화면 밝기
          <select value={previewMode} onChange={e => setModeDraft(modeValue(e.target.value))}>
            {Object.entries(modes).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
        <fieldset className="palette-list">
          <legend>팔레트</legend>
          {Object.entries(palettes).map(([key, name]) => (
            <label key={key} className="palette-option">
              <span className="palette-swatch" data-palette={key} data-theme={previewMode} aria-hidden="true">
                <i /><i /><i /><i />
              </span>
              <span className="palette-name">
                <input type="radio" name="builtin-palette" value={key} checked={selected === key}
                  onChange={() => choose(key as BuiltinPalette)} />
                {name}
              </span>
            </label>
          ))}
          {custom && <label className="palette-option">
            <span className="palette-swatch" data-palette={custom.base} data-theme={previewMode}
              style={themeProperties(custom) as CSSProperties} aria-hidden="true"><i /><i /><i /><i /></span>
            <span className="palette-name"><input type="radio" name="builtin-palette" checked={selected === "custom"}
              onChange={() => choose("custom")} />{custom.name} (사용자)</span>
          </label>}
        </fieldset>
      </div>
      <section className="palette-preview" aria-label="채팅 미리보기">
        <h3>채팅 미리보기</h3>
        <div className="palette-chat" ref={preview} data-palette={base} data-theme={previewMode}
          style={themeProperties(previewCustom) as CSSProperties}>
          <div className="palette-chat-header">{name} · {modes[previewMode]}</div>
          <div className="palette-messages">
            <p className="user-message">전시 준비 회의에서 결정한 일과 남은 일을 정리해 줘.</p>
            <div className="palette-chat-reply">
              <strong>AGS</strong>
              <p className="reply">안내문은 하늘색 표지로 인쇄하기로 했어요. 인쇄소에 보내기 전에 마지막 장의 전시 일정을 확인해 주세요.</p>
            </div>
          </div>
          <div className="palette-composer" aria-hidden="true"><span>메시지 입력</span><b>↑</b></div>
        </div>
      </section>
      <section className="theme-files" aria-label="사용자 테마 JSON">
        <label>테마 JSON 가져오기
          <input type="file" accept=".json,application/json" onChange={e => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void importFile(file);
          }} />
        </label>
        <div>
          <button type="button" disabled={reading} onClick={exportFile}>미리본 테마 내보내기</button>
          <button type="button" onClick={() => { choose("white"); setModeDraft("system"); }}>기본 테마로 복원</button>
        </div>
        {reading && <output>테마 파일을 읽는 중…</output>}
        {error && <p role="alert">{error}</p>}
      </section>
    </div>
    <footer className="palette-footer">
      <button type="button" className="primary" disabled={!changed || reading} onClick={() => {
        savePreferences(previewMode !== mode ? previewMode : undefined, paletteChanged ? { selected, custom: previewCustom ?? palette.custom } : undefined);
        close();
      }}>테마 적용</button>
    </footer>
  </ChatDialog>;
}

export function ThemeDialog({close}:{close:()=>void}) {
  const mode = useSyncExternalStore(subscribe, currentMode);
  const palette = useSyncExternalStore(subscribe, currentPalette);
  return <PaletteEditor mode={mode} palette={palette} close={close} />;
}

export function ThemeSetting() {
  const mode = useSyncExternalStore(subscribe, currentMode);
  const palette = useSyncExternalStore(subscribe, currentPalette);
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  useEffect(() => {
    if (!open && returnFocus.current) {
      opener.current?.focus({ preventScroll: true });
      returnFocus.current = false;
    }
  }, [open]);
  const activeTheme = palette.selected === "custom" ? palette.custom?.name : palettes[palette.selected];
  const description = `현재 테마 · ${activeTheme} · ${modes[mode]}`;
  return <>
    <button type="button" ref={opener} aria-haspopup="dialog" aria-description={description} title={description} onClick={() => setOpen(true)}>테마</button>
    {open && createPortal(<ThemeDialog close={() => {
      returnFocus.current = true;
      setOpen(false);
    }} />, document.body)}
  </>;
}
