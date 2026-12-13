import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { emptyMediaDraft, readMediaDraft } from "../apps/web/src/media-draft.ts";
import { isMediaRequest, mediaFormats } from "../packages/contracts/src/media.ts";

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
