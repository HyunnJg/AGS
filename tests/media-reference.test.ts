import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { emptyMediaDraft, readMediaDraft } from "../apps/web/src/media-draft.ts";
import { isMediaRequest, mediaFormats } from "../packages/contracts/src/media.ts";

test("작업실은 종류와 맞는 비율만 승인하고 잘못된 초안을 기본 비율로 전송하지 않는다",()=>{
  const request = {id:randomUUID(),session:"",revision:1,prompt:"포스터",preview:"포스터",references:[]};
  for (const [kind,model,ratios] of [
    ["image","gpt-image-2",["1:1","3:2","2:3"]],
    ["image","gpt-image-2.6-flare",["1:1","3:2","2:3"]],
    ["video","gemini-omni-1.2-flash",["16:9","9:16"]],
  ] as const) {
    assert.ok(isMediaRequest({...request,model},kind));
    for (const aspectRatio of ratios) assert.ok(isMediaRequest({...request,model,aspectRatio},kind));
    for (const aspectRatio of [kind === "image" ? "9:16" : "1:1",null,"",{},["1:1"],"auto"]) {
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
