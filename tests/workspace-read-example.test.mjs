import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { openBrowserWorkspace } from "./fixtures/browser-workspace.mjs";

test("게임 문서 검색 결과에서 일치한 한 줄을 첨부하고 필요하면 범위를 늘린다", { timeout: 60_000 }, async t => {
  const { page, pageErrors } = await openBrowserWorkspace(t);
  await page.setViewportSize({ width: 900, height: 800 });
  const openProject = page.getByRole("button", { name: "프로젝트 · 파일", exact: true });
  const panel = page.getByRole("dialog", { name: "프로젝트 · 파일" });
  const button = name => panel.getByRole("button", { name, exact: true });
  await openProject.click();
  await panel.getByLabel("프로젝트 이름").fill("게임 규칙 확인");
  await button("프로젝트 만들기").click();
  await panel.getByLabel("작업 폴더 절대 경로").fill(resolve("examples/P2-game-design"));
  await button("읽기 전용 연결").click();
  await button("02-출시-결정.md").waitFor();
  await button("섹션에서 새 대화").click();
  await panel.waitFor({ state: "hidden" });
  await openProject.click();
  await panel.getByText("파일 내용 검색", { exact: true }).click();
  await panel.getByLabel("검색 문구").fill("달빛 여관 귀환");
  await button("검색").click();
  await panel.getByRole("button", { name: /02-출시-결정.md · 79줄/ }).click();
  await panel.locator("pre").filter({ hasText: "튜토리얼 예외" }).waitFor();
  const end = panel.getByLabel("첨부 끝 줄");
  assert.equal(await panel.getByLabel("첨부 시작 줄").inputValue(), "79");
  assert.equal(await end.inputValue(), "79");
  await button("현재 대화에 첨부").click();
  await panel.getByText("79–79줄을 첨부했습니다.", { exact: true }).waitFor();
  await end.fill("83");
  await button("현재 대화에 첨부").click();
  await panel.getByText("79–83줄을 첨부했습니다.", { exact: true }).waitFor();
  await button("작업공간 닫기").click();
  await page.getByText("첨부 자료 2개", { exact: true }).click();
  const excerpts = page.locator("details").filter({ has: page.getByText("첨부 자료 2개", { exact: true }) }).locator("pre");
  await excerpts.filter({ hasText: /^## 달빛 여관 귀환$/ }).waitFor();
  await excerpts.filter({ hasText: "튜토리얼 예외" }).waitFor();
  assert.deepEqual(pageErrors, []);
});

test("배포 예제의 전시 기록을 질문하고 대화·활동·호출 로그에서 근거를 확인한다", { timeout: 60_000 }, async t => {
  const { page, pageErrors } = await openBrowserWorkspace(t);
  await page.setViewportSize({ width: 900, height: 800 });
  const example = resolve("examples/P2-workspace");
  const openProject = page.getByRole("button", { name: "프로젝트 · 파일", exact: true });
  const project = page.getByRole("dialog", { name: "프로젝트 · 파일" });
  await openProject.click();
  await project.getByLabel("프로젝트 이름").fill("전시 기록 확인");
  await project.getByRole("button", { name: "프로젝트 만들기" }).click();
  await project.getByLabel("작업 폴더 절대 경로").fill(example);
  await project.getByRole("button", { name: "읽기 전용 연결" }).click();
  await project.getByRole("button", { name: "INDEX.md", exact: true }).waitFor();
  await project.getByRole("button", { name: "섹션에서 새 대화" }).click();
  const grant = page.getByRole("checkbox", { name: "이번 요청에서 작업 폴더 읽기 허용" });
  assert.equal(await grant.isChecked(), false);
  await grant.click();
  await page.getByText(/문구 검색은 “검색어”/).waitFor();
  const question = "“인쇄본”을 언제 어디로 옮겼는지 찾아줘";
  const input = page.getByRole("textbox", { name: "메시지", exact: true });
  await input.fill(question);
  await input.press("Enter");
  const turn = page.getByRole("article").filter({ has: page.getByText(question, { exact: true }) });
  await turn.getByText(/원문 · notes\/register\.md · 5줄\s+11월 9일 · 인쇄본을 자료실로 이관했다\./).waitFor();
  assert.equal(await grant.isChecked(), false);
  async function checkReads(container) {
    await container.getByText("작업 폴더 조회 · 2회", { exact: true }).click();
    await container.getByText("본문 검색 · “인쇄본” · notes/register.md · 5줄", { exact: true }).waitFor();
    await container.getByText("파일 읽기 · notes/register.md · 5–5줄", { exact: true }).waitFor();
  }
  await checkReads(turn);
  await openProject.click();
  await project.getByRole("button", { name: "활동 기록", exact: true }).click();
  const activity = project.getByRole("region", { name: "프로젝트 활동 기록" });
  for (const action of ["대화 도구 · 본문 검색", "대화 도구 · 파일 읽기"]) {
    const row = activity.getByRole("listitem").filter({ hasText: action });
    await row.getByText("notes/register.md · 5–5줄", { exact: true }).waitFor();
  }
  await project.getByRole("button", { name: "작업공간 닫기" }).click();
  await page.getByRole("button", { name: "설정", exact: true }).click();
  await page.getByRole("button", { name: "호출 로그", exact: true }).click();
  await checkReads(page.getByRole("region", { name: "호출 상세" }));
  assert.deepEqual(pageErrors, []);
});
