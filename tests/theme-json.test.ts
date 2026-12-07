import assert from "node:assert/strict";
import test from "node:test";
import { parseThemeJson, type TokenTheme } from "../packages/contracts/src/theme.ts";
import { decodePalette, themeProperties } from "../apps/web/src/theme-preferences.ts";

const theme: TokenTheme = { version: 1, name: "바다 유리", base: "sky", tokens: {
  "--accent": { light: "#16675f", dark: "#91ded2" }, "--radius-control": 0,
} };

test("테마 v1의 색상 쌍과 0px 반경을 왕복하고 누락된 토큰은 상속한다", () => {
  assert.deepEqual(parseThemeJson(JSON.stringify(theme)), theme);
  assert.deepEqual(themeProperties(theme), { "--accent": "light-dark(#16675f, #91ded2)", "--radius-control": "0px" });
  assert.deepEqual(themeProperties(null), {});
  assert.deepEqual(parseThemeJson(JSON.stringify({ ...theme, tokens: {} })).tokens, {});
});

test("테마 계약은 버전·크기·허용 키와 숫자 및 색 값의 형식을 검사한다", () => {
  for (const tokens of [null, [], { "--unknown": 1 }, { "--radius-control": -1 }, { "--radius-control": 25 },
    { "--radius-control": 1.5 }, { "--radius-control": "6px" }, { "--accent": { light: "#abcdef" } },
    { "--accent": { light: "red", dark: "#abcdef" } }, { "--accent": { light: "#abcdee", dark: "#abcdef", extra: 1 } }]) {
    assert.throws(() => parseThemeJson(JSON.stringify({ ...theme, tokens })));
  }
  for (const patch of [{ version: 2 }, { base: "unknown" }, { name: " " }, { extra: true }]) {
    assert.throws(() => parseThemeJson(JSON.stringify({ ...theme, ...patch })));
  }
  assert.throws(() => parseThemeJson(JSON.stringify(theme) + " ".repeat(16384)));
  assert.throws(() => parseThemeJson("{"));
});

test("기존 내장 팔레트와 저장된 사용자 슬롯을 복원하고 손상된 데이터는 백 팔레트로 되돌린다", () => {
  assert.deepEqual(decodePalette("sky"), { selected: "sky", custom: null });
  for (const selected of ["custom", "plum"]) {
    assert.deepEqual(decodePalette(JSON.stringify({ selected, custom: theme })), { selected, custom: theme });
  }
  for (const value of [null, "unknown", "{", "null", JSON.stringify({ selected: "custom", custom: {} })]) {
    assert.deepEqual(decodePalette(value), { selected: "white", custom: null });
  }
});
