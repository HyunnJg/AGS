import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { emptyMediaDraft, readMediaDraft } from "../apps/web/src/media-draft.ts";
import { isMediaRequest, mediaFormats, mediaOutput } from "../packages/contracts/src/media.ts";
import { generateImage } from "../packages/providers/src/images.ts";
import { checkImageSize, nearestImageSize } from "../packages/contracts/src/image-size.ts";

test("가까운 크기와 원래 비율을 유지하는 대안을 구분하고 모델 한도를 넘지 않는다",()=>{
  const model = "gpt-image-2";
  assert.equal(nearestImageSize(model,1920,1080),"1920x1088");
  assert.equal(nearestImageSize(model,1920,1080,true),"1792x1008");
  assert.equal(nearestImageSize(model,1080,1920,true),"1008x1792");
  assert.equal(nearestImageSize(model,4016,1000,true),undefined);
  assert.equal(nearestImageSize(model,4096,4096),"2880x2880");
  assert.equal(nearestImageSize("gpt-image-1-mini",1920,1080),undefined);
  for (const [id,size,experimental] of [
    [model,"2560x1440",false],[model,"3840x2160",true],[model,"3072x1728",true],
    ["gpt-image-2.6-flare","3840x2160",false],
  ] as const) {
    const output = mediaOutput("image",{model:id,aspectRatio:"16:9",options:{quality:"auto",size}});
    assert.ok(output && "size" in output);
    assert.equal(output.experimental,experimental);
  }
  for(const [w,h] of [[16,16],[1,3840],[9999,1024],[3840,2176],[3840,3840]] as const) {
    const size = nearestImageSize(model,w,h);
    assert.ok(size && !("error" in checkImageSize(model,size)));
  }
});

test("큰 이미지에만 더 큰 응답을 허용하고 생성·편집 응답 모두 상한을 지킨다",async t=>{
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=";
  // Reuse the same chunk to exercise the wire limit without a large fixture in the repo.
  const padding = new Uint8Array(1024*1024).fill(32);
  let mib = 24;
  t.mock.method(globalThis,"fetch",async ()=>new Response(new ReadableStream({
    start(controller) {
      for(let i=0;i<mib;i++) controller.enqueue(padding);
      controller.enqueue(new TextEncoder().encode(JSON.stringify({data:[{b64_json:png}]})));
      controller.close();
    },
  })));
  const send = (size:"1536x1024"|"3072x2048"|"3840x2160",source?:string)=>
    generateImage("fixture","gpt-image-2",size,"auto","포스터",AbortSignal.timeout(10000),source);
  await assert.rejects(send("1536x1024"),/invalid_provider_response/);
  assert.equal(await send("3072x2048"),png);
  mib=36;
  await assert.rejects(send("3072x2048",png),/invalid_provider_response/);
  assert.equal(await send("3840x2160",png),png);
  mib=48;
  await assert.rejects(send("3840x2160"),/invalid_provider_response/);
});

test("직접 입력은 두 모델의 변·비율·면적 경계를 검증하고 실제 기약비와 픽셀만 승인한다",()=>{
  const base = {id:randomUUID(),session:randomUUID(),revision:1,prompt:"시안",preview:"시안",references:[]};
  for(const model of ["gpt-image-2","gpt-image-2.6-flare"]) {
    for(const [aspectRatio,size] of [
      ["8:5","1024x640"],["5:8","640x1024"],["3:1","3840x1280"],["1:3","1280x3840"],
      ["16:9","3840x2160"],["9:16","2160x3840"],["1:1","2880x2880"],["30:17","1920x1088"],
    ]) {
      const options = {quality:"high",size};
      const request = {...base,model,aspectRatio,options};
      assert.ok(isMediaRequest(request,"image"),String(size));
      assert.ok(isMediaRequest({...request,approvedImage:{id:randomUUID(),sha256:"a".repeat(64)}},"image"));
      const output = mediaOutput("image",request);
      assert.ok(output && "size" in output);
      assert.equal(output.size,size);
      assert.equal(output.aspectRatio,aspectRatio);
      assert.equal(output.key,"quality=high/size="+size);
      const draft = {...emptyMediaDraft("image"),model,aspectRatio,options,format:output.format};
      assert.deepEqual(readMediaDraft("image",JSON.stringify(draft)),draft);
      assert.equal(isMediaRequest({...request,aspectRatio:"2:3"},"image"),false);
      assert.equal(isMediaRequest({...request,aspectRatio:undefined},"image"),false);
      assert.equal(isMediaRequest({...request,format:"PNG 1장 · 1024 × 1024"},"image"),false);
      for (const field of ["height","width"]) assert.equal(isMediaRequest({...request,[field]:512},"image"),false);
    }
    for(const [aspectRatio,size] of [
      ["16:9","1920x1080"],["9:16","1080x1920"],["64:39","1024x624"],["64:21","2048x672"],
      ["241:128","3856x2048"],["30:17","3840x2176"],["1:1","2896x2896"],["1:1","0x0"],
      ["16:12","1280x960"],["4:3","01280x960"],["4:3","1280X960"],["4:3","1280x960\n"],
      ["4:3","1280.0x960"],["4:3","1280x9.6e2"],["4:3",["1280x960"]],["4:3",null],
    ]) {
      const request = {...base,model,aspectRatio,options:{quality:"high",size}};
      assert.equal(isMediaRequest(request,"image"),false,String(size));
      assert.equal(readMediaDraft("image",JSON.stringify({...emptyMediaDraft("image"),...request})),undefined);
    }
  }
  assert.equal(mediaOutput("image",{model:"gpt-image-1-mini",aspectRatio:"4:3",options:{quality:"auto",size:"1280x960"}}),undefined);
});

