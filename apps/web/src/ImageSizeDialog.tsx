import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { checkImageSize, imageLimits, nearestImageSize, type ImageAspect, type ImageSize } from "../../../packages/contracts/src/image-size.ts";
import { ChatDialog } from "./ChatDialog.tsx";

export function ImageSizeButton({model,initial,apply,repair=false}:{
  model:string; initial:string; apply:(size:ImageSize,aspectRatio:ImageAspect)=>void; repair?:boolean;
}) {
  const [open,setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  function close() {
    setOpen(false);
    requestAnimationFrame(()=>trigger.current?.focus({preventScroll:true}));
  }
  return <>
    <button type="button" ref={trigger} aria-haspopup="dialog" onClick={()=>setOpen(true)}>
      {repair ? "크기 다시 선택" : "직접 입력"}
    </button>
    {open && createPortal(<ImageSizeDialog model={model} initial={initial} close={close}
      apply={(size,ratio)=>{apply(size,ratio); close();}}/>,document.body)}
  </>;
}

function ImageSizeDialog({model,initial,apply,close}:{
  model:string; initial:string; apply:(size:ImageSize,aspectRatio:ImageAspect)=>void; close:()=>void;
}) {
  const [width,setWidth] = useState(initial.split("x")[0] ?? "");
  const [height,setHeight] = useState(initial.split("x")[1] ?? "");
  const first = useRef<HTMLInputElement>(null);
  useEffect(()=>{first.current?.select();},[]);
  const result = checkImageSize(model,`${width}x${height}`);
  const limits = imageLimits(model);
  const suggest = "error" in result && /^\d{1,7}$/.test(width) && /^\d{1,7}$/.test(height);
  const closest = suggest && nearestImageSize(model,Number(width),Number(height));
  const sameRatio = suggest && nearestImageSize(model,Number(width),Number(height),true);
  function suggestion(size:ImageSize | undefined | false,label:string) {
    if (!size) return null;
    const next = checkImageSize(model,size);
    if ("error" in next) return null;
    return <button type="button" onClick={()=>{
      setWidth(String(next.width)); setHeight(String(next.height));
    }}>{label} · {next.width} × {next.height} ({next.aspectRatio})</button>;
  }
  return <ChatDialog title="이미지 해상도 직접 입력" heading="이미지 해상도" close={close} className="image-size-dialog">
    <div className="size-body">
      <small>{model}</small>
      <div className="size-inputs">
        <label>가로 (px)<input ref={first} inputMode="numeric" value={width}
          onChange={e=>setWidth(e.target.value)} aria-describedby="image-size-status"/></label>
        <button type="button" title="가로·세로 바꾸기" aria-label="가로·세로 바꾸기"
          onClick={()=>{setWidth(height);setHeight(width);}}>⇄</button>
        <label>세로 (px)<input inputMode="numeric" value={height}
          onChange={e=>setHeight(e.target.value)} aria-describedby="image-size-status"/></label>
      </div>
      <div className="size-status" id="image-size-status" aria-live="polite">
        {"error" in result ? <>
          <p>{result.error}</p>
          {suggestion(closest,"가까운 크기")}
          {sameRatio!==closest && suggestion(sameRatio,"비율 유지")}
        </> : <div className="size-preview">
          <span aria-hidden="true" style={{aspectRatio:width+" / "+height,
            ...(Number(width)>Number(height) ? {width:"3rem"} : {height:"3rem"})}}/>
          <div><strong>{width} × {height} px</strong>
            <p>{result.label} {result.aspectRatio} · {result.pixels.toLocaleString("ko-KR")}픽셀</p></div>
        </div>}
      </div>
      {limits && <small>가로·세로는 {limits.step}의 배수로 최대 {limits.maxEdge}px까지, 비율은 1:{limits.maxRatio}부터 {limits.maxRatio}:1까지 가능합니다.
        {" "}총 {limits.minPixels.toLocaleString("ko-KR")}~{limits.maxPixels.toLocaleString("ko-KR")}픽셀</small>}
      <button type="button" className="primary" disabled={"error" in result}
        onClick={()=>{if (!("error" in result)) apply(result.size,result.aspectRatio);}}>크기 적용</button>
    </div>
  </ChatDialog>;
}
