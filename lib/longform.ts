import {mergeCreativeStyle} from "./creative-style.ts";
export type SettingEntry = {
 id:string; project_id:string; kind:string; name:string; aliases:string; content:string;
 status:string; hard:number; reveal_position:number|null; source_chapter_id:string|null;
 source_revision:number|null; evidence:string; version:number; updated_at:string;
 reveal_chapter_id?:string|null;
 effective_from_chapter_id?:string|null;effective_until_chapter_id?:string|null;fact_state?:string;foreshadow_stage?:string;evidence_start?:number|null;evidence_end?:number|null;
};
export type Reference = {type:string;id:string;version:string|number;label:string;content:string};
export type ContextResult = {text:string;refs:Reference[];included:string[];excluded:string[];budget:number};
export const parseJSON = <T,>(value:unknown,fallback:T):T => {try{return JSON.parse(String(value)) as T;}catch{return fallback;}};
export async function fingerprint(value:unknown){const data=new TextEncoder().encode(typeof value==="string"?value:JSON.stringify(value));return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",data))).map(n=>n.toString(16).padStart(2,"0")).join("");}
export function projectContextVersion(project:Record<string,unknown>,entries:SettingEntry[]){return fingerprint([project.title,project.summary,project.genre,project.style,project.story_bible,project.book_outline,entries.filter(e=>e.hard&&e.status==="confirmed").map(e=>[e.id,e.version]).sort((a,b)=>String(a[0]).localeCompare(String(b[0])))]);}
export function orderContext(ids:string[],chapterId?:string|null,revealIds:string[]=[],overviewIds:string[]=[]){const at=chapterId?ids.indexOf(chapterId):-1;return at<0?ids:[...ids.slice(Math.max(0,at-3),at+2),...revealIds.map(id=>"揭露边界:"+id+":"+(ids.indexOf(id)<0?"目标已删除":ids.indexOf(id)>at?"尚未揭露":"可揭露")),...overviewIds.map(id=>"章纲位置:"+id+":"+ids.indexOf(id))];}
export function contextBudget(window:unknown,output=6000){
 const total=Math.min(128000,Math.max(12000,Number(window)||24000));
 return Math.floor(total-output-2048); // Conservative: one Unicode character per token.
}
export function selectSettings(entries:SettingEntry[],query:string,position:number,include:string[]=[],exclude:string[]=[]){
 const terms=query.toLocaleLowerCase();
 const aliases=new Map<string,number>();
 for(const e of entries)for(const name of new Set([e.name,...parseJSON<string[]>(e.aliases,[])].map(n=>n.toLocaleLowerCase())))aliases.set(name,(aliases.get(name)||0)+1);
 return entries.filter(e=>e.status==="confirmed"&&(!!e.hard||!exclude.includes(e.id))).map(e=>{
   const names=[e.name,...parseJSON<string[]>(e.aliases,[])].filter(n=>n.length>=2&&aliases.get(n.toLocaleLowerCase())===1&&!["老师","队长","父亲","母亲","主角"].includes(n));
   const match=names.some(n=>terms.includes(n.toLocaleLowerCase()));
   return {entry:e,score:e.hard?100:include.includes(e.id)?90:match?70:0};
 }).filter(x=>x.score>0).sort((a,b)=>b.score-a.score||a.entry.id.localeCompare(b.entry.id)).map(x=>({
   ...x,secret:x.entry.reveal_position!==null&&x.entry.reveal_position>position
 }));
}
export function projectContextText(project:Record<string,unknown>,budget:number){
 return `书名：${String(project.title||"").slice(0,120)}\n小说概要：${String(project.summary||"").slice(0,8000)}\n创作风格：${mergeCreativeStyle(project.genre,project.style).slice(0,8000)}\n故事资料（作者自定标签；尚未揭露的秘密只在章节大纲明确要求时写出）：\n${String(project.story_bible||"").slice(0,Math.floor(budget*.15))}`;
}
export async function collectContext(database:D1Database,projectId:string,chapterId:string|undefined,kind:string,query:string,window:unknown,include:string[]=[],exclude:string[]=[],projectSnapshot?:Record<string,unknown>):Promise<ContextResult>{
 const budget=contextBudget(window,["body","bodyRewrite","preview"].includes(kind)?6000:4000);
 const project=projectSnapshot??await database.prepare("SELECT * FROM projects WHERE id=? AND deleted_at IS NULL").bind(projectId).first<Record<string,unknown>>();
 if(!project)throw new Error("作品不存在");
 const chapter=chapterId?await database.prepare("SELECT id,position,outline_revision,body_revision,title,synopsis FROM chapters WHERE id=? AND project_id=? AND deleted_at IS NULL").bind(chapterId,projectId).first<Record<string,unknown>>():null;
 if(chapterId&&!chapter)throw new Error("目标章节不存在");
 const entries=(await database.prepare("SELECT * FROM setting_entries WHERE project_id=? AND status='confirmed' ORDER BY id").bind(projectId).all<SettingEntry>()).results;
 const ordered=(await database.prepare("SELECT id,position FROM chapters WHERE project_id=? AND deleted_at IS NULL ORDER BY position,id").bind(projectId).all<{id:string;position:number}>()).results;
 const positions=new Map(ordered.map(c=>[c.id,c.position]));
 const position=Number(chapter?.position??(kind==="append"?(ordered.at(-1)?.position??-1)+1:Number.MAX_SAFE_INTEGER));
 for(const entry of entries)if(entry.reveal_chapter_id)entry.reveal_position=positions.get(entry.reveal_chapter_id)??Number.MAX_SAFE_INTEGER;
 const scoped:SettingEntry[]=[],outOfScope:string[]=[];
 for(const entry of entries){
   const from=entry.effective_from_chapter_id?positions.get(entry.effective_from_chapter_id):undefined;
   const until=entry.effective_until_chapter_id?positions.get(entry.effective_until_chapter_id):undefined;
   if(entry.effective_from_chapter_id&&from===undefined||entry.effective_until_chapter_id&&until===undefined||from!==undefined&&until!==undefined&&from>until){
     if(entry.hard)throw new Error("硬性设定的时序锚点已失效，请先修复："+entry.name);
     outOfScope.push(entry.name+"（时序锚点失效）");continue;
   }
   if(position!==Number.MAX_SAFE_INTEGER&&(from!==undefined&&position<from||until!==undefined&&position>until)){outOfScope.push(entry.name+"（当前章不在适用时段）");continue;}
   scoped.push(entry);
 }
 const selectedSettings=selectSettings(scoped,query+" "+chapter?.title+" "+chapter?.synopsis,position,include,exclude);
 const aliasCount=new Map<string,number>();for(const e of scoped)for(const name of new Set([e.name,...parseJSON<string[]>(e.aliases,[])].map(n=>n.trim().toLocaleLowerCase())))aliasCount.set(name,(aliasCount.get(name)||0)+1);
 const relatedTerms=[...new Set(selectedSettings.filter(x=>x.score>=70&&!x.secret).flatMap(x=>[x.entry.name,...parseJSON<string[]>(x.entry.aliases,[])]).map(n=>n.trim().toLocaleLowerCase()).filter(n=>n.length>=2&&n.length<=80&&aliasCount.get(n)===1&&!["老师","队长","父亲","母亲","主角"].includes(n)))].slice(0,12);
 // Fetch the nearest and a bounded set of relevant older memories rather than
 // returning every previous chapter's full summary/facts through the Worker.
 const eligible=`SELECT m.chapter_id,c.title,c.position,m.body_revision,m.summary,m.facts,'memory' AS ref_type FROM chapter_memories m JOIN chapters c ON c.id=m.chapter_id WHERE m.project_id=?1 AND c.deleted_at IS NULL AND m.body_revision=c.body_revision AND c.position<?2
 UNION ALL SELECT c.id,c.title,c.position,c.body_revision,c.memory,'' AS facts,'legacyMemory' AS ref_type FROM chapters c WHERE c.project_id=?1 AND c.deleted_at IS NULL AND c.memory<>'' AND c.body_revision=c.memory_revision AND c.position<?2 AND NOT EXISTS (SELECT 1 FROM chapter_memories m WHERE m.chapter_id=c.id)`;
 type MemorySource=Record<string,unknown>&{ref_type:string;chapter_id:string;position:number};
 const recent=(await database.prepare("SELECT * FROM ("+eligible+") ORDER BY position DESC,chapter_id LIMIT 32").bind(projectId,position).all<MemorySource>()).results;
 const related=relatedTerms.length?(await database.prepare("SELECT m.* FROM ("+eligible+") m WHERE EXISTS (SELECT 1 FROM json_each(?3) t WHERE instr(lower(m.title||' '||m.summary||' '||m.facts),CAST(t.value AS TEXT))>0) ORDER BY m.position DESC,m.chapter_id LIMIT 20").bind(projectId,position,JSON.stringify(relatedTerms)).all<MemorySource>()).results:[];
 const seen=new Set<string>();
 const memories=[...recent.slice(0,4),...related,...recent.slice(4)].filter(m=>{if(seen.has(m.chapter_id))return false;seen.add(m.chapter_id);return true;});
 const refs:Reference[]=[{type:"project",id:projectId,version:await projectContextVersion(project,entries),label:"作品设定与全书大纲",content:projectContextText(project,budget)+(project.book_outline?"\n[全书大纲]\n"+String(project.book_outline):"")}];
 refs.push({type:"order",id:projectId,version:await fingerprint(orderContext(ordered.map(c=>c.id),chapterId)),label:"生成时的相关章节顺序",content:orderContext(ordered.map(c=>c.id),chapterId).join(",")});
 if(chapter)refs.push({type:"outline",id:String(chapter.id),version:Number(chapter.outline_revision),label:"目标章纲",content:String(chapter.synopsis)});
 if(chapter)refs.push({type:"body",id:String(chapter.id),version:Number(chapter.body_revision),label:"目标正文版本",content:""});
 const included:string[]=[],excluded:string[]=outOfScope.slice(0,30);let text=project.book_outline?"[全书大纲]\n"+String(project.book_outline)+"\n":"";const max=Math.floor(budget*.45);
 if(text.length>max)throw new Error("全书大纲超过上下文预算，请精简大纲或提高模型上下文容量");
 if(String(project.story_bible).length>Math.floor(budget*.15))excluded.push("故事资料仅引用开头，请将硬性约束整理为正式设定");
 for(const {entry,secret,score} of selectedSettings){
   const temporal=entry.effective_from_chapter_id||entry.effective_until_chapter_id?` · 适用第 ${entry.effective_from_chapter_id?(positions.get(entry.effective_from_chapter_id)??0)+1:"始"} 至 ${entry.effective_until_chapter_id?(positions.get(entry.effective_until_chapter_id)??0)+1:"末"} 章`:"";
   const stage=entry.kind==="foreshadow"?({planned:"计划",open:"已埋设",developed:"推进中",resolved:"已回收"} as Record<string,string>)[entry.foreshadow_stage||""]:"";
   const line=`[设定 ${entry.id} v${entry.version} · ${entry.kind} · ${entry.name}${temporal}${stage?" · 伏笔："+stage:""}${entry.fact_state==="plan"?" · 作者规划，非已发生事实":""}${secret?" · 作者秘密，本章禁止揭露":""}]\n${entry.content}\n证据：${entry.evidence}\n`;
   if(text.length+line.length>max){if(score>=90)throw new Error("必要设定超过上下文预算，请减少强制引用或提高模型上下文容量");excluded.push(entry.name);continue;}
   text+=line;included.push(entry.name);refs.push({type:"setting",id:entry.id,version:entry.version,label:entry.name,content:line});
 }
 if(chapter){
  const at=ordered.findIndex(c=>c.id===chapterId);const nearIds=ordered.slice(Math.max(0,at-3),at+2).map(c=>c.id);
  const adjacent=(await database.prepare("SELECT id,position,title,synopsis,body_revision,outline_revision,SUBSTR(body,-600) AS ending FROM chapters WHERE project_id=? AND deleted_at IS NULL AND id IN (SELECT value FROM json_each(?)) ORDER BY position,id").bind(projectId,JSON.stringify(nearIds)).all<Record<string,unknown>>()).results;
  for(const c of adjacent){
   if(c.id===chapter.id)continue;
   const boundary=Number((c as Record<string,unknown>).position)>position?"后文参考，禁止提前揭露":"前情";
   const line=`[${boundary} · ${c.title} · 来源 ${c.id}]\n章纲：${c.synopsis}\n${Number((c as Record<string,unknown>).position)<position?"正文末段："+String(c.ending):""}\n`;
   if(text.length+line.length>max)throw new Error("关键衔接资料超过上下文预算，请缩小范围或提高容量");
   text+=line;included.push(String(c.title));
   refs.push({type:"outline",id:String(c.id),version:Number(c.outline_revision),label:String(c.title),content:String(c.synopsis)});
   if(Number(c.position)<position)refs.push({type:"body",id:String(c.id),version:Number(c.body_revision),label:String(c.title),content:String(c.ending)});
  }
 }
 for(const memory of memories){
   const line=`[${related.some(m=>m.chapter_id===memory.chapter_id)&&position-Number(memory.position)>4?"相关远期事实":"前情"} · 第${Number(memory.position)+1}章 ${memory.title}]\n${memory.summary}\n${memory.facts}\n`;
   if(text.length+line.length>max){excluded.push(String(memory.title));continue;}
   text+=line;included.push(String(memory.title));refs.push({type:memory.ref_type,id:String(memory.chapter_id),version:await fingerprint([memory.body_revision,memory.summary,memory.facts]),label:String(memory.title),content:line});
 }
 if(recent.length===32||related.length===20)excluded.push("前情按近章及相关人物/设定筛选，未召回的历史仍保留在记忆库");
 const revealIds=[...new Set(entries.flatMap(e=>[...(e.reveal_chapter_id&&refs.some(ref=>ref.type==="setting"&&ref.id===e.id)?[e.reveal_chapter_id]:[]),...([e.effective_from_chapter_id,e.effective_until_chapter_id].filter((id):id is string=>!!id))]))];
 const orderRef=refs.find(ref=>ref.type==="order")!;
 orderRef.version=await fingerprint(orderContext(ordered.map(c=>c.id),chapterId,revealIds));
 orderRef.content=JSON.stringify({ids:orderContext(ordered.map(c=>c.id),chapterId),revealIds});
 return {text,refs,included,excluded,budget};
}
function indexStatements(database:D1Database,ids:string[]){
 const list=JSON.stringify(ids);
 const safeArray="CASE WHEN json_valid(r.refs) THEN CASE WHEN json_type(r.refs)='array' THEN r.refs ELSE '[]' END ELSE '[]' END";
 return [
  database.prepare("INSERT OR IGNORE INTO reference_items(run_id,project_id,ref_index,resource_type,resource_id) SELECT r.id,r.project_id,CAST(j.key AS INTEGER),json_extract(CASE WHEN j.type='object' THEN j.value ELSE '{}' END,'$.type'),json_extract(CASE WHEN j.type='object' THEN j.value ELSE '{}' END,'$.id') FROM reference_runs r,json_each("+safeArray+") j WHERE r.id IN (SELECT value FROM json_each(?)) AND j.type='object' AND typeof(json_extract(CASE WHEN j.type='object' THEN j.value ELSE '{}' END,'$.type'))='text' AND typeof(json_extract(CASE WHEN j.type='object' THEN j.value ELSE '{}' END,'$.id'))='text'").bind(list),
  database.prepare("UPDATE reference_runs SET refs_indexed=1 WHERE id IN (SELECT value FROM json_each(?))").bind(list)
 ];
}
export async function backfillReferenceIndex(database:D1Database,projectId:string,limit=24){
 const rows=(await database.prepare("SELECT id FROM reference_runs WHERE project_id=? AND refs_indexed=0 ORDER BY created_at,id LIMIT ?").bind(projectId,Math.min(50,Math.max(1,limit))).all<{id:string}>()).results;
 if(rows.length)await database.batch(indexStatements(database,rows.map(r=>r.id)));
 const count=await database.prepare("SELECT COUNT(*) n FROM reference_runs WHERE project_id=? AND refs_indexed=0").bind(projectId).first<{n:number}>();
 return {indexed:rows.length,remaining:count?.n||0};
}
export async function saveReferenceRun(database:D1Database,projectId:string,chapterId:string|undefined,kind:string,context:ContextResult,model:string,prompt:string){
 const id=crypto.randomUUID();
 await database.batch([database.prepare("INSERT INTO reference_runs (id,project_id,chapter_id,kind,snapshot,refs,created_at) VALUES (?,?,?,?,?,?,?)").bind(id,projectId,chapterId||null,kind,JSON.stringify({model,budget:context.budget,included:context.included,excluded:context.excluded,prompt}),JSON.stringify(context.refs),new Date().toISOString()),...indexStatements(database,[id])]);
 try{await backfillReferenceIndex(database,projectId,8);}catch{/* Existing unindexed runs remain in the exact fallback. */}
 return id;
}
export async function referenceInvalidationStatements(database:D1Database,projectId:string,type:string,id:string,exceptRunId?:string,orderOverride?:string[]){
 const rows=(await database.prepare("SELECT DISTINCT r.id,r.chapter_id,r.refs,r.adopted FROM reference_items i JOIN reference_runs r ON r.id=i.run_id WHERE i.project_id=? AND i.resource_type=? AND i.resource_id=? AND r.project_id=i.project_id AND r.stale=0 AND r.refs_indexed=1 UNION ALL SELECT id,chapter_id,refs,adopted FROM reference_runs WHERE project_id=? AND stale=0 AND refs_indexed=0").bind(projectId,type,id,projectId).all<{id:string;chapter_id:string|null;refs:string;adopted:number}>()).results;
 const affected:typeof rows=[];
 const order=type==="order"?(orderOverride??(await database.prepare("SELECT id FROM chapters WHERE project_id=? AND deleted_at IS NULL ORDER BY position,id").bind(projectId).all<{id:string}>()).results.map(c=>c.id)):[];
 for(const row of rows){
  if(row.id===exceptRunId)continue;
  const refs=parseJSON<Reference[]>(row.refs,[]).filter(ref=>ref.type===type&&ref.id===id);
  if(!refs.length)continue;
  if(type==="order"){
   const unchanged=await Promise.all(refs.map(async ref=>ref.version===await fingerprint(orderContext(order,row.chapter_id,parseJSON<{revealIds?:string[];overviewIds?:string[]}>(ref.content,{}).revealIds||[],parseJSON<{overviewIds?:string[]}>(ref.content,{}).overviewIds||[]))));
   if(unchanged.every(Boolean))continue;
  }
  affected.push(row);
 }
 const statements:D1PreparedStatement[]=[];
 for(let at=0;at<affected.length;at+=500){
  const group=affected.slice(at,at+500),ids=JSON.stringify(group.map(r=>r.id));
  statements.push(database.prepare("UPDATE reference_runs SET stale=1 WHERE id IN (SELECT value FROM json_each(?))").bind(ids),
   database.prepare("UPDATE consistency_checks SET stale=1 WHERE run_id IN (SELECT value FROM json_each(?))").bind(ids));
  const chapters=group.filter(r=>r.adopted&&r.chapter_id).map(r=>r.chapter_id);
  if(chapters.length)statements.push(database.prepare("UPDATE chapters SET continuity_review=1 WHERE deleted_at IS NULL AND id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(chapters)));
 }
 return statements;
}
export async function invalidateReferences(database:D1Database,projectId:string,type:string,id:string,exceptRunId?:string){
 const statements=await referenceInvalidationStatements(database,projectId,type,id,exceptRunId);if(statements.length)await database.batch(statements);
}
