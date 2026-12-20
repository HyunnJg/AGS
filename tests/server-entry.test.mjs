import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { request } from "node:http";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";

const entry = fileURLToPath(new URL("../dist/apps/server/src/main.js", import.meta.url));

test("선택한 작업실이 실행 전에 사라져도 새 작업실을 만들지 않는다", {timeout:10_000}, async t => {
  const temp = await mkdtemp(join(tmpdir(), "ags-reopen-"));
  t.after(()=>rm(temp, {recursive:true,force:true}));
  for (const directory of [join(temp,"이동한 작업실"),temp]) {
    const child = spawn(process.execPath,[entry],{
      env:{...process.env,AGS_PORT:"0",AGS_STATE_DIR:directory,AGS_LOCAL_TOKEN:randomBytes(32).toString("hex"),
        AGS_DESKTOP_IPC:"1",AGS_DESKTOP_REOPEN:"1"},
      stdio:["ignore","ignore","ignore","ipc"],
    });
    const exited = once(child,"exit");
    try {
      const [reply] = await once(child,"message",{signal:AbortSignal.timeout(4000)});
      assert.deepEqual(reply,{error:"startup"});
    } finally {
      if (child.connected) child.disconnect();
      const [code] = await exited;
      assert.equal(code,1);
    }
    assert.deepEqual(await readdir(temp),[]);
  }
});

async function checkShutdown(t, desktop) {
  const dir = await mkdtemp(join(tmpdir(), "ags-stop-"));
  const token = randomBytes(32).toString("hex");
  const child = spawn(process.execPath, [entry], {
    env: {...process.env, AGS_PORT:"0", AGS_STATE_DIR:dir, AGS_LOCAL_TOKEN:token, AGS_DESKTOP_IPC:desktop ? "1" : ""},
    stdio: desktop ? ["ignore", "ignore", "ignore", "ipc"] : ["ignore", "pipe", "ignore"],
  });
  const exited = once(child, "exit");
  let idle, active;
  t.after(async () => {
    idle?.destroy();
    active?.destroy();
    if (child.exitCode === null) child.kill("SIGKILL");
    await exited;
    await rm(dir, {recursive:true, force:true});
  });
  const startup = {signal:AbortSignal.timeout(4000)};
  const port = desktop
    ? (await once(child, "message", startup))[0].port
    : Number((await once(createInterface({input:child.stdout}), "line", startup))[0].split(":").at(-1));
  const host = "127.0.0.1";
  idle = createConnection({host, port});
  await once(idle, "connect");
  // Wait until the server has accepted the second request's headers before shutdown.
  const body = JSON.stringify({provider:"mock", model:""});
  active = request({host, port, path:"/api/sessions", method:"POST", agent:false, headers:{
    authorization:`Bearer ${token}`, "content-type":"application/json", "content-length":Buffer.byteLength(body),
    expect:"100-continue",
  }});
  const accepted = once(active, "continue");
  active.flushHeaders();
  await accepted;
  const closed = once(idle, "close", {signal:AbortSignal.timeout(3000)});
  if (desktop) child.disconnect();
  else child.kill("SIGTERM");
  const [[res]] = await Promise.all([once(active, "response"), closed.then(() => active.end(body))]);
  res.resume();
  assert.equal(res.statusCode, 201);
  assert.deepEqual(await exited, [0, null]);
}

test("데스크톱 종료 시 미리 연결한 소켓은 닫고 이미 시작한 대화 생성은 마친다",
  {timeout:10_000}, t => checkShutdown(t, true));
// On Windows child.kill() terminates the process without delivering SIGTERM.
if (process.platform !== "win32") {
  test("서버가 SIGTERM을 받아도 미사용 연결만 정리하고 진행 중인 대화 생성을 마친다",
    {timeout:10_000}, t => checkShutdown(t, false));
}

test("빌드한 서버가 loopback에 바인딩하고 비밀값을 출력하지 않는다", { timeout: 10_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), "ags-entry-"));
  const token = randomBytes(32).toString("hex");
  const child = spawn(process.execPath, [entry], {
    env: { ...process.env, AGS_PORT: "0", AGS_STATE_DIR: dir, AGS_LOCAL_TOKEN: token },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const closed = once(child, "close");
  let output = "";
  child.stdout.on("data", data => { output += data; });
  child.stderr.on("data", data => { output += data; });
  t.after(async () => {
    child.kill();
    await closed;
    await rm(dir, { recursive: true, force: true });
    assert.ok(!output.includes(token));
  });
  const lines = createInterface({ input: child.stdout });
  const [line] = await Promise.race([
    once(lines, "line"),
    closed.then(() => { throw new Error("서버가 시작 전에 종료됐습니다."); }),
  ]);
  const base = /^AGS (http:\/\/127\.0\.0\.1:\d+)$/.exec(line)?.[1];
  assert.ok(base);
  const r = await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ message: "빌드 확인" }),
  });
  assert.equal(r.status, 200);
  const wire = await r.text();
  assert.match(wire, /빌드 확인/);
  assert.match(wire, /event: done\ndata: \{"type":"done"\}\n\n$/);
  assert.ok(!wire.includes(token));
});
