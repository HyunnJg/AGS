import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { comparePull } from "./pr-comparison.ts";

const prTemplate = `# PR {{.number}}
{{.url}}

PR state: {{.state}}
Head: {{.headRefOid}}

## Checks
{{range .statusCheckRollup}}{{if .name}}- {{.name}}: {{.status}} {{.conclusion}}{{with .detailsUrl}} · {{.}}{{end}}
{{else}}- {{.context}}: {{.state}}{{with .targetUrl}} · {{.}}{{end}}
{{end}}{{else}}- No checks reported
{{end}}`;
const commentsTemplate = "{{range .}}- {{.created_at}} · {{.html_url}}{{println}}{{end}}";
const reviewsTemplate = "{{range .}}{{if .submitted_at}}- {{.submitted_at}} · {{.state}}{{with .commit_id}} · {{.}}{{end}} · {{.html_url}}{{println}}{{end}}{{end}}";
const issueTemplate = "## Issue #{{.number}} · {{.title}}{{println}}{{.url}}{{println}}State: {{.state}}{{println}}{{println}}{{.body}}";

function readGitHub(args: string[]) {
  return execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 8 * 1024 * 1024 });
}

function commentEvidence(repo: string, pr: string, selectedUrl: string | undefined, read: typeof readGitHub) {
  const args = ["api", "--paginate", `repos/${repo}/issues/${pr}/comments?per_page=100`];
  if (!selectedUrl) return read([...args, "--template", commentsTemplate]).trimEnd() || "조회된 댓글 없음";

  // Keep the complete link index, but emit a body only for the exact URL on this PR.
  const filter = `.[] | ({created_at, html_url} + (if .html_url == ${JSON.stringify(selectedUrl)} then {updated_at, body} else {} end)) | @json`;
  const output = read([...args, "--jq", filter]).trimEnd();
  const comments: { created_at: string; html_url: string; updated_at?: string; body?: string }[] =
    output ? output.split("\n").map(line => JSON.parse(line)) : [];
  const selected = comments.find(comment => comment.html_url === selectedUrl);
  if (typeof selected?.body !== "string" || !selected.updated_at) throw new Error("이 PR의 대화 댓글 목록에서 선택한 링크를 찾을 수 없습니다.");
  const links = comments.map(comment => `- ${comment.created_at} · ${comment.html_url}`);
  const quote = selected.body.split(/\r\n|\r|\n/).map(line => `> ${line}`).join("\n");
  return [...links, "", "### 선택한 댓글 원문", selectedUrl, `마지막 수정 UTC ${selected.updated_at}`, "", quote].join("\n");
}

export function exportPrEvidence(args: string[], directory = ".", read = readGitHub) {
  const [repo, pr, ...options] = args;
  const usage = "사용법: node export-pr-evidence.ts 소유자/저장소 PR번호 [관련이슈번호] [--comment PR대화댓글URL] 또는 PR번호 뒤에 --compare PR대화댓글URL 리뷰커밋";
  if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo) || !pr || !/^[1-9]\d*$/.test(pr)) throw new Error(usage);
  if (options[0] === "--compare") {
    const [, url, commit] = options;
    if (options.length !== 3 || !url || !commit) throw new Error(usage);
    const report = comparePull(repo, pr, url, commit, read);
    const path = resolve(directory, `pr-${pr}-comparison-${new Date().toISOString().replaceAll(":", "-")}.md`);
    writeFileSync(path, report, { flag: "wx" });
    return path;
  }
  const issue = options[0] !== "--comment" ? options.shift() : undefined;
  const [flag, selectedUrl] = options;
  const validComment = options.length === 2 && flag === "--comment" && selectedUrl &&
    /^https:\/\/[^\s?#]+\/pull\/[1-9]\d*#issuecomment-[1-9]\d*$/.test(selectedUrl);
  if ((issue !== undefined && !/^[1-9]\d*$/.test(issue)) || (options.length && !validComment)) {
    throw new Error(usage);
  }
  const started = new Date().toISOString();
  const prInfo = read(["pr", "view", pr, "--repo", repo, "--json", "number,url,state,headRefOid,statusCheckRollup", "--template", prTemplate]);
  const comments = commentEvidence(repo, pr, selectedUrl, read);
  const reviews = read(["api", "--paginate", `repos/${repo}/pulls/${pr}/reviews?per_page=100`, "--template", reviewsTemplate]);
  const sections = [
    `조회 시작 UTC ${started}`, prInfo.trimEnd(),
    `## PR 대화 댓글\n${comments}`,
    "## 제출된 리뷰\n" + (reviews.trimEnd() || "조회된 리뷰 없음"),
  ];
  if (issue) {
    sections.push(read(["issue", "view", issue, "--repo", repo, "--json", "number,title,state,url,body", "--template", issueTemplate]).trimEnd());
  }
  const path = resolve(directory, `pr-${pr}-${started.replaceAll(":", "-")}.md`);
  writeFileSync(path, sections.join("\n\n") + "\n", { flag: "wx" });
  return path;
}

if (import.meta.main) {
  try {
    console.log(exportPrEvidence(process.argv.slice(2)));
  } catch (error) {
    console.error(error instanceof Error ? error.message : "GitHub 자료 수집에 실패했습니다.");
    process.exitCode = 1;
  }
}
