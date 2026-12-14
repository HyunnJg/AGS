import { useState } from "react";
import { imageQualities, imageRatios, imageSizes, isRetiredMediaModel, mediaOutput, mediaOutputs, mediaTypes, qualityNames, resolutionNames, videoDurations, videoResolutions,
  type ImageQuality, type MediaKind, type MediaModel, type MediaOptions, type VideoOptions } from "../../../packages/contracts/src/media.ts";
import type { MediaDraft } from "./media-draft.ts";
import { ImageSizeButton } from "./ImageSizeDialog.tsx";

export function MediaControls({kind, draft, options, edit}:{
  kind:MediaKind; draft:MediaDraft; options:MediaOptions; edit:(patch:Partial<MediaDraft>)=>void;
}) {
  const {model} = draft;
  const {label,models} = mediaTypes[kind];
  const retired = isRetiredMediaModel(kind,model);
  const ratios = kind==="image" ? imageRatios(model) : mediaOutputs.video;
  const sizes = kind==="image" ? imageSizes(model,draft.aspectRatio) : [];
  const [resetQuality,setResetQuality] = useState(false);
  const [modelError,setModelError] = useState("");
  function changeModel(next:MediaModel) {
    const reset = "quality" in options && !imageQualities(next).includes(options.quality);
    const patch = reset ? {model:next,options:{...options,quality:"auto" as const}} : {model:next};
    if (!mediaOutput(kind,{...draft,...patch})) {
      setModelError(`${next}에서 이 크기를 사용할 수 없습니다. 크기를 바꾼 뒤 모델을 다시 선택하세요.`);
      return;
    }
    setModelError("");
    setResetQuality(reset);
    edit(patch);
  }
  function changeRatio(aspectRatio:NonNullable<MediaDraft["aspectRatio"]>) {
    setModelError("");
    if ("quality" in options && options.size) {
      const size = imageSizes(model,aspectRatio)[sizes[1]===options.size ? 1 : 0];
      if (size) edit({aspectRatio,options:{...options,size}});
    } else edit({aspectRatio});
  }
  return <>
    <div className="studio-options">
      <label className="studio-model">{label} 모델<select aria-label={`${label} 모델`} value={model} onChange={e=>changeModel(e.target.value as MediaModel)}>
        {retired && <option value={model} disabled>{model} · 지원 종료</option>}
        {models.map(m=><option key={m}>{m}</option>)}</select></label>
      {"quality" in options && !retired && <label>이미지 품질<select aria-label="이미지 품질" value={options.quality}
        onChange={e=>{
          setResetQuality(false);
          edit({options:{...options,quality:e.target.value as ImageQuality}});
        }}>
        {imageQualities(model).map(q=><option key={q} value={q}>{qualityNames[q]}</option>)}
      </select></label>}
    </div>
    {retired && <p role="alert">이 모델의 지원이 종료됐습니다. 문구를 유지한 채 새 모델을 선택하세요.</p>}
    {modelError && <p role="alert">{modelError}</p>}
    {resetQuality && "quality" in options && options.quality === "auto" &&
      <output><small>이 모델은 이전 품질을 지원하지 않아 품질을 자동으로 변경했습니다. 생성 전에 확인하세요.</small></output>}
    <fieldset>
      <legend>{label} 비율</legend>
      <div className="studio-ratios">
        {ratios.map(option=>
          <label key={option.aspectRatio} data-ratio={option.aspectRatio}>
            <input type="radio" name="media-ratio" value={option.aspectRatio}
              aria-label={`${option.label} ${option.aspectRatio}`}
              checked={(draft.aspectRatio ?? ratios[0].aspectRatio) === option.aspectRatio}
              onChange={()=>changeRatio(option.aspectRatio)} />
            {option.label} <span>{option.aspectRatio}</span>
          </label>)}
      </div>
      {retired && <small>{draft.format}</small>}
    </fieldset>
    {"quality" in options && !retired && <div className="image-size-choice">
      <div className="studio-meter">
        <label htmlFor="image-size">이미지 해상도</label>
        <ImageSizeButton model={model} initial={options.size ?? sizes[0] ?? ""}
          apply={(size,aspectRatio)=>{setModelError("");edit({aspectRatio,options:{...options,size}});}}/>
      </div>
      {!sizes.length && options.size
        ? <output id="image-size">{draft.aspectRatio} · {options.size.replace("x"," × ")} px</output>
        : <select id="image-size" value={options.size ?? sizes[0]}
        onChange={e=>{
          const size = sizes[e.target.selectedIndex];
          if (size) {setModelError("");edit({options:{...options,size}});}
        }}>
        {sizes.map((size,i)=><option key={size} value={size}>
          {i===0 ? "기본 (추천)" : "크게"} · {size.replace("x"," × ")} px
        </option>)}
        {options.size && !sizes.includes(options.size) &&
          <option value={options.size}>직접 · {draft.aspectRatio} · {options.size.replace("x"," × ")} px</option>}
      </select>}
    </div>}
    {"resolution" in options && <div className="studio-options">
      <label>영상 길이<select aria-label="영상 길이" value={options.durationSeconds}
        onChange={e=>edit({options:{...options,durationSeconds:Number(e.target.value)}})}>
        {videoDurations.map(n=><option key={n} value={n}>{n}초</option>)}
      </select></label>
      <label className="studio-resolution">영상 해상도<select aria-label="영상 해상도" value={options.resolution}
        onChange={e=>edit({options:{...options,resolution:e.target.value as VideoOptions["resolution"]}})}>
        {videoResolutions.map(r=><option key={r} value={r}>{resolutionNames[r]}</option>)}
      </select></label>
    </div>}
  </>;
}