test("이미지 해상도는 모델·비율별 허용 크기만 사용하고 기존 기본값과 요청 키를 보존한다",()=>{
  const base = {id:randomUUID(),session:"",revision:1,prompt:"시안",preview:"시안",references:[]};
  for (const model of ["gpt-image-2","gpt-image-2.6-flare"]) {
    for (const [aspectRatio,standard,large] of [
      ["1:1","1024x1024","2048x2048"],["3:2","1536x1024","3072x2048"],["2:3","1024x1536","2048x3072"],
      ["16:9","1536x864","3072x1728"],["9:16","864x1536","1728x3072"],
    ] as const) {
      const request = {...base,model,aspectRatio};
      for (const quality of ["auto","high"]) {
        const options = {quality,size:large};
        assert.ok(isMediaRequest({...request,options},"image"));
        const output = mediaOutput("image",{model,aspectRatio,options});
        assert.ok(output && "size" in output);
        assert.equal(output.size,large);
        assert.ok(output.format.includes(large.replace("x"," × ")));
        const draft = {...emptyMediaDraft("image"),model,aspectRatio,options,format:output.format};
        assert.deepEqual(readMediaDraft("image",JSON.stringify(draft)),draft);
        const legacy = mediaOutput("image",{model,aspectRatio,options:{quality}});
        assert.ok(legacy && "size" in legacy && legacy.size===standard);
        assert.equal(legacy?.key,quality==="auto" ? "" : "quality=high");
        assert.notEqual(output.key,legacy?.key);
        assert.deepEqual(mediaOutput("image",{model,aspectRatio,options:{quality,size:standard}}),legacy);
        assert.equal(isMediaRequest({...request,options,format:legacy?.format},"image"),false);
      }
      for (const size of ["4096x4096","2048x1151","auto",null,1,[large],aspectRatio==="2:3"?"3072x2048":"2048x3072"]) {
        const options = {quality:"auto",size};
        assert.equal(isMediaRequest({...request,options},"image"),false);
        assert.equal(readMediaDraft("image",JSON.stringify({...emptyMediaDraft("image"),model,aspectRatio,options})),undefined);
      }
      assert.equal(isMediaRequest({...request,options:{size:large}},"image"),false);
      assert.equal(isMediaRequest({...request,options:{quality:"auto",size:large,width:42}},"image"),false);
    }
  }
  assert.equal(mediaOutput("image",{model:"gpt-image-1-mini",options:{quality:"auto",size:"2048x2048"}}),undefined);
  for (const aspectRatio of ["16:9","9:16"])
    assert.equal(mediaOutput("image",{model:"gpt-image-1-mini",aspectRatio}),undefined);
});

test("작업실은 종류와 맞는 비율만 승인하고 잘못된 초안을 기본 비율로 전송하지 않는다",()=>{
  const request = {id:randomUUID(),session:"",revision:1,prompt:"포스터",preview:"포스터",references:[]};
  for (const [kind,model,ratios] of [
    ["image","gpt-image-2",["1:1","3:2","2:3","16:9","9:16"]],
    ["image","gpt-image-2.6-flare",["1:1","3:2","2:3","16:9","9:16"]],
    ["video","gemini-omni-1.2-flash",["16:9","9:16"]],
  ] as const) {
    assert.ok(isMediaRequest({...request,model},kind));
    for (const aspectRatio of ratios) assert.ok(isMediaRequest({...request,model,aspectRatio},kind));
    for (const aspectRatio of [kind === "image" ? "4:3" : "1:1",null,"",{},["1:1"],"auto"]) {
      assert.equal(isMediaRequest({...request,model,aspectRatio},kind),false);
      assert.equal(readMediaDraft(kind,JSON.stringify({...emptyMediaDraft(kind),aspectRatio})),undefined);
    }
    for (const patch of [{size:"4096x4096"},{duration:"15s"},{resolution:"4k"},{quality:"high"},{format:"다른 규격"}])
      assert.equal(isMediaRequest({...request,model,...patch},kind),false);
  }
  const draft = {...emptyMediaDraft("video"),format:"MP4 4초 · 720p · 9:16",aspectRatio:"9:16"};
  assert.deepEqual(readMediaDraft("video",JSON.stringify(draft)),draft);
});

