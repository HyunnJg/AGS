export function downloadMarkdown(text: string, title: string, suffix: string) {
  const name = title.replace(/[<>:"/\\|?*\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "_").trim() || "대화";
  const encoder = new TextEncoder();
  const buffer = new Uint8Array(255 - encoder.encode(`AGS-${suffix}.md`).length);
  const { read } = encoder.encodeInto(name, buffer);
  const file = new Blob([text], { type: "text/markdown;charset=utf-8" });
  downloadBlob(file, `AGS-${name.slice(0, read)}${suffix}.md`);
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
