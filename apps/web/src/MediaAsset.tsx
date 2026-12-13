import { useEffect, useRef, useState } from "react";
import { mediaTypes, type MediaJob, type MediaKind } from "../../../packages/contracts/src/media.ts";
import { api } from "./api.ts";

export function MediaAsset({ token, job, kind, thumbnail = false }: { token: string; job: MediaJob; kind: MediaKind; thumbnail?: boolean }) {
  const { path, label } = mediaTypes[kind];
  const [url, setUrl] = useState("");
  const [failed, setFailed] = useState(false);
  const player = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = player.current;
    if (!video || !url || failed) return;
    // A narrow pane can disappear without unmounting the selected result.
    const observer = new ResizeObserver(() => {
      if (!video.clientWidth || !video.clientHeight) video.pause();
    });
    observer.observe(video);
    return () => observer.disconnect();
  }, [url,failed]);
  useEffect(() => {
    const controller = new AbortController();
    let objectUrl = "";
    api(token, `${path}/${job.id}/result`, "GET", undefined, controller.signal)
      .then(r => r.blob()).then(blob => {
        if (!controller.signal.aborted) {
          objectUrl = URL.createObjectURL(blob);
          setUrl(objectUrl);
        }
      }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [job.id, path, token]);
  if (thumbnail && kind === "image") return failed ? <small>미리보기 없음</small> :
    url ? <img src={url} alt="" onError={() => setFailed(true)} /> : null;
  if (failed) return <p role="alert">{label} 결과를 열지 못했습니다.</p>;
  if (!url) return <output>{label} 결과를 여는 중…</output>;
  if (kind === "video") return <video ref={player} className="generated-image" src={url} aria-label={job.title}
    controls playsInline muted={thumbnail} autoPlay={thumbnail} onError={() => setFailed(true)} />;
  return <img className="generated-image" src={url} alt={job.title} onError={() => setFailed(true)} />;
}

// Only visible rows fetch local images. A video is fetched on explicit preview, one clip at a time.
export function ImageThumbnail({job,token}: {job: MediaJob; token: string}) {
  const target = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setVisible(!!entry?.isIntersecting));
    if (target.current) observer.observe(target.current);
    return () => observer.disconnect();
  }, []);
  return <span className="media-thumb" ref={target}>
    {visible && <MediaAsset job={job} token={token} kind="image" thumbnail />}
  </span>;
}
