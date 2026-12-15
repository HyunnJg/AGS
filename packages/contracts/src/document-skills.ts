export const skillByteLimit = 16 * 1024;
export type SkillDestination = "image" | "video" | "review" | "record";
export type SkillStep = {title:string; input:string; output:string; permission:string; destination?:SkillDestination};
export type SkillSummary = {
  name:string; title:string; description:string; origin:"example" | "local"; digest:string;
};
export type SkillPreview = SkillSummary & {steps:SkillStep[]};
export type InstalledSkill = SkillSummary & {id:string; enabled:boolean};
export type SkillSource = {example:true} | {file:"SKILL.md"; source:string};
