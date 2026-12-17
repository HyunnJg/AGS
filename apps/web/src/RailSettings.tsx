import { useState } from "react";
import { ExtensionPreferences, type useLocalExtensions } from "./LocalExtensions.tsx";
import { railIcon, railLabels, type useRail } from "./rail.ts";
import { WorkspaceIcon } from "./WorkspaceIcon.tsx";

export function RailSettings({rail,token,extensions}:{
  rail:ReturnType<typeof useRail>;
  token:string;
  extensions:ReturnType<typeof useLocalExtensions>;
}) {
  const {order,hidden} = rail.layout;
  const workspaces = extensions.items.filter(item => item.fields && item.available && item.args.length > 0);
  const [notice, setNotice] = useState("");
  function move(index:number, step:number) {
    const next = [...order];
    const target = index + step;
    [next[index],next[target]] = [order[target],order[index]];
    rail.save({order:next,hidden});
    setNotice(`${railLabels[order[index]]} · ${target+1}번째로 이동했습니다.`);
  }
  return <div className="rail-settings">
    <p>프로젝트 자료에서는 근거를 넓게 찾고, 작업 패널에서는 대화 옆에 파일이나 검토 내용을 열어 둘 수 있습니다. 숨긴 도구도 Ctrl+K로 열 수 있습니다.</p>
    <ol>
      {order.map((id,index) => {
        const label = railLabels[id];
        return <li key={id}>
          <WorkspaceIcon name={railIcon(id)} size={19} />
          {id === "plugins" ? <span>{label}<small>플러그인별 설정에 따라 표시</small></span> :
            <label>{label}<input type="checkbox" checked={!hidden.includes(id)}
              onChange={e => rail.save({order,hidden:e.target.checked ? hidden.filter(item => item !== id) : [...hidden,id]})}/></label>}
          <button type="button" aria-label={`${label} 위로`} disabled={!index} onClick={()=>move(index,-1)}>↑</button>
          <button type="button" aria-label={`${label} 아래로`} disabled={index===order.length-1} onClick={()=>move(index,1)}>↓</button>
        </li>;
      })}
    </ol>
    <output className="rail-notice">{notice}</output>
    <button type="button" onClick={()=>{rail.save(); setNotice("기본 배치로 복원했습니다.");}}>바로가기 기본값 복원</button>
    {rail.unsaved && <p role="alert">배치를 저장하지 못했습니다. 이 창에서만 적용됩니다.</p>}
    <h4>플러그인 작업실</h4>
    <p>확장 관리와 같은 설정을 사용합니다. 기본 배치를 복원해도 개별 작업실의 이름과 표시 위치, 순서는 유지됩니다.</p>
    {extensions.error && <p role="alert">{extensions.error}</p>}
    <div className="developer-api">
      {workspaces.map(item => <section key={item.id}>
        <h4>{item.title}{!item.enabled && " · 꺼짐"}</h4>
        <ExtensionPreferences key={item.digest} item={item} token={token} update={extensions.setItems}/>
      </section>)}
      {!workspaces.length && <small>바로가기를 지원하는 작업실이 없습니다.</small>}
    </div>
  </div>;
}
