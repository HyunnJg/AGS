import { useState } from "react";
import { isFileActivityList, type FileActivity } from "../../../packages/contracts/src/workspace.ts";
import { useRetryableRead } from "./useRetryableRead.ts";

export function useFileActivity(token: string, project: string, open = true) {
  const [rows, setRows] = useState<FileActivity[]>();
  const read = useRetryableRead(token, open ? `/api/projects/${project}/activity` : null, data => {
    if (!isFileActivityList(data, project)) throw new Error();
    setRows(data);
  });
  return { ...read, rows };
}
