const { app, safeStorage, dialog } = require("electron");
const { readFileSync, writeFileSync, renameSync, rmSync } = require("node:fs");
const { join } = require("node:path");
const { randomUUID } = require("node:crypto");

// Only persist the fields needed to reopen the editor. Never serialize browser storage wholesale.
function snapshot(value) {
  const { session, drafts, theme, palette, width } = value;
  if (value.version !== 1 || typeof session !== "string" || !Array.isArray(drafts) ||
      !drafts.every(pair => Array.isArray(pair) && pair.length === 2 && pair.every(v => typeof v === "string")) ||
      ![theme, palette, width].every(v => v === null || typeof v === "string")) {
    throw new Error("Invalid desktop resume data");
  }
  return { version: 1, session, drafts, theme, palette, width };
}

function attachResume(web, origin) {
  const file = join(app.getPath("userData"), "resume.bin");
  const trusted = event => event.senderFrame === web.mainFrame && web.mainFrame.url === `${origin}/`;
  let writable = false;
  web.ipc.on("ags:restore", event => {
    event.returnValue = read(event);
  });
  function read(event) {
    if (!trusted(event)) return null;
    writable = false;
    try {
      const state = snapshot(JSON.parse(safeStorage.decryptString(readFileSync(file))));
      writable = true;
      return state;
    } catch (error) {
      if (error.code === "ENOENT") writable = true;
      else dialog.showErrorBox("이전 초안을 열 수 없습니다",
        `기존 복원 파일을 보존합니다. 이번 실행에서는 초안을 저장할 수 없습니다. 종료 전에 내용을 복사하세요.\n${file}`);
      return null;
    }
  }
  // beforeunload needs a definite answer before Chromium tears down the renderer.
  web.ipc.on("ags:save", (event, value) => {
    if (!trusted(event) || !writable) {
      event.returnValue = false;
      return;
    }
    const pending = `${file}.${randomUUID()}.tmp`;
    try {
      const encrypted = safeStorage.encryptString(JSON.stringify(snapshot(value)));
      writeFileSync(pending, encrypted, { flag: "wx", flush: true });
      renameSync(pending, file);
      event.returnValue = true;
    } catch {
      try { rmSync(pending, { force: true }); } catch { /* Never remove the previous snapshot. */ }
      event.returnValue = false;
    }
  });
}

module.exports = { attachResume };
