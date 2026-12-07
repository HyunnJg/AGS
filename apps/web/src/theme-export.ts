import { palettes, themeColors, type BuiltinPalette, type TokenTheme } from "../../../packages/contracts/src/theme.ts";

// Resolve both modes from the preview so the shipped CSS remains the source of the built-in colors.
export function exportBuiltinTheme(base: BuiltinPalette, preview: HTMLElement): TokenTheme {
  const sample = document.createElement("span");
  sample.hidden = true;
  sample.style.forcedColorAdjust = "none";
  preview.append(sample);
  const tokens: TokenTheme["tokens"] = {};
  function readColor(key: string, mode: "light" | "dark") {
    sample.style.colorScheme = mode;
    sample.style.color = `var(${key})`;
    const rgb = getComputedStyle(sample).color.match(/^rgb\((\d+), (\d+), (\d+)\)$/);
    if (!rgb) throw new Error("팔레트 색상을 읽지 못했습니다.");
    return "#" + rgb.slice(1).map(channel => Number(channel).toString(16).padStart(2, "0")).join("");
  }
  try {
    for (const key of themeColors) {
      tokens[key] = { light: readColor(key, "light"), dark: readColor(key, "dark") };
    }
    tokens["--radius-control"] = Number.parseInt(getComputedStyle(sample).getPropertyValue("--radius-control"), 10);
  } finally {
    sample.remove();
  }
  return { version: 1, base, name: palettes[base], tokens };
}
