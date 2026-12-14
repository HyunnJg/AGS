import { randomUUID } from "node:crypto";
import { renameSync, rmSync, writeFileSync } from "node:fs";

export function atomicWrite(path: string, data: string) {
  const temporary = `${path}.${randomUUID()}`;
  try { writeFileSync(temporary, data, {mode: 0o600, flag: "wx"}); renameSync(temporary, path); }
  finally { rmSync(temporary, {force: true}); }
}
