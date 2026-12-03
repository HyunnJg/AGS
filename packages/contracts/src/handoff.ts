export const handoffKinds = ["결정", "근거", "남은 일"] as const;
export type HandoffKind = (typeof handoffKinds)[number];
export type NoteSource = { type: "reply"; id: string } | { type: "summary"; id: string; scope: string };
export interface HandoffItem {
  id: string;
  kind: HandoffKind;
  text: string;
  source: NoteSource;
}
export interface HandoffNote {
  revision: number;
  items: HandoffItem[];
}
export const maxHandoffItems = 24;
export const maxHandoffText = 8000;
export function handoffText(items: HandoffItem[]) {
  return handoffKinds
    .flatMap((kind) => {
      const group = items.filter((item) => item.kind === kind);
      return group.length ? [kind + "\n" + group.map((item) => "- " + item.text.trim()).join("\n")] : [];
    })
    .join("\n\n");
}
