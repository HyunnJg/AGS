import { useEffect, useState } from "react";
import { maxText } from "../../../packages/contracts/src/display.ts";
import type { LocalExtension } from "../../../packages/contracts/src/extensions.ts";

// Bound the number of simultaneous isolated frames when loading a long conversation.
let queue = Promise.resolve();
async function transformUserPlugin(url: string, text: string, args: LocalExtension["values"], signal: AbortSignal): Promise<string> {
  const bounded = AbortSignal.any([signal,AbortSignal.timeout(5000)]);
  const response = await fetch(url,{signal:bounded,referrerPolicy:"no-referrer",redirect:"error"});
  if (!response.ok) throw new Error();
  const {source} = await response.json();
  bounded.throwIfAborted();
  const worker = new Worker(new URL("./user-plugin.worker.ts",import.meta.url),{type:"module"});
  let onAbort: (() => void) | undefined;
  try {
    return await new Promise<string>((resolve,reject) => {
      const fail = () => reject(new Error());
      onAbort = fail;
      bounded.addEventListener("abort",fail,{once:true});
      worker.onerror = fail;
      worker.onmessage = ({data}) => typeof data === "string" && data.length <= maxText ? resolve(data) : fail();
      worker.postMessage({source,text,args});
    });
  } finally {
    if (onAbort) bounded.removeEventListener("abort",onAbort);
    worker.terminate();
  }
}
function transform(item: LocalExtension, text: string, signal: AbortSignal): Promise<string> {
  if (item.displayScript) return transformUserPlugin(item.displayScript,text,item.values,signal);
  return new Promise((resolve, reject) => {
    if (!item.displayFrame || signal.aborted) return reject(new Error());
    const frame = document.createElement("iframe");
    const channel = new MessageChannel();
    frame.hidden = true;
    frame.title = item.name;
    frame.sandbox.add("allow-scripts");
    frame.referrerPolicy = "no-referrer";
    frame.src = item.displayFrame;
    const timer = setTimeout(fail, 5000);
    function cleanup() {
      clearTimeout(timer);
      signal.removeEventListener("abort", fail);
      frame.remove();
      channel.port1.close();
      channel.port2.close();
    }
    function fail() { cleanup(); reject(new Error()); }
    signal.addEventListener("abort", fail, {once:true});
    let sent = false;
    channel.port1.onmessage = ({data}) => {
      if (!sent && data?.ready === true) {
        sent = true;
        channel.port1.postMessage({text, args:item.values});
      } else if (sent && typeof data === "string" && data.length <= maxText) {
        cleanup(); resolve(data);
      } else fail();
    };
    frame.onload = () => {
      frame.onload = null;
      // A sandboxed frame has an opaque origin. Transfer only the port in this handshake.
      frame.contentWindow?.postMessage(null, "*", [channel.port2]);
    };
    frame.onerror = fail;
    document.body.append(frame);
  });
}

export function useDisplayExtensions(input: string, items: LocalExtension[], enabled: boolean) {
  const [last, setLast] = useState<{input:string; items:LocalExtension[]; text:string; error?:string}>();
  const active = enabled && !!input && items.length > 0;
  useEffect(() => {
    if (!active || input.length > maxText) return;
    const controller = new AbortController();
    queue = queue.then(async () => {
      if (controller.signal.aborted) return;
      let text = input;
      try {
        for (const item of items) text = await transform(item, text, controller.signal);
        if (!controller.signal.aborted) setLast({input,items,text});
      } catch {
        if (!controller.signal.aborted) setLast({input,items,text:input,error:"표시 확장을 실행하지 못했습니다."});
      }
    });
    return () => controller.abort();
  }, [active, input, items]);
  if (active && input.length > maxText) return {text:input,error:"표시 확장의 길이 제한을 넘었습니다."};
  return active && last?.input === input && last.items === items ? last : {text:input,error:undefined};
}