test("생성·편집 모두 모델별 품질과 영상 길이·해상도 조합을 검증하고 잘못된 설정은 복원하지 않는다",()=>{
  const image = {id:randomUUID(),sha256:"b".repeat(64)};
  const base = {id:randomUUID(),session:randomUUID(),revision:1,prompt:"포스터",preview:"포스터",references:[]};
  for (const source of [{},{approvedImage:image}]) {
    const request = {...base,...source,model:"gpt-image-2"};
    for (const quality of ["auto","low","medium","high","xhigh","max"]) {
      const options = {quality};
      assert.ok(isMediaRequest({...request,options,model:"gpt-image-2.6-flare"},"image"));
      assert.equal(isMediaRequest({...request,options},"image"),!["xhigh","max"].includes(quality));
    }
    const video = {...request,model:"gemini-omni-1.2-flash"};
    for (const resolution of ["360p","720p","1080p","4k"]) {
      for (let durationSeconds=3; durationSeconds<=15; durationSeconds++)
        assert.ok(isMediaRequest({...video,options:{durationSeconds,resolution}},"video"));
      for (const durationSeconds of [2,16,4.5,"4",null])
        assert.equal(isMediaRequest({...video,options:{durationSeconds,resolution}},"video"),false);
    }
    for (const options of [null,[],{},"high",{quality:"HIGH"},{quality:"low",extra:1},{durationSeconds:4},
      {durationSeconds:5,resolution:"1440p"},{durationSeconds:3,resolution:"360p",quality:"auto"}]) {
      assert.equal(isMediaRequest({...request,options},"image"),false);
      assert.equal(isMediaRequest({...video,options},"video"),false);
      for (const kind of ["image","video"] as const)
        assert.equal(readMediaDraft(kind,JSON.stringify({...emptyMediaDraft(kind),options})),undefined);
    }
    assert.equal(isMediaRequest({...request,options:{durationSeconds:4,resolution:"720p"}},"image"),false);
    assert.equal(isMediaRequest({...video,options:{quality:"high"}},"video"),false);
  }
  const draft = {...emptyMediaDraft("image"),options:{quality:"max"},format:"PNG 1장 · 1024 × 1024 · 품질 최대"};
  assert.deepEqual(readMediaDraft("image",JSON.stringify(draft)),draft);
  assert.equal(readMediaDraft("image",JSON.stringify({...draft,model:"gpt-image-2"})),undefined);
});

test("지원 종료 모델의 초안을 보존하고 새 모델을 선택하기 전에 전송하지 않는다",()=>{
  const saved = {model:"gpt-image-1-mini",format:mediaFormats.image,revision:3,prompt:"원래 설명",references:[randomUUID()]};
  assert.deepEqual(readMediaDraft("image",JSON.stringify(saved)),saved);
  assert.equal(readMediaDraft("video",JSON.stringify(saved)),undefined);
  assert.equal(emptyMediaDraft("image").model,"gpt-image-2.6-flare");
  const request = {...saved,id:randomUUID(),session:randomUUID(),preview:saved.prompt};
  assert.equal(isMediaRequest(request,"image"),false);
  assert.ok(isMediaRequest({...request,model:"gpt-image-2"},"image"));
});

test("참조 PNG 선택과 생성 승인을 구분하고 잘못된 참조는 텍스트 생성으로 바꾸지 않는다",()=>{
  const image = {id:randomUUID(),sha256:"f".repeat(64)};
  for (const kind of ["image","video"] as const) {
    const draft = {...emptyMediaDraft(kind),revision:1,prompt:"파란 하늘",referenceImage:image};
    const raw = JSON.stringify({...draft,approvedImage:image,preview:"이전 승인"});
    assert.deepEqual(readMediaDraft(kind,raw),draft);
    const request = {...emptyMediaDraft(kind),id:randomUUID(),session:randomUUID(),revision:1,prompt:draft.prompt,preview:draft.prompt};
    assert.ok(isMediaRequest({...request,approvedImage:image},kind));
    assert.equal(isMediaRequest({...request,referenceImage:image},kind),false);
    for (const invalid of [null,{}, {...image,path:"file.png"}, {...image,sha256:"이전"}, {...image,id:"invalid"}]) {
      assert.equal(isMediaRequest({...request,approvedImage:invalid},kind),false);
      assert.equal(readMediaDraft(kind,JSON.stringify({...draft,referenceImage:invalid})),undefined);
    }
  }
});
