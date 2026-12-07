import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ChatDialog } from "./ChatDialog.tsx";

const palettes = { white: "백", black: "흑", pink: "분홍", sky: "하늘", lime: "연두", plum: "자주" } as const;
const modes = { system: "시스템 설정 따르기", light: "라이트", dark: "다크" } as const;
type Palette = keyof typeof palettes;
type Mode = keyof typeof modes;
const modeKey = "ags-theme";
const paletteKey = "ags-palette";

function modeValue(value: string | null | undefined): Mode {
  return value === "light" || value === "dark" ? value : "system";
}

function paletteValue(value: string | null | undefined): Palette {
  return value && Object.hasOwn(palettes, value) ? value as Palette : "white";
}

function readPreferences() {
  const root = document.documentElement;
  try {
    root.dataset.theme = modeValue(localStorage.getItem(modeKey));
    root.dataset.palette = paletteValue(localStorage.getItem(paletteKey));
  } catch {
    root.dataset.theme ??= "system";
    root.dataset.palette ??= "white";
  }
  window.dispatchEvent(new Event("ags-theme-change"));
}

export function initializeTheme() {
  readPreferences();
  window.addEventListener("storage", event => {
    if ((event.key === modeKey || event.key === paletteKey || event.key === null) && event.storageArea === localStorage) {
      readPreferences();
    }
  });
}

function subscribe(notify: () => void) {
  window.addEventListener("ags-theme-change", notify);
  return () => window.removeEventListener("ags-theme-change", notify);
}

function savePreferences(mode: Mode | undefined, palette: Palette | undefined) {
  const root = document.documentElement;
  if (mode) root.dataset.theme = mode;
  if (palette) root.dataset.palette = palette;
  try {
    if (mode) localStorage.setItem(modeKey, mode);
    if (palette) localStorage.setItem(paletteKey, palette);
  } catch {
    // Keep the current tab usable when the browser blocks storage.
  }
  window.dispatchEvent(new Event("ags-theme-change"));
}

function PaletteEditor({ mode, palette, close }: { mode: Mode; palette: Palette; close: () => void }) {
  const [modeDraft, setModeDraft] = useState<Mode>();
  const [paletteDraft, setPaletteDraft] = useState<Palette>();
  const previewMode = modeDraft ?? mode;
  const previewPalette = paletteDraft ?? palette;
  const changed = previewMode !== mode || previewPalette !== palette;

  return <ChatDialog title="테마" close={close} className="palette-editor">
    <div className="palette-content">
      <div className="palette-controls">
        <label className="palette-mode">화면 밝기
          <select value={previewMode} onChange={e => setModeDraft(modeValue(e.target.value))}>
            {Object.entries(modes).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
        <fieldset className="palette-list">
          <legend>내장 팔레트</legend>
          {Object.entries(palettes).map(([key, name]) => (
            <label key={key} className="palette-option">
              <span className="palette-swatch" data-palette={key} data-theme={previewMode} aria-hidden="true">
                <i /><i /><i /><i />
              </span>
              <span className="palette-name">
                <input type="radio" name="builtin-palette" value={key} checked={previewPalette === key}
                  onChange={e => setPaletteDraft(paletteValue(e.target.value))} />
                {name}
              </span>
            </label>
          ))}
        </fieldset>
      </div>
      <section className="palette-preview" aria-label="채팅 미리보기">
        <h3>채팅 미리보기</h3>
        <div className="palette-chat" data-palette={previewPalette} data-theme={previewMode}>
          <div className="palette-chat-header">{palettes[previewPalette]} · {modes[previewMode]}</div>
          <p className="user-message">다음 작업을 정리해 줘.</p>
          <div className="palette-chat-reply"><strong>AGS</strong><p>회의록에서 결정 사항과 남은 일을 나눠 볼게요.</p></div>
          <div className="palette-composer" aria-hidden="true"><span>메시지 입력</span><b>↑</b></div>
        </div>
      </section>
    </div>
    <footer className="palette-footer">
      <button type="button" className="primary" disabled={!changed} onClick={() => {
        savePreferences(previewMode !== mode ? previewMode : undefined, previewPalette !== palette ? previewPalette : undefined);
        close();
      }}>테마 적용</button>
    </footer>
  </ChatDialog>;
}

export function ThemeSetting() {
  const mode = useSyncExternalStore(subscribe, () => modeValue(document.documentElement.dataset.theme));
  const palette = useSyncExternalStore(subscribe, () => paletteValue(document.documentElement.dataset.palette));
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  useEffect(() => {
    if (!open && returnFocus.current) {
      opener.current?.focus({ preventScroll: true });
      returnFocus.current = false;
    }
  }, [open]);
  return <div className="theme-choice">
    <button type="button" ref={opener} aria-haspopup="dialog" onClick={() => setOpen(true)}>테마 설정 열기</button>
    <span>{palettes[palette]} · {modes[mode]}</span>
    {open && <PaletteEditor mode={mode} palette={palette} close={() => {
      returnFocus.current = true;
      setOpen(false);
    }} />}
  </div>;
}
