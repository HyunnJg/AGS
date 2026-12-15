export const skillByteLimit = 16 * 1024;
export type SkillDestination = "image" | "video" | "review" | "record";
export type SkillStep = {title:string; input:string; output:string; permission:string; destination?:SkillDestination};
export type SkillSummary = {
  name:string; title:string; description:string; origin:"example" | "local"; digest:string;
};
export type SkillPreview = SkillSummary & {steps:SkillStep[]; resumeStep?:number};
export type InstalledSkill = SkillSummary & {id:string; enabled:boolean; resumeStep?:number};
export type SkillPositionUpdate = {
  session:string; sectionId:string|null; digest:string; previous:number|null; step:number|null;
};

const id=/^[a-f0-9-]{36}$/;
const stepIndex=(value:unknown)=>value===null || (typeof value==="number" && Number.isInteger(value) && value>=0 && value<20);
export function isSkillPositionUpdate(value:unknown):value is SkillPositionUpdate {
  const row=value as Partial<SkillPositionUpdate>|null;
  return !!row && Object.keys(row).length===5 && typeof row.session==="string" && id.test(row.session) &&
    (row.sectionId===null || (typeof row.sectionId==="string" && id.test(row.sectionId))) &&
    typeof row.digest==="string" && /^[a-f0-9]{64}$/.test(row.digest) && stepIndex(row.previous) && stepIndex(row.step);
}
export type SkillSource = {example:true} | {file:"SKILL.md"; source:string};
