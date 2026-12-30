import {outlinePlan,outlinePlanGuard,changedOutlineReferences} from "../../../lib/outline-plan";
import {snapshotStatements,validateManifest,restoreManifestStatements} from "../../../lib/project-snapshots";
import { withdrawalStatements } from "../../../lib/publication";
import { requireAdmin, privateResponse } from "../../../lib/admin-auth";
import { invalidateReferences, referenceInvalidationStatements, fingerprint } from "../../../lib/longform";
import { cleanAIChapterTitle } from "../../../lib/chapter-title";
import { env } from "cloudflare:workers";
import { sessionResponse, workspaceSession } from "./session";

export const runtime = "edge";
type Row = Record<string, unknown>;
const db = () => { if (!env.DB) throw new Error("Database unavailable"); return env.DB; };
const now = () => new Date().toISOString();
const str = (value:unknown, limit:number) => String(value ?? "").slice(0,limit);
function previousStoryBible(project:Row,characters:Row[]=[],cards:Row[]=[]){
  return [project.mainline&&`# 故事主线\n${project.mainline}`,project.premise&&`# 世界与核心冲突\n${project.premise}`,project.important_notes&&`# 重要提示\n${project.important_notes}`,
    ...characters.map(c=>`# 人物\n## ${c.name}\n身份：${c.role||""}\n目标：${c.goal||""}\n性格：${c.traits||""}\n关系：${c.relationships||""}\n秘密：${c.secret||""}\n成长：${c.arc||""}`),
    ...cards.map(c=>`# 其他设定\n## ${c.category}\n${c.content||""}`)].filter(Boolean).join("\n\n").slice(0,60000);
}
const fail = (message:string,status=400) => Response.json({error:message},{status});
function orderGuard(projectId:string,expected:unknown){
 const revision=Number(expected)||0;
 return db().prepare("UPDATE projects SET order_revision=CASE WHEN order_revision=? AND deleted_at IS NULL THEN order_revision+1 ELSE 0 END WHERE id=?").bind(revision,projectId);
}
function projectGuard(projectId:string,expected:unknown){
 const revision=Number(expected)||0;
 return db().prepare("UPDATE projects SET project_revision=CASE WHEN project_revision=? AND deleted_at IS NULL THEN project_revision+1 ELSE 0 END WHERE id=?").bind(revision,projectId);
}
async function activeProject(projectId:string) {
  return db().prepare("SELECT * FROM projects WHERE id=? AND deleted_at IS NULL").bind(projectId).first<Row>();
}
async function activeChapter(id:string) {
  return db().prepare("SELECT c.* FROM chapters c JOIN projects p ON p.id=c.project_id WHERE c.id=? AND c.deleted_at IS NULL AND p.deleted_at IS NULL").bind(id).first<Row>();
}
function insertChapter(projectId:string,c:Row,position:number) {
  return db().prepare("INSERT INTO chapters (id,project_id,position,title,synopsis,body,outline_revision,body_outline_revision,updated_at,memory,continuity_review,deleted_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,NULL) ON CONFLICT(id) DO UPDATE SET position=excluded.position,title=excluded.title,synopsis=excluded.synopsis,body=excluded.body,outline_revision=chapters.outline_revision+1,body_outline_revision=CASE WHEN excluded.body_outline_revision=excluded.outline_revision THEN chapters.outline_revision+1 ELSE NULL END,updated_at=excluded.updated_at,memory=excluded.memory,continuity_review=excluded.continuity_review,deleted_at=NULL,body_revision=chapters.body_revision+1,memory_revision=0 WHERE chapters.project_id=excluded.project_id")
    .bind(String(c.id||crypto.randomUUID()),projectId,position,str(c.title,180),str(c.synopsis,15000),str(c.body,300000),Number(c.outline_revision)||1,c.body_outline_revision==null?null:Number(c.body_outline_revision),now(),str(c.memory,3000),Number(c.continuity_review)||0);
}

