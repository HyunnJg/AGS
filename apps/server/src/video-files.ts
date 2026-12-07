import { closeSync, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, renameSync, rmSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";

export const maxVideoBytes = 64 * 1024 * 1024;
export function videoPath(directory: string, id: string, create = false) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) throw new Error("invalid_video_id");
  const folder = join(directory, "videos");
  if (create) mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (!lstatSync(folder).isDirectory()) throw new Error("invalid_video_folder");
  return join(folder, id + ".mp4");
}

export function discardVideo(directory: string, id: string) {
  try {
    if (!existsSync(join(directory,"videos"))) return;
    const path = videoPath(directory,id);
    rmSync(path + ".part", {force:true});
    rmSync(path, {force:true});
  } catch { console.error("미완료 영상 파일을 정리하지 못했습니다."); }
}

export function openVideo(directory: string, id: string, bytes: number) {
  const path = videoPath(directory, id);
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size !== bytes || bytes < 16 || bytes > maxVideoBytes)
    throw new Error("invalid_video_file");
  const fd = openSync(path, "r");
  try {
    const actual = fstatSync(fd);
    const header = Buffer.alloc(16);
    if (actual.dev !== stat.dev || actual.ino !== stat.ino || actual.nlink !== 1 || actual.size !== bytes ||
        readSync(fd, header, 0, header.length, 0) !== header.length || header.toString("ascii",4,8) !== "ftyp" ||
        header.readUInt32BE(0) < 16 || header.readUInt32BE(0) > bytes) throw new Error("invalid_video_file");
    let offset = header.readUInt32BE(0), media = false, movie = false, boxes = 0;
    while (offset < bytes) {
      if (++boxes > 16_384 || readSync(fd, header, 0, 8, offset) !== 8) throw new Error("invalid_video_box");
      const type = header.toString("ascii", 4, 8);
      let length = header.readUInt32BE(0) || bytes - offset;
      const headerBytes = length === 1 ? 16 : 8;
      if (headerBytes === 16) {
        if (readSync(fd, header, 8, 8, offset + 8) !== 8) throw new Error("invalid_video_box");
        length = Number(header.readBigUInt64BE(8));
      }
      if (length < headerBytes || length > bytes - offset) throw new Error("invalid_video_box");
      if (type === "moov" && length > headerBytes) movie = true;
      if (type === "mdat" && length > headerBytes) media = true;
      offset += length;
    }
    if (!movie || !media) throw new Error("invalid_video_file");
    return fd;
  } catch (err) { closeSync(fd); throw err; }
}

export async function saveVideo(directory: string, id: string, response: Response, signal: AbortSignal) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("empty_video");
  let created: string | undefined;
  try {
    const path = videoPath(directory, id, true);
    const temp = path + ".part";
    const file = await open(temp, "wx", 0o600);
    created = temp;
    let size = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxVideoBytes) throw new Error("video_too_large");
        signal.throwIfAborted();
        await file.writeFile(value);
      }
      await file.sync();
    } finally { await file.close(); }
    signal.throwIfAborted();
    renameSync(temp, path);
    try { closeSync(openVideo(directory, id, size)); }
    catch (err) { rmSync(path, {force:true}); throw err; }
    return size;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
    if (created) rmSync(created, {force:true});
  }
}
