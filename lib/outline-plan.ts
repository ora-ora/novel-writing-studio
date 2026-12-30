import {cleanAIChapterTitle} from "./chapter-title";
import {fingerprint} from "./longform";
export type OutlineBaseline={id:string;outlineRevision:number;bodyRevision:number};
export type OutlineInput={title:string;synopsis:string};
type Source={id:string;title:string;synopsis:string;position:number;outline_revision:number;body_revision:number;has_body:number};
export type OutlineChange={index:number;id:string|null;type:"update"|"append"|"unchanged";beforeTitle:string;beforeSynopsis:string;title:string;synopsis:string;hasBody:boolean};
export type OutlinePreview={token:string;changes:OutlineChange[];retained:number};
export async function outlinePlan(db:D1Database,projectId:string,proposed:unknown,base:unknown,expectedProject:number,expectedOrder:number,runId:string){
 if(!Array.isArray(proposed)||!proposed.length||proposed.length>100||!Array.isArray(base))throw new Error("缺少有效章纲计划或原始章节版本");
 const project=await db.prepare("SELECT project_revision,order_revision FROM projects WHERE id=? AND deleted_at IS NULL").bind(projectId).first<{project_revision:number;order_revision:number}>();
 if(!project||project.project_revision!==expectedProject||project.order_revision!==expectedOrder)throw new Error("作品设定或目录已变化，请重新生成章纲");
 const rows=(await db.prepare("SELECT id,title,synopsis,position,outline_revision,body_revision,LENGTH(body)>0 AS has_body FROM chapters WHERE project_id=? AND deleted_at IS NULL ORDER BY position,id").bind(projectId).all<Source>()).results;
 if(runId){
  const run=await db.prepare("SELECT stale,adopted,kind FROM reference_runs WHERE id=? AND project_id=?").bind(runId,projectId).first<{stale:number;adopted:number;kind:string}>();
  if(!run||run.stale||run.adopted||run.kind!=="outline")throw new Error("章纲生成依据已变化或已经采用");
 }
 const incoming:OutlineInput[]=proposed.map(c=>{const v=c as Record<string,unknown>;return {title:cleanAIChapterTitle(v?.title),synopsis:String(v?.synopsis??"").slice(0,15000)};});
 const matched=rows.slice(0,incoming.length);
 for(let i=0;i<matched.length;i++){const x=base[i] as OutlineBaseline|undefined,c=matched[i];if(!x||x.id!==c.id||Number(x.outlineRevision)!==c.outline_revision||Number(x.bodyRevision)!==c.body_revision)throw new Error("目标章节在生成后已经修改，请重新生成或手动编辑");}
 const changes:OutlineChange[]=incoming.map((c,i)=>{const old=rows[i];return {index:i,id:old?.id||null,type:!old?"append":old.title===c.title&&old.synopsis===c.synopsis?"unchanged":"update",beforeTitle:old?.title||"",beforeSynopsis:old?.synopsis||"",title:c.title,synopsis:c.synopsis,hasBody:!!old?.has_body};});
 const token=await fingerprint([projectId,expectedProject,expectedOrder,runId,matched.map(c=>[c.id,c.outline_revision,c.body_revision]),incoming]);
 return {token,changes,retained:Math.max(0,rows.length-incoming.length),matched,rows,expectedProject,expectedOrder,runId};
}
export function outlinePlanGuard(db:D1Database,projectId:string,plan:Awaited<ReturnType<typeof outlinePlan>>){
 const rows=JSON.stringify(plan.matched.map(c=>({id:c.id,outline:c.outline_revision,body:c.body_revision})));
 // CHECK on order_revision (>0) rolls back the whole D1 batch if any
 // matched chapter or project/order baseline changed after the preview.
 return db.prepare("UPDATE projects SET order_revision=CASE WHEN project_revision=? AND order_revision=? AND deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM json_each(?) j LEFT JOIN chapters c ON c.id=json_extract(j.value,'$.id') AND c.project_id=projects.id AND c.deleted_at IS NULL WHERE c.id IS NULL OR c.outline_revision<>json_extract(j.value,'$.outline') OR c.body_revision<>json_extract(j.value,'$.body')) AND (?='' OR EXISTS (SELECT 1 FROM reference_runs r WHERE r.id=? AND r.project_id=projects.id AND r.kind='outline' AND r.stale=0 AND r.adopted=0)) THEN order_revision+1 ELSE 0 END WHERE id=?")
 .bind(plan.expectedProject,plan.expectedOrder,rows,plan.runId,plan.runId,projectId);
}

// Bulk, index-backed invalidation in the same transaction as the chapter plan.
// The fallback handles legacy reference JSON that has not yet been indexed.
export function changedOutlineReferences(db:D1Database,projectId:string,chapterIds:string[],exceptRunId:string){
 if(!chapterIds.length)return [];
 const ids=JSON.stringify(chapterIds),valid="CASE WHEN json_valid(r.refs) THEN r.refs ELSE '[]' END";
 const affected="SELECT r.id,r.chapter_id,r.adopted FROM reference_runs r WHERE r.project_id=? AND r.stale=0 AND r.id<>? AND ((r.refs_indexed=1 AND EXISTS (SELECT 1 FROM reference_items i WHERE i.run_id=r.id AND i.resource_type='outline' AND i.resource_id IN (SELECT value FROM json_each(?)))) OR (r.refs_indexed=0 AND EXISTS (SELECT 1 FROM json_each("+valid+") j WHERE j.type='object' AND json_extract(CASE WHEN j.type='object' THEN j.value ELSE '{}' END,'$.type')='outline' AND json_extract(CASE WHEN j.type='object' THEN j.value ELSE '{}' END,'$.id') IN (SELECT value FROM json_each(?)))))";
 return [
  db.prepare("UPDATE chapters SET continuity_review=1 WHERE deleted_at IS NULL AND id IN (SELECT chapter_id FROM ("+affected+") WHERE adopted=1)").bind(projectId,exceptRunId,ids,ids),
  db.prepare("UPDATE consistency_checks SET stale=1 WHERE run_id IN (SELECT id FROM ("+affected+"))").bind(projectId,exceptRunId,ids,ids),
  db.prepare("UPDATE reference_runs SET stale=1 WHERE id IN (SELECT id FROM ("+affected+"))").bind(projectId,exceptRunId,ids,ids)
 ];
}
