import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { maxReferences } from "../../../packages/contracts/src/workspace.ts";
import type { DeveloperKey } from "../../../packages/contracts/src/developer-api.ts";
import { WorkspaceError } from "./workspace-files.ts";

const digest = (secret: string) => createHash("sha256").update(secret).digest("hex");
const activeReference = "(r.kind <> 'knowledge' OR (SELECT enabled FROM knowledge_setting WHERE id=1)=1)";

export class DeveloperKeys {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) { this.db = db; }

  list(): DeveloperKey[] {
    const keys = this.db.prepare(`SELECT k.id,k.name,k.createdAt,s.title AS sessionTitle
      FROM developer_keys k JOIN sessions s ON s.id=k.session ORDER BY k.rowid DESC`).all() as unknown as Omit<DeveloperKey, "excerpts">[];
    const excerpts = this.db.prepare(`SELECT r.id,p.name AS project,r.path,r.start,r.end,NOT ${activeReference} AS paused
      FROM developer_key_refs g JOIN file_references r ON r.id=g.ref JOIN projects p ON p.id=r.project
      WHERE g.keyId=? ORDER BY g.rowid`);
    return keys.map(key => ({ ...key, excerpts: excerpts.all(key.id).map(row => ({ ...row, paused: Boolean(row.paused) })) as DeveloperKey["excerpts"] }));
  }

  issue(body: unknown) {
    if (!body || typeof body !== "object" || !("approved" in body) || body.approved !== true ||
        !("name" in body) || typeof body.name !== "string" || !body.name.trim() || body.name.length > 80 ||
        /[\p{Cc}\p{Cf}]/u.test(body.name) || !("session" in body) || typeof body.session !== "string" ||
        !("ids" in body) || !Array.isArray(body.ids) || !body.ids.length || body.ids.length > maxReferences ||
        !body.ids.every(id => typeof id === "string") || new Set(body.ids).size !== body.ids.length)
      throw new WorkspaceError(400, "invalid_developer_key");
    const id = randomUUID();
    const secret = `ags_dev_${randomBytes(32).toString("hex")}`;
    this.db.exec("BEGIN");
    try {
      const eligible = this.db.prepare(`SELECT 1 FROM file_references r WHERE session=? AND id=? AND ${activeReference}`);
      for (const ref of body.ids)
        if (!eligible.get(body.session, ref)) throw new WorkspaceError(409, "developer_scope_changed");
      this.db.prepare("INSERT INTO developer_keys(id,digest,name,session,createdAt) VALUES(?,?,?,?,?)")
        .run(id, digest(secret), body.name.trim(), body.session, Date.now());
      const grant = this.db.prepare("INSERT INTO developer_key_refs(keyId,ref) VALUES(?,?)");
      for (const ref of body.ids) grant.run(id, ref);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return { id, secret };
  }

  revoke(id: string) {
    this.db.prepare("DELETE FROM developer_keys WHERE id=?").run(id);
  }

  excerpts(authorization?: string) {
    const match = /^Bearer (ags_dev_[a-f0-9]{64})$/.exec(authorization ?? "");
    const key = match && this.db.prepare("SELECT id FROM developer_keys WHERE digest=?").get(digest(match[1] as string));
    if (!key) throw new WorkspaceError(401, "invalid_developer_key");
    return this.db.prepare(`SELECT r.id,r.text FROM developer_key_refs g JOIN file_references r ON r.id=g.ref
      WHERE g.keyId=? AND ${activeReference} ORDER BY g.rowid`).all(key.id as string);
  }
}
