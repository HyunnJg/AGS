import { useSyncExternalStore } from "react";

const storageKey = "ags-theme";
type Theme = "system" | "light" | "dark";

function themeValue(value: unknown): Theme {
  return value === "light" || value === "dark" ? value : "system";
}

function applyTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  window.dispatchEvent(new Event("ags-theme-change"));
}

function readPreference() {
  try {
    applyTheme(themeValue(localStorage.getItem(storageKey)));
  } catch {
    applyTheme("system");
  }
}

export function initializeTheme() {
  readPreference();
  window.addEventListener("storage", event => {
    if (event.storageArea === localStorage && (event.key === storageKey || event.key === null)) readPreference();
  });
}

function subscribe(notify: () => void) {
  window.addEventListener("ags-theme-change", notify);
  return () => window.removeEventListener("ags-theme-change", notify);
}

function saveTheme(theme: Theme) {
  applyTheme(theme);
  try {
    localStorage.setItem(storageKey, theme);
  } catch {
    // The selected theme still applies to this tab when browser storage is unavailable.
  }
}

export function ThemeSetting() {
  const theme = useSyncExternalStore(subscribe, () => themeValue(document.documentElement.dataset.theme));
  return <label className="theme-choice">
    화면 테마
    <select value={theme} onChange={e => saveTheme(themeValue(e.target.value))}>
      <option value="system">시스템 설정 따르기</option>
      <option value="light">라이트</option>
      <option value="dark">다크</option>
    </select>
  </label>;
}