async function handleGET(request:Request) {
  const session=workspaceSession(request);
  try {
    const params = new URL(request.url).searchParams;
    if (params.get("view") === "chapters") {
      const projectId = params.get("projectId") || "";
      if (!await activeProject(projectId)) return fail("作品不存在或已删除", 404);
      const ids = (params.get("ids") || "").split(",").filter(Boolean);
      const fullBody = params.get("content") === "body";
      if (!ids.length || ids.length > (fullBody ? 3 : 20) || new Set(ids).size !== ids.length || ids.some(id => id.length > 80)) return fail("章节请求无效");
      const columns = fullBody ? "c.*" : "c.id,c.project_id,c.position,c.title,c.synopsis,c.memory,c.continuity_review,c.outline_revision,c.body_outline_revision,c.updated_at,c.body_revision,c.memory_revision,'' AS body";
      const rows = await db().prepare(`SELECT ${columns},LENGTH(c.body) AS body_length FROM chapters c WHERE c.project_id=? AND c.deleted_at IS NULL AND c.id IN (${ids.map(()=>"?").join(",")})`).bind(projectId, ...ids).all<Row>();
      const byId = new Map(rows.results.map(row => [row.id, row]));
      if (byId.size !== ids.length) return fail("章节目录已变化，请刷新目录后重试", 409);
      return sessionResponse({ chapters: ids.map(id => ({ ...byId.get(id), outline_loaded: true, body_loaded: fullBody })) }, session);
    }
    // Preserve the full response for already-open older clients. The new
    // continuous reader explicitly opts into the lightweight catalog.
    const catalog = params.get("view") === "catalog";
    const columns = catalog ? "c.id,c.project_id,c.position,c.title,c.continuity_review,c.outline_revision,c.body_outline_revision,c.updated_at,c.body_revision,c.memory_revision,LENGTH(c.body) AS body_length,'' AS body,'' AS synopsis,'' AS memory" : "c.*,LENGTH(c.body) AS body_length";
    const [projects,chapters,snapshots,drafts]=await Promise.all([
      db().prepare("SELECT * FROM projects WHERE deleted_at IS NULL ORDER BY updated_at DESC").all<Row>(),
      db().prepare(`SELECT ${columns} FROM chapters c JOIN projects p ON p.id=c.project_id WHERE p.deleted_at IS NULL AND c.deleted_at IS NULL ORDER BY c.position ASC,c.id ASC`).all<Row>(),
      db().prepare("SELECT s.id,s.project_id,s.reason,s.created_at FROM project_snapshots s JOIN projects p ON p.id=s.project_id WHERE p.deleted_at IS NULL ORDER BY s.created_at DESC LIMIT 30").all<Row>(),
      db().prepare("SELECT d.* FROM generation_drafts d JOIN projects p ON p.id=d.project_id WHERE p.deleted_at IS NULL ORDER BY d.created_at DESC LIMIT 30").all<Row>(),
    ]);
    return sessionResponse({projects:projects.results,chapters:chapters.results.map(c=>({...c,body_loaded:!catalog,outline_loaded:!catalog})),snapshots:snapshots.results,drafts:drafts.results},session);
  }catch(error){console.error("workspace read",error);return fail("项目暂时无法读取，请稍后刷新。",503);}
}

