export const maxPanelText = 2000;

export function isPanelText(value: unknown): value is string {
  return typeof value === "string" && value.length <= maxPanelText && !!value.trim();
}
