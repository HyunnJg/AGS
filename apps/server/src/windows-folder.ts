import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const dialog = `
  $ErrorActionPreference = 'Stop'
  Add-Type -AssemblyName System.Windows.Forms
  [System.Windows.Forms.Application]::EnableVisualStyles()
  $owner = New-Object System.Windows.Forms.Form
  $owner.TopMost = $true
  $picker = New-Object System.Windows.Forms.FolderBrowserDialog
  try {
    $picker.Description = 'AGS 작업 폴더 선택'
    $picker.ShowNewFolderButton = $false
    if ($picker.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) {
      [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
      [Console]::Write($picker.SelectedPath)
    }
  } finally {
    $picker.Dispose()
    $owner.Dispose()
  }`;

export async function pickWindowsFolder(signal: AbortSignal): Promise<string | null> {
  const shell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const { stdout } = await run(shell, ["-NoProfile", "-NonInteractive", "-STA", "-EncodedCommand",
    Buffer.from(dialog, "utf16le").toString("base64")], {
    signal, windowsHide: true, timeout: 300_000, encoding: "utf8",
  });
  return stdout || null;
}
