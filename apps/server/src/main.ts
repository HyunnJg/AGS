import { lstatSync, mkdirSync } from "node:fs";
import type { Socket } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pickWindowsFolder } from "./windows-folder.ts";
import { Connections } from "./connections.ts";
import { localPort } from "./port.ts";
import { createChatServer } from "./server.ts";
import { SessionStore } from "./sessions.ts";

function timeoutValue(raw: string | undefined, fallback: number) {
  if (!raw?.trim()) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 2147483647) throw new Error("invalid_timeout");
  return n;
}

try {
  const port = localPort(process.env.AGS_PORT);
  const directory = resolve(process.env.AGS_STATE_DIR || join(homedir(), ".ags", "private"));
  const desktop = process.env.AGS_DESKTOP_IPC === "1" && process.send !== undefined;
  const reopening = desktop && process.env.AGS_DESKTOP_REOPEN === "1";
  const database = join(directory, "sessions.sqlite");
  if (!reopening) mkdirSync(directory, { recursive: true, mode: 0o700 });
  const connections = new Connections(directory, process.env);
  // The folder can disappear between selection and the new desktop process starting.
  if (reopening && !lstatSync(database).isFile()) throw new Error("missing_workspace");
  const store = new SessionStore(database);
  const server = createChatServer(
    process.env.AGS_LOCAL_TOKEN ?? "",
    undefined,
    timeoutValue(process.env.AGS_IDLE_TIMEOUT_MS, 60_000),
    store,
    connections.adapters,
    { totalTimeoutMs: timeoutValue(process.env.AGS_TIMEOUT_MS, 600_000), stateDirectory: directory, connections,
      ...(process.platform === "win32" && process.env.AGS_DESKTOP_PICKER === "1" && { pickFolder: pickWindowsFolder }) },
  );
  server.once("error", (error: NodeJS.ErrnoException) => {
    store.close();
    if (desktop && process.connected) process.send?.({ error: error.code === "EADDRINUSE" ? "port" : "startup" });
    console.error("서버를 열 수 없습니다. 사용 중인 포트를 확인해 주세요.");
    process.exitCode = 1;
  });
  server.on("close", () => store.close());
  // Chromium can open a socket before it sends any HTTP request. Node's idle
  // keep-alive cleanup can miss these sockets when the desktop window closes.
  const desktopSockets = new Set<Socket>();
  if (desktop) server.on("connection", socket => {
    desktopSockets.add(socket);
    socket.once("close", () => desktopSockets.delete(socket));
  });
  const shutdown = () => {
    if (!server.listening) return;
    server.stopStreams();
    server.close();
    for (const socket of desktopSockets) {
      if (socket.bytesRead === 0 && socket.bytesWritten === 0) socket.destroy();
    }
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  // The desktop launcher owns this private IPC channel. A lost parent also releases the database.
  if (desktop) process.once("disconnect", shutdown);
  server.listen(port, "127.0.0.1", () => {
    const address = server.address();
    if (address && typeof address !== "string") {
      if (desktop && !process.connected) return shutdown();
      if (desktop) process.send?.({ port: address.port });
      console.log(`AGS http://127.0.0.1:${address.port}`);
    }
  });
} catch (error) {
  if (process.env.AGS_DESKTOP_IPC === "1" && process.connected) {
    const locked = error instanceof Error && /database is locked/.test(error.message);
    process.send?.({ error: locked ? "locked" : "startup" });
  }
  console.error("공급자 설정, 로컬 인증 토큰, 포트와 데이터 폴더의 사용 가능 여부를 확인해 주세요.");
  process.exitCode = 1;
}
