export type ImageSize = `${number}x${number}`;
export type ImageAspect = `${number}:${number}`;

const gptImageLimits = {step:16,maxEdge:3840,maxRatio:3,minPixels:655360,maxPixels:8294400};
const gptImage2Limits = {...gptImageLimits,experimentalAbove:2560*1440};

export function imageLimits(model:string): (typeof gptImageLimits & {experimentalAbove?:number}) | undefined {
  switch (model) {
    case "gpt-image-2.6-flare": return gptImageLimits;
    case "gpt-image-2": return gptImage2Limits;
    default: return undefined;
  }
}

function divisor(a:number,b:number):number {
  return b===0 ? a : divisor(b,a%b);
}

export function checkImageSize(model:string, size:unknown) {
  const limits = imageLimits(model);
  if (!limits) return {error:"이 모델은 해상도 직접 입력을 지원하지 않습니다."};
  if (typeof size!=="string" || !/^[1-9]\d{0,6}x[1-9]\d{0,6}$/.test(size))
    return {error:"가로와 세로에 양의 정수를 입력하세요."};
  const [w,h] = size.split("x");
  const width = Number(w), height = Number(h);
  const {step,maxEdge,maxRatio,minPixels,maxPixels} = limits;
  const pixels = width*height;
  if (Math.max(width,height)>maxEdge) return {error:`한 변은 ${maxEdge}px 이하여야 합니다.`};
  if (width%step || height%step) return {error:`가로와 세로 모두 ${step}의 배수여야 합니다.`};
  if (Math.max(width,height)>maxRatio*Math.min(width,height))
    return {error:`비율은 1:${maxRatio}부터 ${maxRatio}:1까지 가능합니다.`};
  if (pixels<minPixels || pixels>maxPixels)
    return {error:`총 픽셀 수는 ${minPixels.toLocaleString("ko-KR")}~${maxPixels.toLocaleString("ko-KR")}이어야 합니다.`};
  const gcd = divisor(width,height);
  const aspectRatio:ImageAspect = `${width/gcd}:${height/gcd}`;
  const experimental = limits.experimentalAbove!==undefined && pixels>limits.experimentalAbove;
  return {size:size as ImageSize,aspectRatio,width,height,pixels,experimental,label:width===height ? "정사각" : width>height ? "가로" : "세로"};
}

// Each supported width has a contiguous range of heights on the pixel grid.
// Test the closest height for each width. A suggestion is never used for a request.
export function nearestImageSize(model:string,width:number,height:number,keepRatio=false) {
  const limits = imageLimits(model);
  if (!limits || !Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width<1 || height<1) return;
  const {step,maxEdge,maxRatio,minPixels,maxPixels} = limits;
  let best:ImageSize | undefined;
  let distance = Infinity;
  for(let w=step; w<=maxEdge; w+=step) {
    const low = Math.ceil(Math.max(w/maxRatio,minPixels/w)/step)*step;
    const high = Math.floor(Math.min(maxEdge,w*maxRatio,maxPixels/w)/step)*step;
    if (low>high) continue;
    const h = keepRatio ? w*height/width : Math.max(low,Math.min(high,Math.round(height/step)*step));
    if (h<low || h>high || h%step) continue;
    const delta = (w-width)**2 + (h-height)**2;
    if (delta<distance) {
      best = `${w}x${h}`;
      distance = delta;
    }
  }
  return best;
}
