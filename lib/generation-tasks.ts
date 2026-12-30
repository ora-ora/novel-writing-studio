export const DEFAULT_DAILY_CALLS=30;
const LEASE_MS=150000;
const OUTPUT_LIMIT=120000;
const CHUNK_LIMIT=2048;
const now=()=>new Date().toISOString();
export type GenerationTaskStatus="running"|"completed"|"partial"|"failed"|"cancelled"|"interrupted";
export type TaskRow={
 id:string;project_id:string;chapter_id:string|null;kind:string;model:string;hosted:number;
 request_hash:string;request_meta:string;result_meta:string;status:string;chunk_count:number;
 output_chars:number;quota_charged:number;lease_until:number;error_code:string;resume_of:string|null;
 created_at:string;updated_at:string;
};
export type RequestMeta={
 projectRevision?:number;orderRevision?:number;bodyRevision?:number;outlineRevision?:number;
 instruction?:string;cursor?:number;selectionStart?:number;selectionEnd?:number;
 afterChapterId?:string;operation?:string;field?:string;fieldSelectionStart?:number;fieldSelectionEnd?:number;
 count?:number;runId?:string;references?:{included:string[];excluded:string[];budget:number};
};
type VisibleTask=Omit<TaskRow,"request_hash"|"request_meta"|"result_meta"|"lease_until"> & {status:GenerationTaskStatus;request:RequestMeta;usage?:{inputTokens:number;outputTokens:number;totalTokens:number}};
export const validTaskId=(id:unknown):id is string=>typeof id==="string"&&/^[A-Za-z0-9_-]{1,100}$/.test(id);
function parse<T>(value:string,fallback:T){try{return JSON.parse(value) as T;}catch{return fallback;}}
function visible(row:TaskRow):VisibleTask{
 const {request_hash:_hash,request_meta,result_meta,lease_until,...rest}=row;
 const status=(row.status==="running"&&lease_until<Date.now()?"interrupted":row.status) as GenerationTaskStatus;
 return {...rest,status,request:parse<RequestMeta>(request_meta,{}),usage:parse<{usage?:{inputTokens:number;outputTokens:number;totalTokens:number}}>(result_meta,{}).usage};
}
export async function taskRow(db:D1Database,projectId:string,id:string){
 return db.prepare("SELECT * FROM generation_tasks WHERE project_id=? AND id=?").bind(projectId,id).first<TaskRow>();
}
export async function readTask(db:D1Database,projectId:string,id:string){
 const row=await taskRow(db,projectId,id);if(!row)return null;
 const chunks=await db.prepare("SELECT sequence,text FROM generation_task_chunks WHERE task_id=? ORDER BY sequence").bind(id).all<{sequence:number;text:string}>();
 return {...visible(row),text:chunks.results.map(c=>c.text).join(""),result:parse<Record<string,unknown>|null>(row.result_meta,null)};
}
export async function listTasks(db:D1Database,projectId:string){
 const rows=await db.prepare("SELECT * FROM generation_tasks WHERE project_id=? ORDER BY created_at DESC,id DESC LIMIT 24").bind(projectId).all<TaskRow>();
 return rows.results.map(visible);
}
export async function quotaStatus(db:D1Database){
 const date=new Date(),day=date.toISOString().slice(0,10),next=new Date(date);next.setUTCHours(24,0,0,0);
 const row=await db.prepare("SELECT calls FROM generation_quota WHERE day=? AND workspace_id='global'").bind(day).first<{calls:number}>();
 const used=row?.calls||0;
 return {day,used,limit:DEFAULT_DAILY_CALLS,remaining:Math.max(0,DEFAULT_DAILY_CALLS-used),resetAt:next.toISOString()};
}
type Claim={id:string;projectId:string;chapterId?:string;kind:string;model:string;hosted:boolean;hash:string;request:RequestMeta;resumeOf?:string};
export async function claimTask(db:D1Database,options:Claim){
 const time=now();
 const write=await db.prepare("INSERT OR IGNORE INTO generation_tasks(id,project_id,chapter_id,kind,model,hosted,request_hash,request_meta,lease_until,resume_of,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
  .bind(options.id,options.projectId,options.chapterId||null,options.kind,options.model.slice(0,200),options.hosted?1:0,options.hash,JSON.stringify(options.request),Date.now()+LEASE_MS,options.resumeOf||null,time,time).run();
 if(write.meta.changes)return {created:true,task:new TaskWriter(db,options.id),existing:null};
 const row=await taskRow(db,options.projectId,options.id);
 // Same ID may never be reused for another work, request or context.
 if(!row||row.request_hash!==options.hash)return {created:false,task:null,existing:null};
 return {created:false,task:null,existing:await readTask(db,options.projectId,options.id)};
}
export class TaskWriter {
 constructor(private readonly db:D1Database,readonly id:string){}
 async configure(meta:RequestMeta){
  await this.db.prepare("UPDATE generation_tasks SET request_meta=?,updated_at=?,lease_until=? WHERE id=? AND status='running'").bind(JSON.stringify(meta),now(),Date.now()+LEASE_MS,this.id).run();
 }
 async charged(){await this.db.prepare("UPDATE generation_tasks SET quota_charged=1 WHERE id=?").bind(this.id).run();}
 async stillRunning(){
  const row=await this.db.prepare("SELECT status FROM generation_tasks WHERE id=?").bind(this.id).first<{status:string}>();
  return row?.status==="running";
 }
 async append(value:string){
  if(!value)return true;
  // Split on Unicode code point boundaries to avoid corrupting surrogate pairs.
  const chars=Array.from(value);
  for(let at=0;at<chars.length;at+=CHUNK_LIMIT){
   const chunk=chars.slice(at,at+CHUNK_LIMIT).join("");
   const batch=await this.db.batch([
    this.db.prepare("INSERT INTO generation_task_chunks(task_id,sequence,text) SELECT id,chunk_count,? FROM generation_tasks WHERE id=? AND status='running' AND output_chars+?<=?").bind(chunk,this.id,chunk.length,OUTPUT_LIMIT),
    this.db.prepare("UPDATE generation_tasks SET chunk_count=chunk_count+1,output_chars=output_chars+?,updated_at=?,lease_until=? WHERE id=? AND status='running' AND output_chars+?<=?").bind(chunk.length,now(),Date.now()+LEASE_MS,this.id,chunk.length,OUTPUT_LIMIT)
   ]);
   if(!batch[0].meta.changes){if(await this.stillRunning())throw new Error("模型输出超过安全保存上限，已保留之前的草稿");return false;}
  }
  return true;
 }
 async finish(result:Record<string,unknown>){
  const serialized=JSON.stringify(result);
  if(new TextEncoder().encode(serialized).length>1400000)throw new Error("生成结果过大，已保留原始草稿");
  const r=await this.db.prepare("UPDATE generation_tasks SET status='completed',result_meta=?,lease_until=0,error_code='',updated_at=? WHERE id=? AND status='running'").bind(serialized,now(),this.id).run();
  return !!r.meta.changes;
 }
 async fail(code:string){
  // Never persist upstream exception text, endpoint URLs, credentials, or headers.
  await this.db.prepare("UPDATE generation_tasks SET status=CASE WHEN output_chars>0 THEN 'partial' ELSE 'failed' END,error_code=?,lease_until=0,updated_at=? WHERE id=? AND status='running'").bind(code.slice(0,60),now(),this.id).run();
 }
}
export async function cancelTask(db:D1Database,projectId:string,id:string){
 const r=await db.prepare("UPDATE generation_tasks SET status='cancelled',error_code='USER_CANCELLED',lease_until=0,updated_at=? WHERE id=? AND project_id=? AND status='running'").bind(now(),id,projectId).run();
 return !!r.meta.changes;
}
export function recoverableProse(kind:string){return ["body","continue","bodyRewrite"].includes(kind);}
