const { dialog } = require("electron");
const { execFile } = require("node:child_process");
const { workspacePicker } = require("./workspaces.cjs");
const { existsSync, realpathSync } = require("node:fs");
const { dirname, isAbsolute, join, relative, sep } = require("node:path");
const { promisify } = require("node:util");

const run = promisify(execFile);
const filters = [{ name: "AGS 작업실 백업", extensions: ["ags-backup"] }];
const stamp = () => new Date().toISOString().slice(0, 19).replaceAll(":", "-");

function insideWorkspace(directory, folder) {
  const path = relative(realpathSync.native(directory), realpathSync.native(folder));
  return !isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep);
}

// Keep paths in the main process and pass them as separate arguments to the bundled CLI.
function backupCommand(directory, ...args) {
  return run(join(__dirname, "node.exe"), [join(__dirname, "dist/scripts/state-backup.js"), ...args], {
    windowsHide: true, env: { ...process.env, AGS_STATE_DIR: directory },
  });
}

function attachBackup(window, directory, trusted) {
  let pendingFile;
  let activity;
  const inform = (message, detail) => dialog.showMessageBoxSync(window, {
    type: "info", message, detail, buttons: ["확인"], cancelId: 0,
  });
  function confirm(message, detail, action) {
    return dialog.showMessageBoxSync(window, {
      type: "warning", message, detail, buttons: ["취소", action], defaultId: 0, cancelId: 0,
    }) === 1;
  }
  const picker = workspacePicker(window, directory, inform, confirm, () => !pendingFile && !activity);

  function chooseExport() {
    const file = dialog.showSaveDialogSync(window, {
      title: "백업 파일 만들기", defaultPath: "AGS-" + stamp() + ".ags-backup", filters,
    });
    if (!file) return;
    if (!file.toLowerCase().endsWith(".ags-backup") || existsSync(file) || insideWorkspace(directory, dirname(file))) {
      inform("작업실 밖에 새 파일을 지정하세요.", "확장자는 .ags-backup을 사용하세요. 기존 파일은 덮어쓰지 않습니다.");
      return;
    }
    if (!confirm("작업실을 종료하고 백업할까요?",
      `진행 중인 작업이 중단될 수 있습니다. 대화와 첨부 발췌, 호출 기록이 암호화되지 않은 파일에 저장됩니다.\n\n작업실\n${directory}\n\n저장 위치\n${file}`,
      "종료하고 백업")) return;
    // A normal window close first saves drafts and can still be cancelled.
    pendingFile = file;
    window.close();
  }

  async function runStep(message, ...args) {
    activity = message;
    window.setProgressBar(2);
    try {
      return await backupCommand(directory, ...args);
    } finally {
      activity = undefined;
      window.setProgressBar(-1);
    }
  }

  async function restore() {
    const [file] = dialog.showOpenDialogSync(window, {
      title: "복원할 AGS 백업 선택", properties: ["openFile"], filters,
    }) ?? [];
    if (!file) return;
    let summary;
    try {
      const { stdout } = await runStep("백업 파일을 확인하고 있습니다.", "preview", file);
      summary = JSON.parse(stdout);
      if (![summary.projects, summary.sessions, summary.turns].every(n => Number.isSafeInteger(n) && n >= 0) ||
          typeof summary.digest !== "string" || !/^[a-f0-9]{64}$/.test(summary.digest)) throw new Error("Invalid preview");
    } catch {
      inform("백업 파일을 확인하지 못했습니다.", "파일이 손상되지 않았는지, 현재 AGS에서 열 수 있는 백업인지 확인하세요.");
      return;
    }
    const [parent] = dialog.showOpenDialogSync(window, {
      title: "새 작업실을 만들 상위 폴더 선택", properties: ["openDirectory"],
    }) ?? [];
    if (!parent) return;
    if (insideWorkspace(directory, parent)) {
      inform("현재 작업실 밖의 폴더를 선택하세요.", "복원본은 별도 폴더에 보관합니다.");
      return;
    }
    const destination = join(realpathSync.native(parent), `AGS-복원-${stamp()}`);
    const counts = `프로젝트 ${summary.projects}개 · 대화 ${summary.sessions}개 · 총 ${summary.turns}턴`;
    if (!confirm("새 폴더에 복원할까요?",
      `${counts}\n보관한 대화와 독립 검토도 포함합니다.\n\n본인이 만든 백업인지 확인하세요. 현재 작업실은 그대로 유지됩니다.\n\n백업 파일\n${file}\n\n새 작업실\n${destination}`,
      "새 폴더에 복원")) return;
    try {
      await runStep("백업을 복원하고 있습니다.", "restore", file, destination, `--expect-sha256=${summary.digest}`);
    } catch (error) {
      if (error.code !== 2) throw error;
      inform("확인한 백업 파일이 바뀌었습니다.", "새 작업실을 만들지 않았습니다. 백업을 다시 선택하고 내용을 확인하세요.");
      return;
    }
    picker.remember(destination);
    const open = dialog.showMessageBoxSync(window, {
      type: "info", message: "새 작업실을 복원했습니다.",
      detail: `${destination}\n\n새 창에서 열 수 있습니다. API 키와 폴더 쓰기 권한은 다시 설정하세요. 기본 작업실은 바뀌지 않습니다.`,
      buttons: ["닫기", "복원본 열기"], defaultId: 0, cancelId: 0,
    });
    if (open === 1) picker.open(destination);
  }

  window.on("close", event => {
    if (!activity) return;
    event.preventDefault();
    inform(activity, "완료한 뒤 창을 닫아 주세요.");
  });
  window.webContents.ipc.on("ags:workspace-backup", async (event, action) => {
    if (pendingFile || activity || !trusted(event)) return;
    try {
      if (action === "export") chooseExport();
      if (action === "restore") await restore();
      if (action === "reopen") picker.show();
    } catch {
      // Do not surface CLI stderr or backup contents.
      if (action === "restore") inform("백업을 복원하지 못했습니다.", "파일 형식과 백업 버전, 폴더 권한을 확인하세요.");
      else if (action === "reopen") inform("작업실 목록을 열지 못했습니다.", "다시 시도하세요.");
      else {
        pendingFile = undefined;
        inform("백업 위치를 선택하지 못했습니다.", "파일 경로와 폴더 권한을 확인하세요.");
      }
    }
  });
  return {
    cancelExport() { pendingFile = undefined; },
    async afterShutdown(clean) {
      if (!pendingFile) return;
      try {
        if (!clean) throw new Error("Server did not stop cleanly");
        await backupCommand(directory, "export", pendingFile);
        dialog.showMessageBoxSync({ type: "info", message: "백업 파일을 저장했습니다.",
          detail: pendingFile, buttons: ["확인"], cancelId: 0 });
      } catch {
        dialog.showErrorBox("백업을 만들지 못했습니다", "작업실이 정상 종료됐는지 확인하고 새 파일 이름으로 다시 시도하세요.");
      }
    },
  };
}

module.exports = { attachBackup };
