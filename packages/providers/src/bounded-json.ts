export async function boundedJson(response: Response, limit: number) {
  return JSON.parse(await boundedText(response,limit));
}

export async function boundedText(response: Response, limit: number) {
  if (!response.body) throw new Error("invalid_provider_response");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) throw new Error("invalid_provider_response");
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString("utf8");
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
