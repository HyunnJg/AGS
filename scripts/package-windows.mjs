import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const version = "45.7.0";
const archive = `electron-v${version}-win32-x64.zip`;
const sha256 = "911cf1d9f6f0af55971f53a3e316b5c22706eaba6c54095f976446932c3cfd82";
const cache = join(root, ".workspace", "electron");
const zip = join(cache, archive);
const output = resolve(process.argv[2] || "dist/AGS-Desktop");
const nodeVersion = (await readFile(join(root, ".node-version"), "utf8")).trim();
if (process.platform !== "win32" || process.arch !== "x64" || process.versions.node !== nodeVersion) {
  throw new Error(`Windows x64 Node.js ${nodeVersion}에서 빌드하세요.`);
}

async function verified(file) {
  const hash = createHash("sha256");
  try {
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    return hash.digest("hex") === sha256;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

await mkdir(cache, { recursive: true });
if (!await verified(zip)) {
  const download = `${zip}.${process.pid}`;
  try {
    execFileSync("curl.exe", ["-fSL", "--retry", "2", "-o", download,
      `https://github.com/electron/electron/releases/download/v${version}/${archive}`], { stdio: "inherit" });
    if (!await verified(download)) throw new Error("Electron SHA-256 불일치");
    await rename(download, zip);
  } finally {
    await rm(download, { force: true });
  }
}

await mkdir(dirname(output), { recursive: true });
const stage = await mkdtemp(`${output}.stage-`);
try {
  execFileSync("tar.exe", ["-xf", zip, "-C", stage]);
  await rename(join(stage, "electron.exe"), join(stage, "AGS.exe"));
  await rm(join(stage, "resources/default_app.asar"), { force: true });
  const app = join(stage, "resources/app");
  await mkdir(app, { recursive: true });
  const { sessionSchemaVersion } = await import("../dist/apps/server/src/sessions.js");
  await writeFile(join(app, "package.json"), JSON.stringify({ name: "ags", productName: "AGS", main: "main.cjs", type: "module", sessionSchemaVersion }));
  for (const name of ["main.cjs", "preload.cjs", "resume.cjs", "backup.cjs", "workspaces.cjs"]) {
    await copyFile(join(root, "apps/desktop", name), join(app, name));
  }
  await copyFile(process.execPath, join(app, "node.exe"));
  for (const name of ["dist/apps/server", "dist/packages", "dist/web", "dist/scripts/state-backup.js", "examples/P2-workspace", "examples/extensions",
    "examples/skills/exhibition-promo/SKILL.md"]) {
    await cp(join(root, name), join(app, name), { recursive: true });
  }
  const licenses = join(stage, "licenses");
  await mkdir(licenses);
  await copyFile(join(dirname(process.execPath), "LICENSE"), join(licenses, "node.txt"));
  const web = createRequire(join(root, "apps/web/package.json"));
  const scheduler = createRequire(web.resolve("react-dom"));
  await copyFile(join(dirname(scheduler.resolve("scheduler")), "LICENSE"), join(licenses, "scheduler.txt"));
  for (const name of ["react", "react-dom", "marked", "@jitl/quickjs-singlefile-browser-release-sync"]) {
    await copyFile(join(root, "apps/web/node_modules", name, "LICENSE"),
      join(licenses, name.startsWith("@") ? "quickjs.txt" : `${name}.txt`));
  }
  await rename(stage, output);
  console.log(join(output, "AGS.exe"));
} finally {
  await rm(stage, { recursive: true, force: true });
}
