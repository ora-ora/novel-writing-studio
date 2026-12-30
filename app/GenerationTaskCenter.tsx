"use client";
import {useCallback,useEffect,useRef,useState} from "react";
import {Button} from "@/components/ui/button";
import type {GenerationTaskStatus,RequestMeta} from "@/lib/generation-tasks";
import type {AIResult} from "./LongformPanel";
export type TaskSummary={id:string;chapter_id:string|null;kind:string;model:string;hosted:number;status:GenerationTaskStatus;output_chars:number;quota_charged:number;error_code:string;created_at:string;updated_at:string;resume_of:string|null;request:RequestMeta;usage?:{inputTokens:number;outputTokens:number;totalTokens:number}};
export type TaskDetail=TaskSummary&{text:string;result:AIResult&{chapters?:{title:string;synopsis:string}[]}|null};
type Quota={day:string;used:number;limit:number;remaining:number;resetAt:string};
const statuses:Record<GenerationTaskStatus,string>={running:"生成中",completed:"待查看",partial:"中断 · 草稿已保存",failed:"失败",cancelled:"已停止",interrupted:"连接已中断"};
const kinds:Record<string,string>={body:"章节正文",continue:"光标续写",bodyRewrite:"整章重写",selection:"选段修订",outline:"章节大纲",append:"追加大纲",insert:"插入章纲",rewrite:"改写章纲",projectField:"作品设定",bookOutline:"全书大纲",checkDraft:"一致性检查",extractChapter:"提取记忆",organizeSettings:"整理设定",reviewSettings:"检查设定",memory:"事实记忆",publicIntro:"公开简介"};
const errorLabels:Record<string,string>={QUOTA_EXHAUSTED:"今日默认模型额度已用完",PROVIDER_RATE_LIMIT:"模型服务限流",CLIENT_DISCONNECTED:"浏览器连接中断",STREAM_INTERRUPTED:"模型输出中断",OUTPUT_TRUNCATED:"模型未输出完整内容",USER_CANCELLED:"用户停止",GENERATION_ERROR:"生成请求失败，草稿保留",EMPTY_RESPONSE:"模型没有返回内容"};
export async function fetchTask(projectId:string,id:string):Promise<TaskDetail>{
 const r=await fetch("/api/tasks?"+new URLSearchParams({projectId,id}),{cache:"no-store"});
 const data=await r.json() as {task?:TaskDetail;error?:string};if(!r.ok||!data.task)throw new Error(data.error||"任务读取失败");return data.task;
}
export async function requestCancelTask(projectId:string,id:string){
 const r=await fetch("/api/tasks",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"cancel",projectId,id})});
 const data=await r.json() as {error?:string};if(!r.ok)throw new Error(data.error||"取消失败");
}
export default function GenerationTaskCenter({projectId,refresh,disabled,onRecover,onResume,onCancel,chapterTitles}:{projectId:string;refresh:number;disabled:boolean;onRecover:(task:TaskDetail)=>Promise<void>;onResume:(task:TaskDetail)=>Promise<void>;onCancel:(id:string)=>void;chapterTitles:Record<string,string>}){
 const [tasks,setTasks]=useState<TaskSummary[]>([]),[quota,setQuota]=useState<Quota|null>(null),[open,setOpen]=useState(false),[detail,setDetail]=useState<TaskDetail|null>(null),[error,setError]=useState(""),[pending,setPending]=useState("");
 const seq=useRef(0);
 const load=useCallback(async()=>{
  const current=++seq.current;
  try{const r=await fetch("/api/tasks?"+new URLSearchParams({projectId}),{cache:"no-store"});const data=await r.json() as {tasks?:TaskSummary[];quota?:Quota;error?:string};if(!r.ok)throw new Error(data.error||"任务中心读取失败");if(current===seq.current){setTasks(data.tasks||[]);setQuota(data.quota||null);setError("");}}
  catch(e){if(current===seq.current)setError(e instanceof Error?e.message:"读取失败");}
 },[projectId]);
 useEffect(()=>{setDetail(null);setTasks([]);setQuota(null);void load();return()=>{seq.current++;};},[load]);
 useEffect(()=>{void load();},[refresh,load]);
 const running=tasks.some(t=>t.status==="running");
 useEffect(()=>{if(!open&&!running)return;const timer=setInterval(()=>void load(),running?3000:12000);return()=>clearInterval(timer);},[open,running,load]);
 async function inspect(id:string){setPending(id);try{setDetail(await fetchTask(projectId,id));setError("");}catch(e){setError(e instanceof Error?e.message:"任务读取失败");}finally{setPending("");}}
 async function cancel(id:string){setPending(id);try{await requestCancelTask(projectId,id);onCancel(id);await load();if(detail?.id===id)setDetail(await fetchTask(projectId,id));}catch(e){setError(e instanceof Error?e.message:"取消失败");}finally{setPending("");}}
 async function recover(resume=false){if(!detail)return;setPending(detail.id);try{const latest=await fetchTask(projectId,detail.id);setDetail(latest);if(resume)await onResume(latest);else await onRecover(latest);setError("");}catch(e){setError(e instanceof Error?e.message:"恢复失败，可复制草稿手动合并");}finally{setPending("");}}
 const resumable=!!detail&&["body","continue","bodyRewrite"].includes(detail.kind)&&["partial","failed","cancelled","interrupted"].includes(detail.status);
 const canRecover=!!detail&&detail.status!=="running"&&!!detail.text.trim()&&["body","continue","bodyRewrite","selection","outline","append","insert","rewrite","memory","projectField"].includes(detail.kind);
 return <details className="reference-picker task-center" onToggle={e=>setOpen(e.currentTarget.open)}>
  <summary>AI 任务中心 {running?"· 生成中":""}{quota?` · 默认额度 ${quota.remaining}/${quota.limit}`:""}</summary>
  {quota&&<p className="model-hint">今日全站默认模型：{quota.used}/{quota.limit} 次。{new Date(quota.resetAt).toLocaleString("zh-CN",{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit"})} 重置（本地时间）。自定义密钥不保存。</p>}
  <p className="model-hint">输出先保存分段草稿再显示。关闭页面可恢复已保存部分；中断的正文可明确发起一次续写，不自动重复调用模型。</p>
  <div className="longform-actions"><Button size="sm" variant="outline" onClick={()=>void load()}>刷新任务</Button></div>
  {error&&<p className="stale-note" role="alert">{error}</p>}
  {!tasks.length&&!error&&<p className="model-hint">暂无生成任务。</p>}
  <div className="task-list">{tasks.map(t=><article className="task-row" key={t.id}><strong>{kinds[t.kind]||t.kind} {t.chapter_id&&chapterTitles[t.chapter_id]?`· ${chapterTitles[t.chapter_id]}`:""}</strong><small>{statuses[t.status]||t.status} · {t.output_chars} 字 · {t.model}</small>{t.usage&&<small>模型报告：输入 {t.usage.inputTokens} / 输出 {t.usage.outputTokens} tokens</small>}{t.error_code&&<small>{errorLabels[t.error_code]|| (t.error_code.startsWith("PROVIDER_HTTP_")?"模型服务返回错误":"可查看已保留内容")}</small>}<div className="longform-actions"><Button size="sm" variant="outline" disabled={!!pending} onClick={()=>void inspect(t.id)}>查看</Button>{t.status==="running"&&<Button size="sm" variant="outline" disabled={!!pending} onClick={()=>void cancel(t.id)}>停止任务</Button>}</div></article>)}</div>
  {detail&&<section className="task-recovery"><strong>{kinds[detail.kind]||detail.kind}：{statuses[detail.status]}</strong><textarea className="proposal-draft-editor" aria-label="已保存任务内容" rows={6} readOnly value={detail.text}/><div className="longform-actions">
    {detail.text&&<Button size="sm" variant="outline" onClick={()=>void navigator.clipboard.writeText(detail.text).catch(()=>setError("复制失败，请选择文字手动复制"))}>复制</Button>}
    {canRecover&&<Button size="sm" variant="outline" disabled={disabled||!!pending} onClick={()=>void recover()}>恢复待采用稿</Button>}
    {resumable&&<Button size="sm" variant="outline" disabled={disabled||!!pending} onClick={()=>void recover(true)}>{detail.text.trim()?"从断点继续生成":"重新生成（新调用）"}</Button>}
    <Button size="sm" variant="outline" onClick={()=>setDetail(null)}>关闭</Button>
  </div></section>}
 </details>;
}
