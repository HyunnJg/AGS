import { type ChildProcessByStdio, spawn } from "node:child_process";
import { tmpdir } from "node:os";
import type { Readable, Writable } from "node:stream";
import type { ExtensionStopReason } from "../../../packages/contracts/src/extensions.ts";
import { WorkspaceError } from "./workspace-files.ts";

export class ExtensionProcessError extends WorkspaceError {
  readonly reason: ExtensionStopReason;
  constructor(reason: ExtensionStopReason) {
    super(503, "extension_stopped");
    this.reason = reason;
  }
}

// The host supplies the approved executable and pinned script. Never forward
// native errors, command arguments, or the child's output on failure.
export function runProcess(binary: string, args: string[], payload: string, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    let child: ChildProcessByStdio<Writable, Readable, null>;
    try {
      child = spawn(binary, args, {cwd: tmpdir(), shell: false, windowsHide: true,
        env: process.platform === "win32" ? {SystemRoot: process.env.SystemRoot} : {},
        stdio: ["pipe", "pipe", "ignore"], signal, killSignal: "SIGKILL"});
    } catch {
      reject(new ExtensionProcessError("start_failed"));
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let started = false;
    child.once("spawn", () => { started = true; });
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= 8192) chunks.push(chunk);
      else child.kill("SIGKILL");
    });
    child.stdin.on("error", () => { /* close also reports early exit */ });
    function failure() {
      if (size > 8192) return new ExtensionProcessError("output_limit");
      if (signal.aborted) return new WorkspaceError(503, "extension_stopped");
      return new ExtensionProcessError(started ? "exit_failed" : "start_failed");
    }
    child.on("error", () => reject(failure()));
    child.once("close", code => {
      if (code !== 0 || signal.aborted || size > 8192) reject(failure());
      else resolve(Buffer.concat(chunks).toString("utf8"));
    });
    child.stdin.end(payload);
  });
}
