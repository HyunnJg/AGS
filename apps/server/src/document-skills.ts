import { createHash, randomUUID } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { skillByteLimit, type SkillPreview, type InstalledSkill, type SkillPositionUpdate } from "../../../packages/contracts/src/document-skills.ts";
import type { Session } from "../../../packages/contracts/src/sessions.ts";
import { atomicWrite } from "./private-settings.ts";
import { WorkspaceError } from "./workspace-files.ts";

const example = new URL("examples/skills/exhibition-promo/SKILL.md",
  new URL(import.meta.url.endsWith(".ts") ? "../../../" : "../../../../", import.meta.url));
const maxSkills = 32;
const invalid = () => new WorkspaceError(400,"skill_format");
const changed = () => new WorkspaceError(409,"skill_changed");
const unavailable = () => new WorkspaceError(503,"skill_storage");
const maxSettingsBytes=2_000_000;
type Saved = {
  id:string; enabled:boolean; origin:SkillPreview["origin"]; source:string; digest:string;
  positions?:Record<string,number>;
};
const scope=(chat:Session)=>chat.sectionId ? "section:"+chat.sectionId : "session:"+chat.id;
function position(row:Saved,chat?:Session) {
  const step=chat && row.positions?.[scope(chat)];
  return step===undefined ? {} : {resumeStep:step};
}

