// Preloaded only in the browser test's server process. All provider traffic stays on its fixture port.
const send = globalThis.fetch;
const port = process.env.AGS_TEST_PROVIDER_PORT;
const NativeSocket = globalThis.WebSocket;
globalThis.WebSocket = class extends NativeSocket {
  constructor(input, options) {
    const url = new URL(input);
    if (!port || url.origin !== "wss://api.openai.com" || url.pathname !== "/v1/realtime") throw new Error("Unexpected speech provider");
    super(`ws://127.0.0.1:${port}${url.pathname}${url.search}`, options);
  }
};
const fixture = port ? new URL(`http://127.0.0.1:${port}`) : undefined;
globalThis.fetch = (input, init) => {
  if (!fixture) throw new Error("Unexpected provider request in mock-only browser test");
  const url = new URL(input);
  if (url.origin === "https://api.github.com") return send(new URL(`/github${url.pathname}${url.search}`, fixture), init);
  if (url.origin === "https://api.voyageai.com") return send(new URL(`/voyage${url.pathname}`, fixture), init);
  if (url.origin === "https://api.openai.com") return send(new URL(`/openai${url.pathname}`, fixture), init);
  if (url.href === "https://storage.googleapis.com/ags-fixture/clip.mp4") return send(new URL("/fixture-media/clip.mp4",fixture), init);
  if (url.origin === "https://generativelanguage.googleapis.com")
    return send(new URL(`/gemini${url.pathname}${url.search}`, fixture), init);
  if (url.origin === "https://api.anthropic.com")
    return send(new URL(`/anthropic${url.pathname}${url.search}`, fixture), init);
  if (url.origin === fixture.origin) return send(url, init);
  throw new Error("Unexpected provider in browser test");
};
