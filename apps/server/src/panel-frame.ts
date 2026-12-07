import { createHash } from "node:crypto";
import type { ServerResponse } from "node:http";
import { maxPanelText } from "../../../packages/contracts/src/plugin-panel.ts";

// Only this shipped form runs in the frame. The registered JS runs separately in QuickJS.
export function servePanelFrame(res: ServerResponse) {
  const bootstrap = `
    window.addEventListener("message", event => {
      if (window === parent || event.source !== parent || event.origin !== location.origin) return;
      const port = event.ports[0];
      if (!port) return;
      const input = document.querySelector("textarea");
      const button = document.querySelector("button");
      let pending = false;
      function update() { button.disabled = pending || !input.value.trim(); }
      port.onmessage = ({data}) => {
        if (data?.type === "settled") { pending = false; update(); }
      };
      update();
      input.addEventListener("input", update);
      button.addEventListener("click", () => {
        if (!pending && input.value.trim() && input.value.length <= ${maxPanelText}) {
          pending = true;
          update();
          port.postMessage({type:"draft:insert",input:input.value});
        }
      });
      port.postMessage({type:"ready"});
    }, {once:true});
  `;
  const css = "html{color-scheme:light dark;font:14px system-ui}body{margin:0;padding:8px}label,textarea{display:block}textarea{box-sizing:border-box;width:100%;margin:6px 0 10px;resize:none;font:inherit}button{padding:5px 12px;font:inherit}";
  const hash = (value: string) => createHash("sha256").update(value).digest("base64");
  res.writeHead(200, {
    "content-type":"text/html; charset=utf-8", "cache-control":"no-store",
    "referrer-policy":"no-referrer", "x-content-type-options":"nosniff",
    "content-security-policy":`sandbox allow-scripts; default-src 'none'; script-src 'sha256-${hash(bootstrap)}'; style-src 'sha256-${hash(css)}'; connect-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'`,
  }).end(`<!doctype html><html lang="ko"><meta charset="utf-8"><title>플러그인 도구 입력</title><style>${css}</style><label>도구 입력<textarea rows="3" maxlength="${maxPanelText}"></textarea></label><button type="button" disabled>초안 문구 제안</button><script>${bootstrap}</script></html>`);
}
