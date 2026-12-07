export const speechModels = ["gpt-realtime-2.1-mini", "gpt-realtime-2.1"] as const;
export const speechVoices = ["marin", "cedar", "alloy", "coral", "sage"] as const;
export const maxSpeechText = 2000;

export interface SpeechSelection {
  model: typeof speechModels[number];
  voice: typeof speechVoices[number];
}
export interface SpeechSettings extends SpeechSelection {
  hasKey: boolean;
  revision: number;
}
export function isSpeechSelection(value: unknown): value is SpeechSelection {
  return !!value && typeof value === "object" && "model" in value && "voice" in value &&
    speechModels.some(model => model === value.model) && speechVoices.some(voice => voice === value.voice);
}
