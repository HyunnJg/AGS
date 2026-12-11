import type { DatabaseSync } from "node:sqlite";
import type { GitHubAccessState, GitHubAccount, WebLink } from "../../../packages/contracts/src/web-links.ts";
import { protectKey, unprotectKey } from "./connections.ts";
import { WorkspaceError } from "./workspace-files.ts";

const windows = process.platform === "win32";
const disconnected = () => new WorkspaceError(409, "github_disconnected");
export const changedLink = () => new WorkspaceError(409, "web_link_changed");
export function validGitHubKey(key: unknown): key is string {
  return typeof key === "string" && /^github_pat_[a-zA-Z0-9_]{16,500}$/.test(key);
}

export class GitHubAccess {
  private db: DatabaseSync;
  private keys = new Map<string,string>();

  constructor(db: DatabaseSync) { this.db = db; }
  clear() { this.keys.clear(); }
  forget(id: string) { this.keys.delete(id); }
  status(id: string, rejected: boolean, persisted: boolean): GitHubAccessState {
    if (rejected) return "rejected";
    if (windows && persisted) return "connected";
    return this.keys.has(id) ? "temporary" : "disconnected";
  }

  async credential(link: WebLink) {
    if (!link.github) return;
    if (link.github === "cli") {
      if (!link.githubAccount) throw disconnected();
      return link.githubAccount;
    }
    if (link.github === "rejected") throw new WorkspaceError(403,"github_auth_invalid");
    if (link.github === "disconnected") throw disconnected();
    const cached = this.keys.get(link.id);
    if (cached) return cached;
    const encrypted = this.db.prepare("SELECT encrypted FROM github_link_access WHERE link=?").get(link.id)?.encrypted;
    if (!windows || typeof encrypted !== "string" || !/^[A-Za-z0-9+/]+=*$/.test(encrypted)) throw disconnected();
    const key = await unprotectKey(encrypted).catch(() => { throw new WorkspaceError(409,"github_unlock_failed"); });
    if (!validGitHubKey(key)) throw new WorkspaceError(409,"github_unlock_failed");
    return key;
  }

  // The link revision is also the credential revision. No stale request can replace a newer key.
  async save(section: string, link: WebLink, credential?: string | GitHubAccount, rejected = false) {
    const key = typeof credential === "string" ? credential : undefined;
    const encrypted = windows && key ? await protectKey(key) : null;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const updated = this.db.prepare("UPDATE section_web_links SET revision=revision+1 WHERE id=? AND section=? AND revision=?")
        .run(link.id,section,link.revision);
      if (!updated.changes) throw changedLink();
      this.db.prepare("INSERT OR REPLACE INTO github_link_access(link,encrypted,rejected) VALUES(?,?,?)")
        .run(link.id,encrypted,Number(rejected));
      // REPLACE cascades deletion of any previous CLI grant before recording a new one.
      if (typeof credential === "object")
        this.db.prepare("INSERT INTO github_cli_accounts(link,account,login) VALUES(?,?,?)")
          .run(link.id,credential.id,credential.login);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    if (key) this.keys.set(link.id,key);
    else this.forget(link.id);
  }
}
