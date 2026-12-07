import variant from "@jitl/quickjs-singlefile-browser-release-sync";
import { newQuickJSWASMModuleFromVariant } from "quickjs-emscripten-core";
import { maxText } from "../../../packages/contracts/src/display.ts";
import type { ExtensionValues } from "../../../packages/contracts/src/extensions.ts";

// Only the packaged interpreter runs as browser code. The guest has no host functions or module loader.
self.onmessage = async ({data}: MessageEvent<{source:string; text:string; args:ExtensionValues; slot:"panel" | "display"}>) => {
  try {
    const engine = await newQuickJSWASMModuleFromVariant(variant);
    const vm = engine.newContext();
    try {
      vm.runtime.setMemoryLimit(8 * 1024 * 1024);
      vm.runtime.setMaxStackSize(256 * 1024);
      const deadline = performance.now() + 1500;
      vm.runtime.setInterruptHandler(() => performance.now() > deadline);
      const entry = data.slot === "panel" ? "panel" : "display";
      const program = data.source + "\n;" + entry + "(" + JSON.stringify(data.text) + "," + JSON.stringify(data.args) + ")";
      const result = vm.evalCode(program,"plugin.js",{type:"global"});
      if (result.error) { result.error.dispose(); throw new Error(); }
      try {
        if (vm.typeof(result.value) !== "string") throw new Error();
        const text = vm.getString(result.value);
        self.postMessage(text.length <= maxText ? text : null);
      } finally { result.value.dispose(); }
    } finally { vm.dispose(); }
  } catch { self.postMessage(null); }
};
