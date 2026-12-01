import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { isAbsolute, relative, resolve, sep } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const { marked } = createRequire(new URL("../apps/web/package.json", import.meta.url))("marked");

test("배포본 README의 로컬 링크가 패키지 안에서 열린다", () => {
  const readme = pathToFileURL(resolve("README.md"));
  const missing = [];
  marked.walkTokens(marked.lexer(readFileSync(readme, "utf8")), token => {
    if (token.type !== "link") return;
    const url = new URL(token.href, readme);
    if (url.protocol !== "file:") return;
    const target = fileURLToPath(url);
    const path = relative(process.cwd(), target);
    if (path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path) || !existsSync(target)) {
      missing.push(token.href);
    }
  });
  assert.deepEqual(missing, [], "배포 폴더에서 열 수 없는 README 링크");
});
