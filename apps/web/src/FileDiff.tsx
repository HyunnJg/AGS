import { useMemo } from "react";
import type { WritePreview } from "../../../packages/contracts/src/workspace.ts";
import { lineDiff } from "./line-diff.ts";

function lines(label: string, first: number, start: number, end: number) {
  if (start === end) return "";
  return `${label} ${first + start}${end > start + 1 ? `–${first + end - 1}` : ""}줄`;
}

export function FileDiff({ preview, before = "원본", after = "수정안" }: {
  preview: Pick<WritePreview, "first" | "removed" | "added"> & { action?: WritePreview["action"] };
  before?: string; after?: string;
}) {
  const { first, removed, added } = preview;
  const { changes, grouped } = useMemo(() => lineDiff(removed, added), [removed, added]);
  const minus = grouped ? "" : "− ";
  const plus = grouped ? "" : "+ ";
  return (
    <div className="file-diff">
      {preview.action === "create" && <small>새 파일</small>}
      {grouped && <p>변경이 많아 이 범위의 {before}과 {after}을 한 구간으로 표시합니다.</p>}
      {changes.map(({ oldStart, oldEnd, newStart, newEnd }, index) => {
        const gap = index ? oldStart - (changes[index - 1]?.oldEnd ?? 0) : 0;
        const label = [lines(before, first, oldStart, oldEnd), lines(after, first, newStart, newEnd)]
          .filter(Boolean)
          .join(" · ");
        return (
          <div key={`${oldStart}-${newStart}`}>
            {gap > 0 && <small className="diff-gap">중간 {gap}줄 동일</small>}
            <section aria-label={label}>
              <strong>{label}</strong>
              {oldEnd > oldStart && (
                <pre className="removed" data-side="before" data-line={first + oldStart} data-prefix={minus.length}>
                  {removed
                    .slice(oldStart, oldEnd)
                    .map(line => minus + line)
                    .join("\n")}
                </pre>
              )}
              {newEnd > newStart && (
                <pre className="added" data-side="after" data-line={first + newStart} data-prefix={plus.length}>
                  {added
                    .slice(newStart, newEnd)
                    .map(line => plus + line)
                    .join("\n")}
                </pre>
              )}
            </section>
          </div>
        );
      })}
    </div>
  );
}