async function handlePOST(request:Request) {
  const session=workspaceSession(request);
  try{
    const data=await request.json() as Row;
    const action=String(data.action||"");
    const id=String(data.id||"");
    const projectId=String(data.projectId||"");
    if(action==="createProject"){
      const newId=crypto.randomUUID();
      await db().prepare("INSERT INTO projects (id,title,premise,summary,mainline,story_bible,important_notes,genre,style,updated_at,workspace_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
        .bind(newId,str(data.title||"未命名小说",120),"",str(data.summary,8000),"",str(data.story_bible,60000),"",str(data.genre,200),str(data.style,8000),now(),session.id).run();
      return Response.json({id:newId});
    }
    if(action==="updateProject"&&id){
      const previous=await activeProject(id);
      if(!previous)return fail("作品不存在或已删除",403);
      const expected=Number(data.expectedProjectRevision??data.project_revision);
      if(!Number.isInteger(expected)||expected!==Number(previous.project_revision))return fail("作品设定已在另一页面修改，请保留本地内容并刷新后合并",409);
      const fields={title:str(data.title??previous.title,120)||"未命名小说",summary:str(data.summary??previous.summary,8000),story_bible:str(data.story_bible??previous.story_bible,60000),genre:str(data.genre??previous.genre,200),style:str(data.style??previous.style,8000),book_outline:str(data.book_outline??previous.book_outline,16000),tags:str(data.tags??previous.tags,1000)};
      const contextChanged=["summary","genre","style","story_bible","book_outline"].some(key=>String(previous[key]||"")!==fields[key as keyof typeof fields]);
      const bibleChanged=String(previous.story_bible||"")!==fields.story_bible;
      await db().batch([...snapshotStatements(db(),id,"修改作品设定前"),db().prepare("UPDATE projects SET title=?,summary=?,story_bible=?,genre=?,style=?,book_outline=?,tags=?,updated_at=?,project_revision=CASE WHEN project_revision=? AND deleted_at IS NULL THEN project_revision+1 ELSE 0 END WHERE id=?")
        .bind(fields.title,fields.summary,fields.story_bible,fields.genre,fields.style,fields.book_outline,fields.tags,now(),expected,id),...(bibleChanged?[db().prepare("UPDATE chapters SET continuity_review=1 WHERE project_id=? AND deleted_at IS NULL AND body<>''").bind(id)]:[])]);
      if(contextChanged)await invalidateReferences(db(),id,"project",id);
      return Response.json({ok:true,projectRevision:expected+1});
    }
    if(action==="snapshotProject"&&projectId){
      if(!await activeProject(projectId))return fail("作品不存在",403);
      await db().batch(snapshotStatements(db(),projectId,str(data.reason||"手动备份",80)));
      return Response.json({ok:true});
    }
    if(action==="deleteProject"&&id){
      if(!await activeProject(id))return fail("作品不存在",403);
      await db().batch([projectGuard(id,data.expectedProjectRevision),orderGuard(id,data.expectedOrderRevision),...await withdrawalStatements(db(),id),db().prepare("UPDATE projects SET deleted_at=?,updated_at=? WHERE id=? AND deleted_at IS NULL").bind(now(),now(),id)]);
      return Response.json({ok:true});
    }
    if(action==="addChapter"&&projectId){
      if(!await activeProject(projectId))return fail("作品不存在或已删除",403);
      const newId=crypto.randomUUID();
      const count=await db().prepare("SELECT COALESCE(MAX(position),-1)+1 AS next FROM chapters WHERE project_id=? AND deleted_at IS NULL").bind(projectId).first<{next:number}>();
      await db().batch([orderGuard(projectId,data.expectedOrderRevision),db().prepare("INSERT INTO chapters (id,project_id,position,title,synopsis,body,outline_revision,updated_at,memory) VALUES (?,?,?,?,?,'',1,?,'')")
        .bind(newId,projectId,count?.next??0,str(data.title||"新章节",180),str(data.synopsis,15000),now())]);
      await invalidateReferences(db(),projectId,"order",projectId);
      return Response.json({id:newId});
    }
    if((action==="updateChapter"||action==="adoptChapter")&&id){
      const adopting=action==="adoptChapter",adoptionId=str(data.adoptionId,100),runId=str(data.runId,100);
      const inputHash=adopting?await fingerprint([projectId,id,data.expectedBodyRevision,data.expectedOutlineRevision,data.expectedProjectRevision,data.expectedOrderRevision,data.title,data.synopsis,data.body,data.memory,data.body_outline_revision,runId]):"";
      async function replay(){
        const previous=await db().prepare("SELECT * FROM draft_adoptions WHERE id=?").bind(adoptionId).first<Row>();
        if(!previous)return null;
        if(previous.input_hash!==inputHash||previous.project_id!==projectId||previous.chapter_id!==id)return fail("采用编号已用于另一草稿，不能重复使用",409);
        return Response.json({ok:true,bodyRevision:previous.body_revision,outlineRevision:previous.outline_revision,alreadyAdopted:true});
      }
      if(adopting){
        if(!adoptionId||!projectId)return fail("缺少草稿采用编号或作品");
        const previous=await replay();if(previous)return previous;
      }
      const row=await activeChapter(id);
      if(!row)return fail("章节不存在或已删除",403);
      if(adopting&&(row.project_id!==projectId||Number(data.expectedBodyRevision)!==Number(row.body_revision)||Number(data.expectedOutlineRevision)!==Number(row.outline_revision)))return fail("草稿所依据的章节版本已变化，请对比合并",409);
      if(data.body!==undefined&&Number(data.expectedBodyRevision)!==Number(row.body_revision))return fail("正文已在另一页面修改，请先复制当前草稿并刷新后合并",409);
      if((data.title!==undefined||data.synopsis!==undefined)&&Number(data.expectedOutlineRevision)!==Number(row.outline_revision))return fail("章纲已在另一页面修改，请刷新后合并",409);
      const title=str(data.title??row.title,180),synopsis=str(data.synopsis??row.synopsis,15000),body=str(data.body??row.body,300000);
      const changed=title!==row.title||synopsis!==row.synopsis;
      const revision=Number(row.outline_revision)+(changed?1:0);
      const bodyChanged=body!==row.body,bodyRevision=Number(row.body_revision)+(bodyChanged?1:0);
      const owner=String(row.project_id),time=now();
      const write=db().prepare("UPDATE chapters SET title=?,synopsis=?,body=?,memory=?,outline_revision=?,body_outline_revision=?,body_revision=?,memory_revision=?,updated_at=? WHERE id=? AND body_revision=? AND outline_revision=? AND deleted_at IS NULL AND EXISTS (SELECT 1 FROM projects p WHERE p.id=chapters.project_id AND p.deleted_at IS NULL)")
        .bind(title,synopsis,body,str(data.memory??row.memory,3000),revision,data.body_outline_revision===undefined?row.body_outline_revision:data.body_outline_revision===-1?revision:data.body_outline_revision,bodyRevision,data.memory!==undefined?bodyRevision:row.memory_revision,time,id,row.body_revision,row.outline_revision);
      const memoryWrite=data.memory!==undefined?db().prepare("INSERT INTO chapter_memories (chapter_id,project_id,body_revision,summary,facts,updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT(chapter_id) DO UPDATE SET body_revision=excluded.body_revision,summary=excluded.summary,facts='',updated_at=excluded.updated_at").bind(id,owner,bodyRevision,str(data.memory,3000),"",time):null;
      if(adopting){
        // The NOT NULL result is a transactional compare-and-swap guard. A
        // stale project, order, target, or reference aborts the entire batch.
        const guard=db().prepare("INSERT INTO draft_adoptions (id,project_id,chapter_id,input_hash,body_revision,outline_revision,created_at) VALUES (?,?,?,?,(SELECT ? FROM chapters c JOIN projects p ON p.id=c.project_id WHERE c.id=? AND p.id=? AND p.deleted_at IS NULL AND c.deleted_at IS NULL AND c.body_revision=? AND c.outline_revision=? AND p.project_revision=? AND p.order_revision=? AND (?='' OR EXISTS (SELECT 1 FROM reference_runs r WHERE r.id=? AND r.project_id=p.id AND r.chapter_id=c.id AND r.stale=0 AND r.adopted=0))),?,?)")
         .bind(adoptionId,projectId,id,inputHash,bodyRevision,id,projectId,row.body_revision,row.outline_revision,Number(data.expectedProjectRevision)||0,Number(data.expectedOrderRevision)||0,runId,runId,revision,time);
        const dependentTypes=[...(changed?["outline"]:[]),...(bodyChanged?["body","memory","legacyMemory"]:[]),...(data.memory!==undefined?["memory","legacyMemory"]:[])];
        const invalidation=(await Promise.all([...new Set(dependentTypes)].map(type=>referenceInvalidationStatements(db(),owner,type,id,runId)))).flat();
        try{
          await db().batch([guard,...snapshotStatements(db(),owner,"采用 AI 草稿前"),write,...(memoryWrite?[memoryWrite]:[]),...(runId?[db().prepare("UPDATE reference_runs SET adopted=1 WHERE id=? AND project_id=?").bind(runId,owner)]:[]),...(bodyChanged?[db().prepare("UPDATE consistency_checks SET stale=1 WHERE chapter_id=?").bind(id)]:[]),...invalidation]);
        }catch(e){
          const previous=await replay();if(previous)return previous;
          if(String(e).includes("draft_adoptions")||String(e).includes("NOT NULL"))return fail("草稿引用或作品版本已变化，请对比合并后重试",409);
          throw e;
        }
      }else{
        const saved=await write.run();if(!saved.meta.changes)return fail("章节已被其他操作修改，请刷新后合并",409);
        if(memoryWrite)await memoryWrite.run();
      }
      // Dependent records are invalidated after the committed adoption; its own
      // reference record describes the input baseline, not the replaced output.
      if(!adopting){
        if(changed)await invalidateReferences(db(),owner,"outline",id);
        if(bodyChanged){await invalidateReferences(db(),owner,"body",id);await invalidateReferences(db(),owner,"memory",id);await db().prepare("UPDATE consistency_checks SET stale=1 WHERE chapter_id=?").bind(id).run();}
        if(bodyChanged||data.memory!==undefined)await invalidateReferences(db(),owner,"legacyMemory",id);
        if(data.memory!==undefined)await invalidateReferences(db(),owner,"memory",id);
      }
      return Response.json({ok:true,outlineRevision:revision,bodyRevision});
    }
    if(action==="markReviewed"&&id){
      if(!await activeChapter(id))return fail("章节不存在",403);
      await db().prepare("UPDATE chapters SET continuity_review=0,updated_at=? WHERE id=?").bind(now(),id).run();
      return Response.json({ok:true});
    }
    if(action==="deleteChapter"&&id){
      const row=await activeChapter(id);if(!row)return fail("章节不存在",403);
      const owner=String(row.project_id);
      await db().batch([...snapshotStatements(db(),owner,"删除章节前"),orderGuard(owner,data.expectedOrderRevision),...await withdrawalStatements(db(),owner,id),db().prepare("UPDATE chapters SET deleted_at=?,updated_at=? WHERE id=? AND deleted_at IS NULL").bind(now(),now(),id),db().prepare("UPDATE chapters SET position=position-1 WHERE project_id=? AND deleted_at IS NULL AND position>?").bind(owner,row.position)]);
      await invalidateReferences(db(),String(row.project_id),"order",String(row.project_id));
      return Response.json({ok:true});
    }
    if(action==="reorder"&&projectId&&Array.isArray(data.ids)){
      if(!await activeProject(projectId))return fail("作品不存在",403);
      const rows=await db().prepare("SELECT id FROM chapters WHERE project_id=? AND deleted_at IS NULL").bind(projectId).all<{id:string}>();
      const ids=data.ids.filter((v):v is string=>typeof v==="string");
      if(ids.length!==rows.results.length||new Set(ids).size!==ids.length||ids.some(v=>!rows.results.some(r=>r.id===v)))return fail("章节列表已变化，请刷新重试",409);
      await db().batch([orderGuard(projectId,data.expectedOrderRevision),db().prepare("UPDATE chapters SET position=(SELECT CAST(key AS INTEGER) FROM json_each(?) WHERE value=chapters.id) WHERE project_id=? AND deleted_at IS NULL AND id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(ids),projectId,JSON.stringify(ids))]);
      await invalidateReferences(db(),projectId,"order",projectId);
      return Response.json({ok:true});
    }
    if((action==="previewOutlinePlan"||action==="applyOutlinePlan")&&projectId){
      let plan:Awaited<ReturnType<typeof outlinePlan>>;
      try{plan=await outlinePlan(db(),projectId,data.chapters,data.outlineBaselines,Number(data.expectedProjectRevision),Number(data.expectedOrderRevision),str(data.runId,100));}
      catch(e){return fail(e instanceof Error?e.message:"章纲预览失败",409);}
      if(action==="previewOutlinePlan")return Response.json({token:plan.token,changes:plan.changes,retained:plan.retained});
      if(data.token!==plan.token)return fail("章纲差异预览已经过期，请重新预览",409);
      const selected=Array.isArray(data.selectedIndices)?data.selectedIndices:[];
      if(!selected.length||selected.length>30||new Set(selected).size!==selected.length||selected.some(i=>!Number.isInteger(i)||Number(i)<0||Number(i)>=plan.changes.length))return fail("请选择有效的章纲变更");
      const changes=plan.changes.filter(c=>selected.includes(c.index)&&c.type!=="unchanged");
      if(!changes.length)return fail("所选章纲内容没有变更");
      const updates=changes.filter(c=>c.type==="update"),append=changes.filter(c=>c.type==="append"),time=now();
      const nextPosition=plan.rows.length?plan.rows.reduce((max,c)=>Math.max(max,c.position),-1)+1:0;
      const added=append.map((c,i)=>({id:crypto.randomUUID(),title:c.title,synopsis:c.synopsis,position:nextPosition+i}));
      // Only change the selected chapter outline; body, stable ID, memory
      // and independent public snapshot all survive.
      const changedIds=updates.map(c=>c.id!);
      const affected=changedOutlineReferences(db(),projectId,changedIds,plan.runId);
      const orderAffected=added.length?await referenceInvalidationStatements(db(),projectId,"order",projectId,plan.runId,[...plan.rows.map(c=>c.id),...added.map(c=>c.id)]):[];
      await db().batch([...snapshotStatements(db(),projectId,"选择采用章纲差异前"),outlinePlanGuard(db(),projectId,plan),
        ...updates.map(c=>db().prepare("UPDATE chapters SET title=?,synopsis=?,outline_revision=outline_revision+1,continuity_review=CASE WHEN body<>'' THEN 1 ELSE continuity_review END,updated_at=? WHERE id=? AND project_id=? AND deleted_at IS NULL").bind(c.title,c.synopsis,time,c.id,projectId)),
        ...added.map(c=>insertChapter(projectId,c,c.position)),...affected,...orderAffected,
        ...(plan.runId?[db().prepare("UPDATE reference_runs SET adopted=1 WHERE id=? AND project_id=?").bind(plan.runId,projectId)]:[])]);
      return Response.json({ok:true,id:updates[0]?.id||added[0]?.id,updated:updates.length,added:added.length,retained:plan.rows.length-updates.length});
    }
    if(action==="replaceOutline"&&projectId&&Array.isArray(data.chapters)){
      if(!await activeProject(projectId))return fail("作品不存在",403);
      const incoming=data.chapters.slice(0,100).map((c,i)=>({id:crypto.randomUUID(),title:cleanAIChapterTitle((c as Row).title),synopsis:str((c as Row).synopsis,15000),position:i}));
      if(!incoming.length)return fail("大纲不能为空");
      await db().batch([...snapshotStatements(db(),projectId,"重建全书大纲"),orderGuard(projectId,data.expectedOrderRevision),db().prepare("UPDATE chapters SET deleted_at=?,updated_at=? WHERE project_id=? AND deleted_at IS NULL").bind(now(),now(),projectId),...incoming.map(c=>insertChapter(projectId,c,c.position))]);
      await invalidateReferences(db(),projectId,"order",projectId);
      return Response.json({id:incoming[0].id});
    }
    if(action==="appendOutline"&&projectId&&Array.isArray(data.chapters)){
      if(!await activeProject(projectId))return fail("作品不存在",403);
      const count=await db().prepare("SELECT COALESCE(MAX(position),-1)+1 AS next FROM chapters WHERE project_id=? AND deleted_at IS NULL").bind(projectId).first<{next:number}>();
      const incoming=data.chapters.slice(0,100).map((c,i)=>({id:crypto.randomUUID(),title:cleanAIChapterTitle((c as Row).title),synopsis:str((c as Row).synopsis,15000),position:(count?.next??0)+i}));
      if(!incoming.length)return fail("没有可追加的章节");
      await db().batch([...snapshotStatements(db(),projectId,"追加大纲前"),orderGuard(projectId,data.expectedOrderRevision),...incoming.map(c=>insertChapter(projectId,c,c.position))]);
      await invalidateReferences(db(),projectId,"order",projectId);
      return Response.json({id:incoming[0].id});
    }
    if(action==="insertOutline"&&projectId&&Array.isArray(data.chapters)){
      if(!await activeProject(projectId))return fail("作品不存在",403);
      const rows=await db().prepare("SELECT id,position,body FROM chapters WHERE project_id=? AND deleted_at IS NULL ORDER BY position").bind(projectId).all<{id:string;position:number;body:string}>();
      const after=String(data.afterChapterId||"");
      const anchor=after?rows.results.findIndex(c=>c.id===after):-1;
      if(after&&anchor<0)return fail("插入位置已变化，请刷新后重试",409);
      const at=anchor+1;
      const incoming=data.chapters.slice(0,30).map((c,i)=>({id:crypto.randomUUID(),title:cleanAIChapterTitle((c as Row).title),synopsis:str((c as Row).synopsis,15000),position:at+i}));
      if(!incoming.length)return fail("没有可插入的章节");
      const neighbors=[rows.results[anchor],rows.results[at]].filter((c):c is {id:string;position:number;body:string}=>!!c&&!!c.body);
      await db().batch([
        ...snapshotStatements(db(),projectId,"插入大纲前"),orderGuard(projectId,data.expectedOrderRevision),
        db().prepare("UPDATE chapters SET position=(SELECT CAST(key AS INTEGER) + CASE WHEN CAST(key AS INTEGER)>=? THEN ? ELSE 0 END FROM json_each(?) WHERE value=chapters.id) WHERE project_id=? AND deleted_at IS NULL AND id IN (SELECT value FROM json_each(?))").bind(at,incoming.length,JSON.stringify(rows.results.map(c=>c.id)),projectId,JSON.stringify(rows.results.map(c=>c.id))),
        ...incoming.map(c=>insertChapter(projectId,c,c.position)),
        ...neighbors.map(c=>db().prepare("UPDATE chapters SET continuity_review=1 WHERE id=?").bind(c.id)),
      ]);
      await invalidateReferences(db(),projectId,"order",projectId);
      return Response.json({id:incoming[0].id});
    }
    if(action==="restoreSnapshot"&&id){
      const row=await db().prepare("SELECT s.* FROM project_snapshots s JOIN projects p ON p.id=s.project_id WHERE s.id=? AND p.deleted_at IS NULL").bind(id).first<Row>();
      if(!row)return fail("版本不存在",404);
      const payload=JSON.parse(String(row.payload)) as {format?:number;project:Row;chapters?:Row[];characters?:Row[];cards?:Row[]};
      const restoreProjectId=String(row.project_id);
      if(payload.format===2){
        await validateManifest(db(),id,restoreProjectId);
        const time=now();
        await db().batch([...snapshotStatements(db(),restoreProjectId,"恢复前备份"),projectGuard(restoreProjectId,data.expectedProjectRevision),orderGuard(restoreProjectId,data.expectedOrderRevision),
          db().prepare("UPDATE chapters SET deleted_at=?,updated_at=? WHERE project_id=? AND deleted_at IS NULL").bind(time,time,restoreProjectId),
          ...restoreManifestStatements(db(),id,restoreProjectId,time),
          db().prepare("UPDATE projects SET title=?,premise=?,summary=?,mainline=?,story_bible=?,important_notes=?,genre=?,style=?,book_outline=?,tags=?,updated_at=? WHERE id=?")
            .bind(str(payload.project.title,120),str(payload.project.premise,12000),str(payload.project.summary,8000),str(payload.project.mainline,10000),str(payload.project.story_bible,60000),str(payload.project.important_notes,6000),str(payload.project.genre,200),str(payload.project.style,8000),str(payload.project.book_outline,16000),str(payload.project.tags,1000),time,restoreProjectId),
          db().prepare("UPDATE reference_runs SET stale=1 WHERE project_id=?").bind(restoreProjectId),
          db().prepare("UPDATE consistency_checks SET stale=1 WHERE project_id=?").bind(restoreProjectId)]);
        return Response.json({id:restoreProjectId});
      }
      // Legacy JSON snapshots remain readable; they predate structured settings.
      await db().batch([...snapshotStatements(db(),restoreProjectId,"恢复前备份"),projectGuard(restoreProjectId,data.expectedProjectRevision),orderGuard(restoreProjectId,data.expectedOrderRevision),db().prepare("UPDATE chapters SET deleted_at=?,updated_at=? WHERE project_id=? AND deleted_at IS NULL").bind(now(),now(),restoreProjectId),
        ...(payload.chapters||[]).map((c,i)=>insertChapter(restoreProjectId,c,i)),
        db().prepare("UPDATE projects SET title=?,premise=?,summary=?,mainline=?,story_bible=?,important_notes=?,genre=?,style=?,book_outline=?,tags=?,updated_at=? WHERE id=?")
          .bind(str(payload.project.title,120),str(payload.project.premise,12000),str(payload.project.summary,8000),str(payload.project.mainline,10000),str(payload.project.story_bible===undefined?previousStoryBible(payload.project,payload.characters,payload.cards):payload.project.story_bible,60000),str(payload.project.important_notes,6000),str(payload.project.genre,200),str(payload.project.style,8000),str(payload.project.book_outline,16000),str(payload.project.tags,1000),now(),restoreProjectId),
        ...(payload.characters?[db().prepare("DELETE FROM characters WHERE project_id=?").bind(restoreProjectId),...payload.characters.map(c=>db().prepare("INSERT INTO characters (id,project_id,name,role,goal,traits,relationships,secret,arc,from_chapter,until_chapter,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)").bind(String(c.id),restoreProjectId,str(c.name,120),str(c.role,200),str(c.goal,2000),str(c.traits,2000),str(c.relationships,2000),str(c.secret,2000),str(c.arc,2000),c.from_chapter??null,c.until_chapter??null,now()))]:[]),
        ...(payload.cards?[db().prepare("DELETE FROM lore_cards WHERE project_id=?").bind(restoreProjectId),...payload.cards.map(c=>db().prepare("INSERT INTO lore_cards (id,project_id,category,content,from_chapter,until_chapter,done,updated_at) VALUES (?,?,?,?,?,?,?,?)").bind(String(c.id),restoreProjectId,str(c.category,40),str(c.content,2500),c.from_chapter??null,c.until_chapter??null,Number(c.done)||0,now()))]:[])]);
      await db().prepare("UPDATE reference_runs SET stale=1 WHERE project_id=?").bind(restoreProjectId).run();
      await db().prepare("UPDATE consistency_checks SET stale=1 WHERE project_id=?").bind(restoreProjectId).run();
      return Response.json({id:restoreProjectId});
    }
    if(action==="saveLoreCard"&&projectId){
      if(!await activeProject(projectId))return fail("作品不存在",403);
      const cardId=id||crypto.randomUUID(),category=str(data.category||"rule",40),content=str(data.content,2500);
      const from=data.from_chapter==null?null:Math.max(1,Math.floor(Number(data.from_chapter)||1));
      const until=data.until_chapter==null?null:Math.max(from||1,Math.floor(Number(data.until_chapter)||1));
      if(!content.trim())return fail("请填写设定内容");
      await db().prepare("INSERT INTO lore_cards (id,project_id,category,content,from_chapter,until_chapter,updated_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET category=excluded.category,content=excluded.content,from_chapter=excluded.from_chapter,until_chapter=excluded.until_chapter,updated_at=excluded.updated_at WHERE project_id=excluded.project_id")
        .bind(cardId,projectId,category,content,from,until,now()).run();
      return Response.json({id:cardId});
    }
    if(action==="saveCharacter"&&projectId){
      if(!await activeProject(projectId))return fail("作品不存在",403);
      const name=str(data.name,120).trim();if(!name)return fail("请填写人物姓名");
      const existing=id?await db().prepare("SELECT id FROM characters WHERE id=? AND project_id=?").bind(id,projectId).first():null;
      if(id&&!existing)return fail("人物设定不存在",404);
      const characterId=id||crypto.randomUUID();
      const from=data.from_chapter==null?null:Math.max(1,Math.floor(Number(data.from_chapter)||1));
      const until=data.until_chapter==null?null:Math.max(from||1,Math.floor(Number(data.until_chapter)||1));
      await db().batch([...snapshotStatements(db(),projectId,"修改人物设定前"),db().prepare("INSERT INTO characters (id,project_id,name,role,goal,traits,relationships,secret,arc,from_chapter,until_chapter,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,role=excluded.role,goal=excluded.goal,traits=excluded.traits,relationships=excluded.relationships,secret=excluded.secret,arc=excluded.arc,from_chapter=excluded.from_chapter,until_chapter=excluded.until_chapter,updated_at=excluded.updated_at WHERE project_id=excluded.project_id")
        .bind(characterId,projectId,name,str(data.role,200),str(data.goal,2000),str(data.traits,2000),str(data.relationships,2000),str(data.secret,2000),str(data.arc,2000),from,until,now()),
        db().prepare("UPDATE chapters SET continuity_review=1 WHERE project_id=? AND deleted_at IS NULL AND body<>'' AND (? IS NULL OR position+1>=?) AND (? IS NULL OR position+1<=?)").bind(projectId,from,from,until,until)]);
      return Response.json({id:characterId});
    }
    if(action==="deleteCharacter"&&id){
      const row=await db().prepare("SELECT c.project_id FROM characters c JOIN projects p ON p.id=c.project_id WHERE c.id=? AND p.deleted_at IS NULL").bind(id).first<{project_id:string}>();
      if(!row)return fail("人物设定不存在",404);
      await db().batch([...snapshotStatements(db(),row.project_id,"删除人物设定前"),db().prepare("DELETE FROM characters WHERE id=?").bind(id),db().prepare("UPDATE chapters SET continuity_review=1 WHERE project_id=? AND deleted_at IS NULL AND body<>''").bind(row.project_id)]);
      return Response.json({ok:true});
    }
    if(action==="convertCharacter"&&id){
      const row=await db().prepare("SELECT l.* FROM lore_cards l JOIN projects p ON p.id=l.project_id WHERE l.id=? AND l.category='character' AND p.deleted_at IS NULL").bind(id).first<Row>();
      if(!row)return fail("旧人物卡不存在",404);
      const projectId=String(row.project_id),characterId=crypto.randomUUID();
      await db().batch([...snapshotStatements(db(),projectId,"转换旧人物卡前"),db().prepare("INSERT INTO characters (id,project_id,name,traits,from_chapter,until_chapter,updated_at) VALUES (?,?,?,?,?,?,?)").bind(characterId,projectId,str(String(row.content).split(/[：:\n]/)[0]||"待命名人物",120),str(row.content,2000),row.from_chapter??null,row.until_chapter??null,now()),db().prepare("DELETE FROM lore_cards WHERE id=?").bind(id)]);
      return Response.json({id:characterId});
    }
    if(action==="deleteLoreCard"&&id){
      const row=await db().prepare("SELECT l.id FROM lore_cards l JOIN projects p ON p.id=l.project_id WHERE l.id=? AND p.deleted_at IS NULL").bind(id).first();
      if(!row)return fail("设定卡不存在",404);
      await db().prepare("DELETE FROM lore_cards WHERE id=?").bind(id).run();return Response.json({ok:true});
    }
    if(action==="markLoreCard"&&id){
      const row=await db().prepare("SELECT l.id FROM lore_cards l JOIN projects p ON p.id=l.project_id WHERE l.id=? AND p.deleted_at IS NULL").bind(id).first();
      if(!row)return fail("设定卡不存在",404);
      await db().prepare("UPDATE lore_cards SET done=?,updated_at=? WHERE id=?").bind(data.done?1:0,now(),id).run();
      return Response.json({ok:true});
    }
    if(action==="saveDraft"&&projectId){
      if(!await activeProject(projectId))return fail("作品不存在",403);
      const draftId=crypto.randomUUID(),content=String(data.content??"");
      if(new TextEncoder().encode(content).length>1500000)return fail("生成草稿过大，请分段保存；未截断原文",413);
      await db().prepare("INSERT INTO generation_drafts (id,project_id,kind,target_id,content,created_at) VALUES (?,?,?,?,?,?)")
        .bind(draftId,projectId,str(data.kind,40),data.targetId?str(data.targetId,100):null,content,now()).run();
      return Response.json({id:draftId});
    }
    return fail("未知操作");
  }catch(error){if(String(error).includes("positive_project_revision")||String(error).includes("positive_order_revision"))return fail("作品或目录已在另一页面修改，请刷新后合并",409);console.error("workspace write",error);return fail("保存失败，请保留当前内容并重试。",503);}
}

export async function GET(request:Request){const denied=await requireAdmin(request);return denied||privateResponse(await handleGET(request));}

export async function POST(request:Request){const denied=await requireAdmin(request);return denied||privateResponse(await handlePOST(request));}
