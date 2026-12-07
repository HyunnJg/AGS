import type { LocalExtension } from "../../../packages/contracts/src/extensions.ts";
import { maxText } from "../../../packages/contracts/src/display.ts";

export async function runUserPlugin(url: string, text: string, args: LocalExtension["values"], signal: AbortSignal, slot: "display" | "panel"): Promise<string> {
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
      worker.postMessage({source,text,args,slot});
    });
  } finally {
    if (onAbort) bounded.removeEventListener("abort",onAbort);
    worker.terminate();
  }
}
