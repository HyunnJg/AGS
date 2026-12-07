export const palettes = { white: "백", black: "흑", pink: "분홍", sky: "하늘", lime: "연두", plum: "자주" } as const;
export type BuiltinPalette = keyof typeof palettes;
export const themeColors = [
  "--canvas", "--surface", "--surface-sidebar", "--surface-subtle", "--surface-hover", "--text", "--text-muted",
  "--border", "--border-control", "--accent", "--accent-hover", "--on-accent", "--accent-text", "--accent-tint",
  "--accent-border", "--focus",
] as const;
type ColorKey = typeof themeColors[number];
interface ColorPair { light: string; dark: string }
export interface TokenTheme {
  version: 1;
  name: string;
  base: BuiltinPalette;
  tokens: Partial<Record<ColorKey, ColorPair>> & { "--radius-control"?: number };
}
export const maxThemeBytes = 16 * 1024;
export function isBuiltinPalette(value: unknown): value is BuiltinPalette {
  return typeof value === "string" && Object.hasOwn(palettes, value);
}
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function color(value: unknown): value is string {
  return typeof value === "string" && /^#[a-f0-9]{6}$/i.test(value);
}
export function isTokenTheme(value: unknown): value is TokenTheme {
  if (!record(value) || value.version !== 1 || !isBuiltinPalette(value.base) ||
      typeof value.name !== "string" || !value.name.trim() || value.name.length > 80 ||
      /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value.name) || !record(value.tokens) ||
      Object.keys(value).some(key => !["version", "name", "base", "tokens"].includes(key))) return false;
  return Object.entries(value.tokens).every(([key, entry]) => {
    if (key === "--radius-control") return typeof entry === "number" && Number.isInteger(entry) && entry >= 0 && entry <= 24;
    return themeColors.some(token => token === key) && record(entry) && Object.keys(entry).length === 2 &&
      color(entry.light) && color(entry.dark);
  });
}

export function parseThemeJson(text: string): TokenTheme {
  if (new TextEncoder().encode(text).length > maxThemeBytes) throw new Error("16 KiB 이하의 테마 파일을 선택하세요.");
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("JSON 문법을 확인하세요.");
  }
  if (!isTokenTheme(value)) throw new Error("테마 v1 형식을 확인하세요. 허용된 토큰과 라이트·다크 색상(#RRGGBB), 0~24의 정수 반경을 사용하세요.");
  return value;
}
