// A compact, versionable section state file. Existing full exports keep their original format.
type Read = (args: string[]) => string;
type Pull = { url: string; state: string; headRefOid: string; mergeCommit: { oid: string } | null };
type Check = { name: string; head_sha: string; status: string; conclusion: string | null; html_url: string };

export function comparePull(repo: string, number: string, url: string, revision: string, read: Read, expectedHead?: string) {
  const pullUrl = `https://github.com/${repo}/pull/${number}`;
  const id = url.slice(pullUrl.length).match(/^#issuecomment-([1-9]\d*)$/)?.[1];
  if (!url.startsWith(pullUrl) || !id || !/^[a-f\d]{7,40}$/i.test(revision))
    throw new Error("같은 PR의 리뷰 댓글 링크와 댓글이 지목한 커밋(7~40자리)이 필요합니다.");
  const pull = (): Pull => JSON.parse(read(["pr", "view", number, "--repo", repo, "--json", "url,state,headRefOid,mergeCommit"]));
  const first = pull();
  if (expectedHead && first.headRefOid !== expectedHead) throw new Error("근거를 조회한 PR head가 검토 대상과 다릅니다.");
  const api = (route: string) => ["api", `repos/${repo}/${route}`];
  const comment = JSON.parse(read(api(`issues/comments/${id}`))) as {html_url: string; body: string};
  if (comment.html_url !== url) throw new Error("선택한 댓글이 해당 PR에 속하지 않습니다.");
  const reviewed = read([...api(`commits/${revision}`), "--jq", ".sha"]).trim();
  if (!/^[a-f\d]{40}$/.test(reviewed) || !reviewed.startsWith(revision.toLowerCase()))
    throw new Error("리뷰 대상 커밋을 확인할 수 없습니다.");
  const line = comment.body.split(/\r?\n/).find(line =>
    line.match(/\b[a-f\d]{7,40}\b/gi)?.some(hash => hash.toLowerCase() === revision.toLowerCase()));
  if (!line) throw new Error("선택한 댓글에서 해당 커밋 표기를 찾지 못했습니다.");
  const head = first.headRefOid;
  const output = read([...api(`commits/${head}/check-runs?per_page=100`), "--paginate", "--jq",
    '.check_runs[] | select(.app.slug == "github-actions") | {name,head_sha,status,conclusion,html_url} | @json']).trim();
  const checks: Check[] = output ? output.split("\n").map(row => JSON.parse(row)) : [];
  if (checks.some(check => check.head_sha !== head)) throw new Error("검사 대상 커밋이 조회한 PR head와 다릅니다.");
  const last = pull();
  if (last.headRefOid !== head || last.state !== first.state || last.mergeCommit?.oid !== first.mergeCommit?.oid)
    throw new Error("조회 중 PR 커밋 또는 병합 상태가 바뀌었습니다. 다시 조회하세요.");
  const commit = (sha: string) => `[\`${sha}\`](https://github.com/${repo}/commit/${sha})`;
  const ok = checks.filter(check => check.status === "completed" && check.conclusion === "success").length;
  const ci = !checks.length ? "조회된 검사 없음" : `${checks.length}건 중 성공 ${ok}건`;
  const merged = first.state === "MERGED" && first.mergeCommit;
  // Quote external labels as literal text inside Markdown.
  const literal = (text: string) => text.replace(/[\\`*_{}\[\]()<>#!|~]/g, "\\$&");
  const rows = [
    `# [${repo} #${number}](${pullUrl}) 병합 근거`,
    "", `조회 UTC ${new Date().toISOString()} · PR 상태 ${first.state}`, "",
    `- 리뷰 대상 · ${commit(reviewed)} · [검토 댓글](${url})`,
    `- PR head · ${commit(head)} · 리뷰 대상과 ${reviewed === head ? "일치" : "불일치 · 재검토 필요"}`,
    `- CI 등록 대상 · ${checks.length ? commit(head) : "미확인"} · GitHub Actions ${ci}`,
    `- 최종 병합 · ${merged ? commit(merged.oid) : "병합 기록 없음"}`,
    "", "## 검토 댓글 발췌", "", literal(line.trim().slice(0, 400)), "", "## 조회 당시 검사", "",
  ];
  // Keep the section state within the existing reader's size limit even for large matrices.
  for (const check of checks.toSorted((a,b) => Number(a.conclusion === "success") - Number(b.conclusion === "success")).slice(0, 8)) {
    const run = check.html_url.match(/\/actions\/runs\/(\d+)\//)?.[1];
    rows.push(`- [${literal(check.name.slice(0,100))}${run ? ` · 실행 ${run}` : ""}](${check.html_url}) · ${check.conclusion ?? check.status}`);
  }
  rows.push("", `[이 커밋의 검사 전체](https://github.com/${repo}/commit/${head}/checks)`);
  return rows.join("\n") + "\n";
}
