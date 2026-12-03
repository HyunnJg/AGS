import type { WorkspaceRead } from "../../contracts/src/workspace.ts";

export const hidden = "[가림]";

export class CallLogRedactor {
  private readonly secrets = new Set<string>();

  protect(...values: (string | undefined)[]) {
    for (const value of values) if (value) this.secrets.add(value);
  }

  containsSecret(text: string) {
    return /ags_dev_[a-f0-9]{64}/.test(text) || [...this.secrets].some(secret => text.includes(secret));
  }

  clean(source: string, limited = false) {
    let text = source;
    for (const secret of this.secrets) {
      if (limited) {
        // A retained prefix may end inside a credential.
        for (let n = Math.min(secret.length - 1, text.length); n > 0; n--)
          if (text.endsWith(secret.slice(0, n))) {
            text = text.slice(0, -n) + hidden;
            break;
          }
      }
      text = text.replaceAll(secret, hidden);
    }
    if (limited) text = text.replace(/ags_dev_[a-f0-9]{1,63}$/, hidden);
    return text.replace(/ags_dev_[a-f0-9]{64}/g, hidden)
      .replace(/(Bearer\s+)[^\s"',}]+/gi, `$1${hidden}`)
      .replace(
        /("(?:x-api-key|x-goog-api-key|api[_-]?key|token|access[_-]?token|refresh[_-]?token|authorization|proxy-authorization|password|secret|set-cookie|cookie)"\s*:\s*")(?:\\.|[^"\\\r\n])*/gi,
        `$1${hidden}`,
      );
  }

  workspaceRead(read: WorkspaceRead): WorkspaceRead {
    if (read.tool !== "search_workspace") return { ...read, path: this.clean(read.path) };
    return {
      ...read, query: this.clean(read.query),
      ...(read.hit && { hit: { ...read.hit, path: this.clean(read.hit.path) } }),
      ...(read.hits && { hits: read.hits.map(hit => ({ ...hit, path: this.clean(hit.path) })) }),
    };
  }
}
