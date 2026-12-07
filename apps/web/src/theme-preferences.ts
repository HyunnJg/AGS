import { isBuiltinPalette, isTokenTheme, themeColors, type BuiltinPalette, type TokenTheme } from "../../../packages/contracts/src/theme.ts";

export const modes = { system: "시스템 설정 따르기", light: "라이트", dark: "다크" } as const;
export type Mode = keyof typeof modes;
export type Selection = BuiltinPalette | "custom";
export interface PalettePreference { selected: Selection; custom: TokenTheme | null }
const initial: PalettePreference = { selected: "white", custom: null };
const modeKey = "ags-theme";
const paletteKey = "ags-palette";
let palette = initial;

export function modeValue(value: string | null | undefined): Mode {
  return value === "light" || value === "dark" ? value : "system";
}

// Older browsers of AGS stored just the built-in palette ID.
export function decodePalette(raw: string | null): PalettePreference {
  if (isBuiltinPalette(raw)) return { selected: raw, custom: null };
  if (!raw) return initial;
  try {
    const data = JSON.parse(raw);
    if ((isBuiltinPalette(data?.selected) || data?.selected === "custom") && isTokenTheme(data.custom)) {
      return { selected: data.selected, custom: data.custom };
    }
  } catch { /* Recover the default palette when stored data is damaged. */ }
  return initial;
}

export function themeProperties(theme: TokenTheme | null) {
  const properties: Record<string, string> = {};
  if (!theme) return properties;
  for (const key of themeColors) {
    const pair = theme.tokens[key];
    if (pair) properties[key] = `light-dark(${pair.light}, ${pair.dark})`;
  }
  const radius = theme.tokens["--radius-control"];
  if (radius !== undefined) properties["--radius-control"] = `${radius}px`;
  return properties;
}

function applyPalette(next: PalettePreference) {
  const root = document.documentElement;
  const custom = next.selected === "custom" ? next.custom : null;
  root.dataset.palette = next.selected === "custom" ? custom?.base ?? "white" : next.selected;
  const overrides = themeProperties(custom);
  for (const key of [...themeColors, "--radius-control"]) {
    if (overrides[key]) root.style.setProperty(key, overrides[key]);
    else root.style.removeProperty(key);
  }
  palette = next;
}

function readPreferences() {
  try {
    document.documentElement.dataset.theme = modeValue(localStorage.getItem(modeKey));
    applyPalette(decodePalette(localStorage.getItem(paletteKey)));
  } catch {
    document.documentElement.dataset.theme ??= "system";
    applyPalette(palette);
  }
  window.dispatchEvent(new Event("ags-theme-change"));
}

export function initializeTheme() {
  readPreferences();
  window.addEventListener("storage", event => {
    if ((event.key === modeKey || event.key === paletteKey || event.key === null) && event.storageArea === localStorage) readPreferences();
  });
}

export function subscribe(notify: () => void) {
  window.addEventListener("ags-theme-change", notify);
  return () => window.removeEventListener("ags-theme-change", notify);
}
export const currentMode = () => modeValue(document.documentElement.dataset.theme);
export const currentPalette = () => palette;

export function savePreferences(mode: Mode | undefined, next: PalettePreference | undefined) {
  if (mode) document.documentElement.dataset.theme = mode;
  if (next) applyPalette(next);
  try {
    if (mode) localStorage.setItem(modeKey, mode);
    if (next) localStorage.setItem(paletteKey, next.custom ? JSON.stringify(next) : next.selected);
  } catch {
    // Keep the current tab usable when the browser blocks storage.
  }
  window.dispatchEvent(new Event("ags-theme-change"));
}
