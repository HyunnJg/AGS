import childProcess from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { GitHubAccount } from "../../../packages/contracts/src/web-links.ts";
import { WorkspaceError } from "./workspace-files.ts";

// Never resolve gh from a project, accept a command from the caller or export the CLI's token.
const candidates: [string, ...string[]] = process.platform === "win32" ? [
  join(process.env.ProgramFiles || "C:\\Program Files", "GitHub CLI", "gh.exe"),
  join(process.env.LOCALAPPDATA || join(homedir(),"AppData","Local"), "Programs", "GitHub CLI", "gh.exe"),
] : ["/usr/bin/gh","/usr/local/bin/gh","/opt/homebrew/bin/gh","/snap/bin/gh"];
const unavailable = () => new WorkspaceError(503,"github_unavailable");
const signIn = () => new WorkspaceError(403,"github_cli_login");

export function validAccount(value: unknown): value is GitHubAccount {
  return !!value && typeof value === "object" && "id" in value && typeof value.id === "number" &&
    Number.isSafeInteger(value.id) && value.id > 0 && "login" in value && typeof value.login === "string" &&
    /^[a-zA-Z0-9-]{1,39}$/.test(value.login);
}

export function cliRead(endpoint: "user" | `repos/${string}`, signal: AbortSignal): Promise<Response> {
  const binary = candidates.find(path => existsSync(path)) ?? candidates[0];
  const env: NodeJS.ProcessEnv = { GH_PROMPT_DISABLED:"1", GH_NO_UPDATE_NOTIFIER:"1", NO_COLOR:"1" };
  for (const name of ["HOME","USERPROFILE","APPDATA","LOCALAPPDATA","SystemRoot","GH_CONFIG_DIR",
    "XDG_CONFIG_HOME","XDG_RUNTIME_DIR","DBUS_SESSION_BUS_ADDRESS"]) {
    if (process.env[name]) env[name] = process.env[name];
  }
  return new Promise((resolve,reject) => {
    childProcess.execFile(binary,["api","--hostname","github.com","--method","GET","--include",endpoint],
      {env,cwd:homedir(),shell:false,windowsHide:true,encoding:"utf8",signal,maxBuffer:1024*1024+32768},
      (error,stdout) => {
        if (error?.code === "ENOENT") return reject(new WorkspaceError(503,"github_cli_missing"));
        if (error?.code === 4) return reject(signIn());
        if (error?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return reject(new WorkspaceError(422,"github_document_invalid"));
        // gh exits nonzero for HTTP errors. Only preserve the status and rate-limit indicators.
        const header = /^HTTP\/[\d.]+ (\d{3})[^\n]*\n([\s\S]*?)\r?\n\r?\n/i.exec(stdout || "");
        if (!header || signal.aborted) return reject(unavailable());
        const status = Number(header[1]);
        if (status === 401) return reject(signIn());
        if (status >= 400 && status <= 599) {
          const headers = new Headers();
          const fields = header[2] ?? "";
          if (/^x-ratelimit-remaining:\s*0\s*$/im.test(fields)) headers.set("x-ratelimit-remaining","0");
          if (/^retry-after:/im.test(fields)) headers.set("retry-after","1");
          return resolve(new Response(null,{status,headers}));
        }
        if (error || status !== 200) return reject(unavailable());
        resolve(new Response(stdout.slice(header[0].length)));
      });
  });
}

export async function cliAccount(signal: AbortSignal, expected?: GitHubAccount): Promise<GitHubAccount> {
  const response = await cliRead("user",signal);
  if (response.status === 429 || response.headers.has("x-ratelimit-remaining") || response.headers.has("retry-after"))
    throw new WorkspaceError(429,"github_rate_limit");
  if (response.status === 403) throw new WorkspaceError(403,"github_access_denied");
  if (!response.ok) throw unavailable();
  const account: unknown = await response.json().catch(() => null);
  if (!validAccount(account)) throw unavailable();
  if (expected && (account.id !== expected.id || account.login !== expected.login))
    throw new WorkspaceError(409,"github_cli_changed");
  return { id:account.id, login:account.login };
}
