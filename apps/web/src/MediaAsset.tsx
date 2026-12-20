import { useEffect, useRef, useState } from "react";
import { mediaInputLimit, mediaTypes, type MediaJob, type MediaKind } from "../../../packages/contracts/src/media.ts";
import { api } from "./api.ts";

export interface AssetFingerprint {
  id: string;
  sha256: string;
  size: number;
}
export function MediaAsset({ token, job, kind, thumbnail = false, fingerprint, fullDigest=false }: {
  token: string; job: Pick<MediaJob,"id"|"title">; kind: MediaKind; thumbnail?: boolean;
  fullDigest?: boolean;
  fingerprint?: ((value:AssetFingerprint) => void) | undefined;
}) {
  const { path, label } = mediaTypes[kind];
  const [url, setUrl] = useState("");
  const [failed, setFailed] = useState(false);
  const player = useRef<HTMLVideoElement>(null);
  const imageDigest = useRef<AssetFingerprint | null>(null);
  useEffect(() => {
    const video = player.current;
    if (!video || !url || failed) return;
    // A narrow pane can disappear without unmounting the selected result.
    const observer = new ResizeObserver(() => {
      if (!video.clientWidth || !video.clientHeight) video.pause();
    });
    observer.observe(video);
    return () => { observer.disconnect(); video.pause(); };
  }, [url,failed]);
  useEffect(() => {
    const controller = new AbortController();
    let objectUrl = "";
    api(token, `${path}/${job.id}/result`, "GET", undefined, controller.signal)
      .then(r => r.blob()).then(async blob => {
        if (fingerprint && !controller.signal.aborted) {
          const hash = (fullDigest || blob.size <= mediaInputLimit) && await crypto.subtle.digest("SHA-256",await blob.arrayBuffer());
          const sha256 = hash ? Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,"0")).join("") : "";
          if (!controller.signal.aborted) {
            const digest = {id:job.id,sha256,size:blob.size};
            if (kind === "image") imageDigest.current = digest;
            else fingerprint(digest);
          }
        }
        if (!controller.signal.aborted) {
          objectUrl = URL.createObjectURL(blob);
          setUrl(objectUrl);
        }
      }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [job.id, path, token, kind, fingerprint,fullDigest]);
  if (thumbnail && kind === "image") return failed ? <small>미리보기 없음</small> :
    url ? <img src={url} alt="" onError={() => setFailed(true)} /> : null;
  if (failed) return <p role="alert">{label} 결과를 열지 못했습니다.</p>;
  if (!url) return <output>{label} 결과를 여는 중…</output>;
  if (kind === "video") return <video ref={player} className="generated-image" src={url} aria-label={job.title}
    controls playsInline muted={thumbnail} autoPlay={thumbnail} onError={() => setFailed(true)} />;
  return <img className="generated-image" src={url} alt={job.title} onError={() => setFailed(true)}
    onLoad={()=>{if (imageDigest.current) fingerprint?.(imageDigest.current);}} />;
}

// Only visible rows fetch local images. A video is fetched on explicit preview, one clip at a time.
export function ImageThumbnail({job,token}: {job: MediaJob; token: string}) {
  const target = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    // A scroll or filter change can queue several observations for this one thumbnail.
    const observer = new IntersectionObserver(entries => setVisible(!!entries.at(-1)?.isIntersecting));
    if (target.current) observer.observe(target.current);
    return () => observer.disconnect();
  }, []);
  return <span className="media-thumb" ref={target}>
    {visible && <MediaAsset job={job} token={token} kind="image" thumbnail />}
  </span>;
}
