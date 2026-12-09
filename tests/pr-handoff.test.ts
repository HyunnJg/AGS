import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { exportPrEvidence } from "../examples/export-pr-evidence.ts";
import { comparePull } from "../examples/pr-comparison.ts";

test("병합 근거는 댓글의 대상, head에 등록된 CI와 병합 SHA를 별도로 보존한다", () => {
  const head = "1234567".padEnd(40, "a"), merge = "f".repeat(40), previous = "b".repeat(40);
  const url = "https://github.com/owner/repo/pull/7#issuecomment-9";
  let reviewed = head, body = "LGTM · 1234567", state = "MERGED", ci = "success";
  let move = false, snapshots = 0;
  function read(args: string[]) {
    if (args[0] === "pr") return JSON.stringify({state, headRefOid: move && ++snapshots > 1 ? previous : head,
      mergeCommit: state === "MERGED" ? {oid:merge} : null});
    if (args[1]?.includes("issues/comments/9")) return JSON.stringify({html_url:url, body});
    if (args.includes("--paginate")) {
      assert.ok(args[1]?.includes(head));
      return ci ? JSON.stringify({head_sha:head, name:"verify", status:"completed", conclusion:ci,
        html_url:"https://github.com/owner/repo/actions/runs/10/job/12"}) : "";
    }
    return reviewed;
  }
  function report() { return comparePull("owner/repo","7",url,reviewed.slice(0,7),read); }
  assert.match(report(), /리뷰 대상과 일치/);
  assert.match(report(), /1건 중 성공 1건/);
  assert.ok(report().includes(merge));
  reviewed = previous; body = "재검토 · bbbbbbb"; state = "OPEN"; ci = "failure";
  assert.match(report(), /불일치 · 재검토 필요/);
  assert.match(report(), /성공 0건/);
  assert.match(report(), /병합 기록 없음/);
  ci = "";
  assert.match(report(), /CI 등록 대상 · 미확인/);
  body = "LGTM"; assert.throws(report, /커밋 표기/);
  body = "재검토 · bbbbbbb"; move = true; assert.throws(report, /조회 중 PR/);
});

test("PR 근거 파일에 댓글과 제출된 리뷰를 구분하고 선택한 이슈의 줄을 보존한다", async t => {
  const directory = await mkdtemp(join(tmpdir(), "ags-pr-evidence-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const issue of [[], ["9"]]) {
    const calls: string[][] = [];
    function read(args: string[]) {
      calls.push(args);
      if (args[0] === "pr") return "# PR 7\nHead: fixture\n";
      if (args[0] === "issue") return "## Issue #9\n\n첫 줄\n둘째 줄\n";
      assert.ok(args.includes("--paginate"));
      if (args.includes("repos/owner/repo/issues/7/comments?per_page=100")) return "comment-url\n";
      assert.ok(args.includes("repos/owner/repo/pulls/7/reviews?per_page=100"));
      return "";
    }
    const file = exportPrEvidence(["owner/repo", "7", ...issue], directory, read);
    const report = await readFile(file, "utf8");
    assert.equal(calls.length, 3 + issue.length);
    assert.match(report, /조회 시작 UTC .*Z\n\n# PR 7/);
    assert.match(report, /## PR 대화 댓글\ncomment-url\n\n## 제출된 리뷰\n조회된 리뷰 없음/);
    assert.equal(report.includes("## Issue #9\n\n첫 줄\n둘째 줄"), issue.length === 1);
    // Each mode can run in the same millisecond on a fast filesystem.
    await rm(file);
  }
});

test("선택한 이슈 조회에 실패하면 불완전한 결과를 저장하지 않는다", async t => {
  const directory = await mkdtemp(join(tmpdir(), "ags-pr-failure-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  assert.throws(() => exportPrEvidence(["owner/repo", "7", "404"], directory, args => {
    if (args[0] === "issue") throw new Error("issue unavailable");
    return "";
  }), /issue unavailable/);
  assert.deepEqual(await readdir(directory), []);
});

test("같은 PR에서 고른 대화 댓글 하나의 원문과 수정 시각을 근거 파일에 남긴다", async t => {
  const dir = await mkdtemp(join(tmpdir(), "ags-pr-comment-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const link = "https://github.com/owner/repo/pull/7#issuecomment-12";
  const other = link.replace("comment-12", "comment-11");
  const updated = "2026-11-20T15:40:00Z";
  function read(args: string[]) {
    if (!args.includes("--jq")) return "";
    assert.ok(args.includes("repos/owner/repo/issues/7/comments?per_page=100"));
    assert.ok(args.includes("--paginate"));
    return [
      JSON.stringify({ created_at: updated, html_url: other }),
      JSON.stringify({ created_at: updated, html_url: link, updated_at: updated, body: "검토한 커밋\r\n\r\n# 결론" }),
    ].join("\n");
  }
  for (const issue of [[], ["9"]]) {
    const path = exportPrEvidence(["owner/repo", "7", ...issue, "--comment", link], dir, read);
    const report = await readFile(path, "utf8");
    assert.ok(report.includes(other));
    assert.ok(report.includes(`### 선택한 댓글 원문\n${link}\n마지막 수정 UTC ${updated}\n\n> 검토한 커밋\n> \n> # 결론`));
    await rm(path);
  }
  assert.throws(() => exportPrEvidence(["owner/repo", "7", "--comment", link.replace("/7#", "/8#")], dir, read), /찾을 수 없습니다/);
  assert.throws(() => exportPrEvidence(["owner/repo", "7", "--comment"], dir, read), /사용법/);
  assert.deepEqual(await readdir(dir), []);
});
