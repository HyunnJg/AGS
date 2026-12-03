import { createHash } from "node:crypto";
import type { ServerResponse } from "node:http";
import { maxText } from "../../../packages/contracts/src/display.ts";

// The frame only starts the preverified worker. Its port accepts a single display request.
// Encoding the source keeps arbitrary script text out of the HTML parser.
export function serveDisplayFrame(res: ServerResponse, source: string) {
  const encoded = Buffer.from(source).toString("base64");
  const bootstrap = `
    window.addEventListener("message", event => {
      if (parent === window || event.source !== parent || event.origin !== location.origin) return;
      const port = event.ports[0];
      if (!port) return;
      const bytes = Uint8Array.from(atob("${encoded}"), char => char.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], {type:"text/javascript"}));
      const worker = new Worker(url);
      function finish(value) {
        clearTimeout(timer);
        worker.terminate();
        URL.revokeObjectURL(url);
        port.postMessage(value);
        port.close();
      }
      const timer = setTimeout(() => finish(null), 2000);
      worker.onerror = () => finish(null);
      worker.onmessage = ({data}) => finish(typeof data === "string" && data.length <= ${maxText} ? data : null);
      port.onmessage = ({data}) => {
        port.onmessage = null;
        if (typeof data?.text !== "string" || data.text.length > ${maxText}) return finish(null);
        worker.postMessage({text:data.text, args:data.args});
      };
      port.postMessage({ready:true});
    }, {once:true});
  `;
  const hash = createHash("sha256").update(bootstrap).digest("base64");
  res.writeHead(200, {
    "content-type":"text/html; charset=utf-8", "cache-control":"no-store",
    "referrer-policy":"no-referrer", "x-content-type-options":"nosniff",
    "content-security-policy":`sandbox allow-scripts; default-src 'none'; script-src 'sha256-${hash}'; worker-src blob:; connect-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'`,
  }).end(`<!doctype html><meta charset="utf-8"><script>${bootstrap}</script>`);
}
