import {captureCurrentRelease,captureReleaseStatements,listReleases,rollbackPlan,publicRollbackPreview,rollbackStatements} from "../../../lib/publication-releases";
import {env} from "cloudflare:workers";
import {privateResponse,requireAdmin} from "../../../lib/admin-auth";
import {eventChapterStatement,chapterHash,normalizeTags,publicationPlan,PublicationChapter,PublicationProfile,SourceChapter,validateCover,withdrawPublication} from "../../../lib/publication";
export const runtime="edge";
const fail=(error:string,status=400)=>privateResponse(Response.json({error},{status}));
const cut=(value:unknown,max:number)=>String(value??"").slice(0,max);
export async function GET(request:Request){
 const denied=await requireAdmin(request);if(denied)return denied;
 try{
  const projectId=new URL(request.url).searchParams.get("projectId")||"",d=env.DB!;
  const project=await d.prepare("SELECT title FROM projects WHERE id=? AND deleted_at IS NULL").bind(projectId).first<{title:string}>();if(!project)return fail("作品不存在",404);
  const [profile,book,published,sources,history,releases]=await Promise.all([
   d.prepare("SELECT * FROM publication_profiles WHERE project_id=?").bind(projectId).first<PublicationProfile>(),
   d.prepare("SELECT project_id,title,author,intro,tags,status,visible,revision,published_at,updated_at FROM published_books WHERE project_id=?").bind(projectId).first(),
   d.prepare("SELECT project_id,chapter_id,title,position,source_hash,revision,visible,published_at,updated_at FROM published_chapters WHERE project_id=? ORDER BY position,chapter_id").bind(projectId).all<PublicationChapter>(),
   d.prepare("SELECT c.id,c.title,c.position,LENGTH(c.body) AS words,LENGTH(TRIM(c.body))>0 AS hasBody,c.continuity_review AS review,COALESCE(p.visible,0) AS published,CASE WHEN p.visible=1 AND (p.title<>c.title OR p.body<>c.body) THEN 1 ELSE 0 END AS changed FROM chapters c LEFT JOIN published_chapters p ON p.project_id=c.project_id AND p.chapter_id=c.id WHERE c.project_id=? AND c.deleted_at IS NULL ORDER BY c.position,c.id").bind(projectId).all(),
   d.prepare("SELECT id,revision,event,created_at FROM publication_events WHERE project_id=? ORDER BY revision DESC LIMIT 50").bind(projectId).all(),
   listReleases(d,projectId)
  ]);
  const chapters=sources.results;
  return privateResponse(Response.json({profile:profile||{project_id:projectId,title:project.title,author:"",intro:"",tags:"",status:"ongoing",cover:"",revision:0},book,chapters,published:published.results,history:history.results,releases}));
 }catch{return fail("发布信息暂时无法读取",503);}
}
export async function POST(request:Request){
 const denied=await requireAdmin(request);if(denied)return denied;
 try{
  const data=await request.json() as Record<string,unknown>,projectId=cut(data.projectId,100),d=env.DB!;
  if(!await d.prepare("SELECT id FROM projects WHERE id=? AND deleted_at IS NULL").bind(projectId).first())return fail("作品不存在",404);
  if(data.action==="saveProfile"){
   const old=await d.prepare("SELECT revision FROM publication_profiles WHERE project_id=?").bind(projectId).first<{revision:number}>();
   if(Number(data.revision)!==(old?.revision||0))return fail("公开信息已在其他页面修改，请刷新",409);
   const title=cut(data.title,120).trim(),author=cut(data.author,80).trim()||"佚名",intro=cut(data.intro,4000).trim(),cover=cut(data.cover,190000);
   if(!title)return fail("请填写对外书名");
   if(!validateCover(cover))return fail("封面仅支持压缩后的 PNG、JPEG、WebP 图片，大小不超过约 128 KB");
   const revision=(old?.revision||0)+1;
   const result=await d.prepare("INSERT INTO publication_profiles (project_id,title,author,intro,tags,status,cover,revision,updated_at) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(project_id) DO UPDATE SET title=excluded.title,author=excluded.author,intro=excluded.intro,tags=excluded.tags,status=excluded.status,cover=excluded.cover,revision=excluded.revision,updated_at=excluded.updated_at WHERE publication_profiles.revision=?").bind(projectId,title,author,intro,normalizeTags(data.tags),data.status==="completed"?"completed":"ongoing",cover,revision,new Date().toISOString(),old?.revision||0).run();
   if(!result.meta.changes)return fail("公开信息已变化，请刷新",409);
   return privateResponse(Response.json({ok:true,revision}));
  }
  if(data.action==="captureRelease"){
   const revision=await captureCurrentRelease(d,projectId);
   return privateResponse(Response.json({ok:true,revision}));
  }
  if(data.action==="previewRollback"||data.action==="rollback"){
   const plan=await rollbackPlan(d,projectId,Number(data.targetRevision));
   if(data.action==="previewRollback")return privateResponse(Response.json(publicRollbackPreview(plan)));
   if(data.token!==plan.token)return fail("公开版本或恢复依据已变化，请重新预览",409);
   if(plan.removedPrivate.length&&data.confirmRemoved!==true)return fail("目标版本会重新公开已从创作稿移除的章节，请明确确认",409);
   const next=rollbackStatements(d,projectId,plan);await d.batch(next.statements);
   return privateResponse(Response.json({ok:true,revision:next.revision,url:"/novels/"+encodeURIComponent(projectId)}));
  }
  if(data.action==="withdraw"||data.action==="unpublishChapter"){
   await withdrawPublication(d,projectId,data.action==="unpublishChapter"?cut(data.chapterId,100):undefined);
   return privateResponse(Response.json({ok:true}));
  }
  if(data.action==="preview"||data.action==="publish"){
   if(!Array.isArray(data.ids))return fail("请选择发布章节");
   const plan=await publicationPlan(d,projectId,data.ids.map(String),data.syncOrder===true);
   if(data.action==="preview")return privateResponse(Response.json({token:plan.token,profile:{...plan.profile,cover:undefined,hasCover:!!plan.profile.cover},changes:plan.changes,order:plan.orderTitles,wasVisible:!!plan.book?.visible,counts:{added:plan.changes.filter(c=>c.type==="new").length,updated:plan.changes.filter(c=>c.type==="update").length,unchanged:plan.changes.filter(c=>c.type==="unchanged").length}}));
   if(data.token!==plan.token)return fail("创作稿或公开信息已变化，请重新预览后发布",409);
   const time=new Date().toISOString(),revision=Number(plan.book?.revision||0)+1,p=plan.profile,eventId=projectId+":"+revision;
   const statements=[
    ...(plan.book?[...captureReleaseStatements(d,projectId,Number(plan.book.revision),time)]:[]),
    d.prepare("INSERT INTO publication_events (id,project_id,revision,event,payload,created_at) VALUES (?,?,?,?,?,?)").bind(eventId,projectId,revision,"publish",JSON.stringify({format:2,before:plan.book,beforeChapterIds:plan.published.filter(c=>plan.chosen.some(s=>s.id===c.chapter_id)).map(c=>c.chapter_id),afterProfile:p,afterChapterIds:plan.chosen.map(c=>c.id),order:plan.order}),time),
    d.prepare("INSERT INTO published_books (project_id,title,author,intro,tags,status,cover,visible,revision,published_at,updated_at) VALUES (?,?,?,?,?,?,?,1,?,?,?) ON CONFLICT(project_id) DO UPDATE SET title=excluded.title,author=excluded.author,intro=excluded.intro,tags=excluded.tags,status=excluded.status,cover=excluded.cover,visible=1,revision=excluded.revision,updated_at=excluded.updated_at").bind(projectId,p.title,p.author,p.intro,p.tags,p.status,p.cover,revision,time,time)
   ];
   for(const c of plan.chosen){
    const previous=plan.published.find(ch=>ch.chapter_id===c.id);
    if(previous)statements.push(eventChapterStatement(d,eventId,"before",c.id,previous.title,previous.body,previous));
    statements.push(eventChapterStatement(d,eventId,"after",c.id,c.title,c.body,{position:plan.order.indexOf(c.id),revision:(previous?.revision||0)+1,source_hash:plan.changes.find(ch=>ch.id===c.id)!.hash}));
    statements.push(d.prepare("INSERT INTO published_chapters (project_id,chapter_id,title,body,position,source_hash,revision,visible,published_at,updated_at) VALUES (?,?,?,?,?,?,?,1,?,?) ON CONFLICT(project_id,chapter_id) DO UPDATE SET title=excluded.title,body=excluded.body,position=excluded.position,source_hash=excluded.source_hash,revision=excluded.revision,visible=1,updated_at=excluded.updated_at").bind(projectId,c.id,c.title,c.body,plan.order.indexOf(c.id),plan.changes.find(ch=>ch.id===c.id)!.hash,(previous?.revision||0)+1,time,time));
   }
   statements.push(d.prepare("UPDATE published_chapters SET position=(SELECT CAST(key AS INTEGER) FROM json_each(?) WHERE value=published_chapters.chapter_id) WHERE project_id=? AND chapter_id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(plan.order),projectId,JSON.stringify(plan.order)));
   statements.push(...captureReleaseStatements(d,projectId,revision,time));
   await d.batch(statements);
   return privateResponse(Response.json({ok:true,revision,url:"/novels/"+encodeURIComponent(projectId)}));
  }
  return fail("未知发布操作");
 }catch(e){const message=e instanceof Error?e.message:"发布失败";return fail(message.includes("UNIQUE")?"另一页面刚更新了发布版本，请重新预览":message,message.includes("UNIQUE")?409:400);}
}
