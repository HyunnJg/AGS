import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("Windows PowerShell 5.1에서 PR 인계 예시의 템플릿과 결과 파일을 보존한다", {
  skip: process.platform !== "win32",
}, async (t) => {
  const guide = await readFile("docs/PR_REVIEW_HANDOFF.md", "utf8");
  const example = /^`{3}powershell\r?\n([\s\S]*?)^`{3}/m.exec(guide)?.[1];
  assert.ok(example, "인계 문서의 PowerShell 예시");
  const folder = await mkdtemp(join(tmpdir(), "ags-handoff-"));
  t.after(() => rm(folder, { recursive: true, force: true }));

  // Forward the arguments through a real native executable. A PowerShell-only
  // mock would still see quotes that legacy native argument passing strips.
  const fixture = `
$ErrorActionPreference = 'Stop'
function gh {
  $index = [Array]::IndexOf($args, '--template')
  if ($index -lt 0) { throw 'Missing template argument' }
  $env:AGS_TEST_TEMPLATE = $args[$index + 1]
  $probe = "process.argv[process.argv.indexOf('--template') + 1] === process.env.AGS_TEST_TEMPLATE"
  $intact = & $env:AGS_TEST_NODE -p $probe -- @args
  if ($LASTEXITCODE -ne 0 -or $intact -ne 'true') { throw 'Native template argument changed' }
  if ($args[0] -eq 'pr') { return 'fixture-head' }
  if ($args -match '/comments\\?') { return 'fixture-comment' }
  if ($args -match '/reviews\\?') { return 'fixture-review' }
  throw 'Unexpected GitHub request'
}
`;
  // Pass the pasted example as Unicode, including its multiline here-string.
  const command = Buffer.from(fixture + example, "utf16le").toString("base64");
  const result = spawnSync("powershell.exe",
    ["-NoProfile", "-NonInteractive", "-OutputFormat", "Text", "-EncodedCommand", command],
    { cwd: folder, env: { ...process.env, AGS_TEST_NODE: process.execPath }, windowsHide: true, encoding: "utf8" });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
  const files = await readdir(folder);
  assert.equal(files.length, 1);
  const [name = ""] = files;
  assert.match(name, /\.md$/);
  const report = await readFile(join(folder, name), "utf8");
  assert.match(report, /fixture-head/);
  assert.match(report, /## PR 대화 댓글\r?\nfixture-comment/);
  assert.match(report, /## 제출된 리뷰\r?\nfixture-review/);
});