// A deliberately narrow text format. No YAML tags, templates, Markdown rendering or resource resolution.
function inspect(source:unknown, origin:Saved["origin"]):SkillPreview {
  if (typeof source !== "string" || !source.isWellFormed() || Buffer.byteLength(source)>skillByteLimit) throw invalid();
  const text=source.replace(/^\uFEFF/,"").replace(/\r\n/g,"\n");
  if (/[\p{Cc}\p{Cf}]/u.test(text.replaceAll("\n",""))) throw invalid();
  const lines = text.trimEnd().split("\n");
  if (lines[0]!=="---" || lines[3]!=="---") throw invalid();
  const header = lines.slice(1,3);
  const name = header.find(line=>line.startsWith("name: "))?.slice(6).trim();
  const description = header.find(line=>line.startsWith("description: "))?.slice(13).trim();
  if (!name || name.length>64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) ||
      !description || description.length>1024 || /^[!*&|>{}#[\]@%`"']/.test(description)) throw invalid();
  const content = lines.slice(4).filter(line=>line.trim());
  let index = 0;
  function field(prefix:string,limit:number) {
    const line=content[index++];
    const value=line?.startsWith(prefix) && line.slice(prefix.length).trim();
    if (!value || value.length>limit) throw invalid();
    return value;
  }
  const title=field("# ",100);
  const steps:SkillPreview["steps"]=[];
  while (index<content.length) {
    if (steps.length>=20) throw invalid();
    const step={title:field("## ",100),input:field("- **입력** ",400),
      output:field("- **결과** ",400),permission:field("- **권한** ",240)};
    if (content[index]?.startsWith("- **화면** ")) {
      const destination=field("- **화면** ",6);
      if (destination!=="image" && destination!=="video" && destination!=="review" && destination!=="record") throw invalid();
      steps.push({...step,destination});
    } else steps.push(step);
  }
  if (!steps.length || new Set(steps.map(step=>step.title.normalize("NFC"))).size!==steps.length) throw invalid();
  return {name,title,description,origin,digest:createHash("sha256").update(source).digest("hex"),steps};
}

function document(body:unknown,install:boolean) {
  if (!body || typeof body!=="object") throw invalid();
  const supplied="example" in body && body.example===true;
  const count=(supplied ? 1 : 2)+(install ? 2 : 0);
  if (Object.keys(body).length!==count) throw invalid();
  let source:string;
  if (supplied) {
    try {
      const stat=lstatSync(example);
      if (!stat.isFile() || stat.size>skillByteLimit) throw unavailable();
      source=readFileSync(example,"utf8");
    } catch { throw unavailable(); }
  } else {
    if (!("file" in body) || body.file!=="SKILL.md" || !("source" in body) || typeof body.source!=="string") throw invalid();
    source=body.source;
  }
  const view=inspect(source,supplied ? "example" : "local");
  if (install) {
    if (!("reviewed" in body) || body.reviewed!==true || !("digest" in body)) throw invalid();
    if (body.digest!==view.digest) throw changed();
  }
  return {source,view};
}

function summary(row:Saved,chat?:Session):InstalledSkill {
  const {name,title,description,digest,origin,steps}=inspect(row.source,row.origin);
  if (digest!==row.digest) throw unavailable();
  if (row.positions!==undefined && (!row.enabled || !row.positions || typeof row.positions!=="object" ||
      Array.isArray(row.positions) || Object.entries(row.positions).some(([key,index])=>
        !/^(section|session):[a-f0-9-]{36}$/.test(key) || !Number.isInteger(index) || index<0 || index>=steps.length))) throw unavailable();
  return {name,title,description,digest,origin,id:row.id,enabled:row.enabled,...position(row,chat)};
}

export class DocumentSkills {
  private readonly file:string;
  constructor(directory:string) {
    this.file=directory ? join(directory,"document-skills.json") : "";
  }
  private read():Saved[] {
    if (!this.file) throw unavailable();
    try {
      const stat=lstatSync(this.file,{throwIfNoEntry:false});
      if (!stat) return [];
      if (!stat.isFile() || stat.size>maxSettingsBytes) throw unavailable();
      const data=JSON.parse(readFileSync(this.file,"utf8"));
      if (data.version!==1 || !Array.isArray(data.items) || data.items.length>maxSkills) throw unavailable();
      const ids=new Set<string>(), names=new Set<string>();
      for (const item of data.items) {
        if (typeof item.id!=="string" || !/^[a-f0-9-]{36}$/.test(item.id) || typeof item.enabled!=="boolean" ||
            (item.origin!=="local" && item.origin!=="example")) throw unavailable();
        const {name}=summary(item);
        if (ids.has(item.id) || names.has(name)) throw unavailable();
        ids.add(item.id);
        names.add(name);
      }
      return data.items;
    } catch { throw unavailable(); }
  }
  private save(items:Saved[]) {
    const data=JSON.stringify({version:1,items});
    if (Buffer.byteLength(data)>maxSettingsBytes) throw unavailable();
    try { atomicWrite(this.file,data); }
    catch { throw unavailable(); }
    return items.map(row=>summary(row));
  }
  list(enabledOnly:boolean,chat?:Session) {
    return this.read().filter(item=>!enabledOnly || item.enabled).map(item=>summary(item,chat));
  }
  preview(body:unknown) { return document(body,false).view; }
  install(body:unknown) {
    const {source,view}=document(body,true);
    const items=this.read();
    if (items.some(item=>summary(item).name===view.name)) throw new WorkspaceError(409,"skill_duplicate");
    if (items.length>=maxSkills) throw new WorkspaceError(409,"skill_limit");
    return this.save([...items,{source,origin:view.origin,digest:view.digest,id:randomUUID(),enabled:false}]);
  }
  open(id:string,chat?:Session) {
    const row=this.read().find(item=>item.id===id && item.enabled);
    if (!row) throw changed();
    return {...inspect(row.source,row.origin),...position(row,chat)};
  }
  savePosition(id:string,chat:Session,body:SkillPositionUpdate) {
    const items=this.read();
    const row=items.find(item=>item.id===id && item.enabled);
    if (!row || row.digest!==body.digest) throw changed();
    const key=scope(chat);
    if (body.sectionId!==(chat.sectionId ?? null) || (row.positions?.[key] ?? null)!==body.previous)
      throw new WorkspaceError(409,"skill_position_changed");
    if (body.step!==null && body.step>=inspect(row.source,row.origin).steps.length)
      throw new WorkspaceError(400,"invalid_skill_position");
    row.positions ??= {};
    if (body.step===null) delete row.positions[key];
    else row.positions[key]=body.step;
    if (!Object.keys(row.positions).length) delete row.positions;
    this.save(items);
    return position(row,chat);
  }
  update(id:string,remove:boolean,body:unknown) {
    const items=this.read();
    const row=items.find(item=>item.id===id);
    if (!row) throw changed();
    if (!body || typeof body!=="object" || Object.keys(body).length!==1) throw invalid();
    if (remove) {
      if (!("confirmed" in body) || body.confirmed!==true) throw invalid();
      return this.save(items.filter(item=>item!==row));
    }
    if (!("enabled" in body) || typeof body.enabled!=="boolean") throw invalid();
    // A previous search result must stay invalid even after re-enabling the same document.
    row.id=randomUUID();
    delete row.positions;
    row.enabled=body.enabled;
    return this.save(items);
  }
}
