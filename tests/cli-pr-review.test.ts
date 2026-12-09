import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { reviewPr } from "../examples/review-pr-with-codex.ts";

const head = "a".repeat(40),
  base = "b".repeat(40);
const patch = "diff --git a/theme.css b/theme.css\n+  padding: 2rem;\n";
const url = "https://github.com/test/app/pull/2#issuecomment-4";
const response = {
  head,
  verdict: "no_findings",
  summary: "여백 변경 확인",
  findings: [],
  limitations: "정적 검토",
};

function folder(t: TestContext) {
  const path = mkdtempSync(join(tmpdir(), "ags-review-test-"));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

function read(program: string, args: string[]) {
  if (program === "codex" && args[0] === "--version") return "codex-cli test";
  if (program === "git" && args[0] === "merge-base") return base;
  if (program === "git" && args[0] === "diff") {
    assert.deepEqual(args.slice(-3), [base, head, "--"]);
    return patch;
  }
  if (program === "gh") {
    if (args[0] === "pr")
      return JSON.stringify({ headRefOid: head, baseRefOid: base, state: "OPEN", mergeCommit: null });
    if (args[1]?.includes("/issues/comments/"))
      return JSON.stringify({ html_url: url, body: "기존 검토 LGTM aaaaaaa" });
    if (args[1]?.includes("/check-runs")) return "";
    if (args[1]?.endsWith("/commits/aaaaaaa")) return head;
  }
  throw new Error("예상 밖의 명령 " + program + " " + args.join(" "));
}

test("선행 리뷰 없이 맡기고 같은 커밋의 재검토도 별도 파일로 보관한다", (t) => {
  const args = ["test/app", "2", folder(t)];
  const ask = (prompt: string) => {
    assert.ok(prompt.includes(head) && prompt.endsWith(patch));
    return JSON.stringify(response);
  };
  const first = reviewPr(args, read, ask);
  const second = reviewPr(args, read, ask);
  assert.notEqual(first, second);
  assert.match(readFileSync(first, "utf8"), /지적 사항 없음[\s\S]+정적 검토/);
});

test("다른 검토자의 의견은 모델 입력에서 제외하고 근거 파일에서 대조한다", (t) => {
  const result = reviewPr(["test/app", "2", folder(t), "--compare", url, "aaaaaaa"], read, (prompt) => {
    assert.ok(!prompt.includes("LGTM") && !prompt.includes(url));
    return JSON.stringify({
      ...response,
      verdict: "changes_requested",
      findings: ["theme.css:2 여백 재확인"],
    });
  });
  const report = readFileSync(result, "utf8");
  for (const value of ["수정 권고", "여백 재확인", url, "LGTM", "조회된 검사 없음"])
    assert.ok(report.includes(value));
});

test("실행 중 커밋 변경과 CLI 실패·잘못된 결과는 새 파일을 남기지 않는다", (t) => {
  const path = folder(t),
    args = ["test/app", "2", path];
  const initial = reviewPr(args, read, () => JSON.stringify(response));
  const prior = readFileSync(initial, "utf8");
  let moved = false;
  const changing = (program: string, argv: string[]) =>
    moved && program === "gh"
      ? JSON.stringify({ headRefOid: "c".repeat(40), baseRefOid: base })
      : read(program, argv);
  assert.throws(
    () =>
      reviewPr(args, changing, () => {
        moved = true;
        return JSON.stringify(response);
      }),
    /바뀌었습니다/,
  );
  for (const raw of [
    "{}",
    JSON.stringify({ ...response, head: base }),
    JSON.stringify({ ...response, verdict: "changes_requested" }),
    JSON.stringify({ ...response, summary: "x".repeat(2049) }),
  ])
    assert.throws(() => reviewPr(args, read, () => raw));
  assert.throws(
    () =>
      reviewPr(args, read, () => {
        throw new Error("offline");
      }),
    /offline/,
  );
  for (const diff of ["", "한".repeat(90_000)]) {
    const oversized = (p: string, argv: string[]) =>
      p === "git" && argv[0] === "diff" ? diff : read(p, argv);
    let called = false;
    assert.throws(
      () =>
        reviewPr(args, oversized, () => {
          called = true;
          return "";
        }),
      /256 KiB/,
    );
    assert.equal(called, false);
  }
  assert.equal(readdirSync(path).length, 1);
  assert.equal(readFileSync(initial, "utf8"), prior);
});
