import {captureReleaseStatements} from "./publication-releases";
import {fingerprint} from "./longform";
export type PublicationProfile={project_id:string;title:string;author:string;intro:string;tags:string;status:string;cover:string;revision:number;updated_at:string};
export type PublicationChapter={project_id:string;chapter_id:string;title:string;body:string;position:number;source_hash:string;revision:number;visible:number;published_at:string;updated_at:string};
export type SourceChapter={id:string;title:string;body:string;position:number;body_revision:number;outline_revision:number;continuity_review:number};
export const normalizeTags=(value:unknown)=>Array.from(new Set(String(value||"").split(/[,，]/).map(t=>t.trim().slice(0,24)).filter(Boolean))).slice(0,12).join(",");
export function validateCover(cover:string){
 if(!cover)return true;
 const match=cover.match(/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+=*)$/);
 if(!match||cover.length>185000)return false;
 try{
  const bytes=atob(match[2]);
  return match[1]==="png"?bytes.startsWith("\x89PNG\r\n\x1a\n"):match[1]==="jpeg"?bytes.charCodeAt(0)===255&&bytes.charCodeAt(1)===216&&bytes.charCodeAt(2)===255:bytes.startsWith("RIFF")&&bytes.slice(8,12)==="WEBP";
 }catch{return false;}
}
export const chapterHash=(chapter:Pick<SourceChapter,"title"|"body">)=>fingerprint([chapter.title,chapter.body]);
export function publicationOrder(current:string[],source:string[],selected:string[],sync:boolean){
 const visible=new Set([...current,...selected]);
 if(sync)return [...source.filter(id=>visible.has(id)),...current.filter(id=>!source.includes(id))];
 const order=[...current];
 for(const id of source.filter(id=>selected.includes(id)&&!order.includes(id))){
  const at=source.indexOf(id),previous=source.slice(0,at).reverse().find(key=>order.includes(key)),next=source.slice(at+1).find(key=>order.includes(key));
  if(previous)order.splice(order.indexOf(previous)+1,0,id);
  else if(next)order.splice(order.indexOf(next),0,id);
  else order.push(id);
 }
 return order;
}
export async function publicationPlan(database:D1Database,projectId:string,selected:string[],syncOrder:boolean){
 if(selected.length>50||new Set(selected).size!==selected.length)throw new Error("每次最多发布 50 章，且不能重复选择");
 const source=(await database.prepare("SELECT id,title,position FROM chapters WHERE project_id=? AND deleted_at IS NULL ORDER BY position,id").bind(projectId).all<SourceChapter>()).results;
 const selectedRows=selected.length?(await database.prepare("SELECT id,title,body,position,body_revision,outline_revision,continuity_review FROM chapters WHERE project_id=? AND deleted_at IS NULL AND id IN (SELECT value FROM json_each(?))").bind(projectId,JSON.stringify(selected)).all<SourceChapter>()).results:[];
 const profile=await database.prepare("SELECT * FROM publication_profiles WHERE project_id=?").bind(projectId).first<PublicationProfile>();
 if(!profile?.title.trim()||!profile.intro.trim())throw new Error("请先保存对外书名和公开简介");
 const book=await database.prepare("SELECT * FROM published_books WHERE project_id=?").bind(projectId).first<Record<string,unknown>>();
 const published=(await database.prepare("SELECT project_id,chapter_id,title,position,source_hash,revision,visible,published_at,updated_at,CASE WHEN chapter_id IN (SELECT value FROM json_each(?)) THEN body ELSE '' END AS body FROM published_chapters WHERE project_id=? ORDER BY position,chapter_id").bind(JSON.stringify(selected),projectId).all<PublicationChapter>()).results;
 const chosen=selected.map(id=>{const row=selectedRows.find(c=>c.id===id);if(!row)throw new Error("所选创作章节已变化，请刷新");if(!row.body.trim())throw new Error("空白正文不能发布："+row.title);return row;});
 const live=published.filter(c=>c.visible),order=publicationOrder(live.map(c=>c.chapter_id),source.map(c=>c.id),selected,syncOrder);
 if(!order.length)throw new Error("首次发布至少需要一章非空正文");
 const changes=await Promise.all(chosen.map(async chapter=>{
  const existing=published.find(c=>c.chapter_id===chapter.id),hash=await chapterHash(chapter);
  return {id:chapter.id,title:chapter.title,words:chapter.body.length,hash,type:!existing?.visible?"new":existing.source_hash!==hash?"update":"unchanged",warning:chapter.continuity_review?"有待复核的一致性提醒":null,excerpt:chapter.body.slice(0,600)};
 }));
 const token=await fingerprint({projectId,profileRevision:profile.revision,bookRevision:book?.revision||0,changes:changes.map(c=>[c.id,c.hash]),order,syncOrder});
 return {token,profile,book,published,chosen,changes,order,orderTitles:order.map(id=>({id,title:chosen.find(c=>c.id===id)?.title||published.find(c=>c.chapter_id===id)?.title||"未命名章节"})),syncOrder};
}
export function eventChapterStatement(database:D1Database,eventId:string,side:"before"|"after",chapterId:string,title:string,body:string,metadata:Record<string,unknown>={}){
 const {body:_ignored,...small}=metadata;
 return database.prepare("INSERT INTO publication_event_chapters (event_id,chapter_id,side,title,body,metadata) VALUES (?,?,?,?,?,?)").bind(eventId,chapterId,side,title,body,JSON.stringify(small));
}
export async function withdrawalStatements(database:D1Database,projectId:string,chapterId?:string){
 const book=await database.prepare("SELECT * FROM published_books WHERE project_id=?").bind(projectId).first<Record<string,unknown>>();
 if(!book)return [];
 const revision=Number(book.revision)+1,createdAt=new Date().toISOString();
 const chapter=chapterId?await database.prepare("SELECT * FROM published_chapters WHERE project_id=? AND chapter_id=?").bind(projectId,chapterId).first():null;
 const eventId=projectId+":"+revision;
 const statements=[
  ...captureReleaseStatements(database,projectId,Number(book.revision),createdAt),
  database.prepare("INSERT INTO publication_events (id,project_id,revision,event,payload,created_at) VALUES (?,?,?,?,?,?)").bind(eventId,projectId,revision,chapterId?"unpublish_chapter":"withdraw_book",JSON.stringify({format:2,book,chapterId:chapterId||null}),createdAt),
  database.prepare("UPDATE published_books SET revision=?,updated_at=?,visible=? WHERE project_id=?").bind(revision,createdAt,chapterId?book.visible:0,projectId)
 ];
 if(chapterId&&chapter)statements.push(eventChapterStatement(database,eventId,"before",chapterId,String(chapter.title),String(chapter.body),chapter as Record<string,unknown>));
 if(chapterId)statements.push(database.prepare("UPDATE published_chapters SET visible=0,updated_at=? WHERE project_id=? AND chapter_id=?").bind(createdAt,projectId,chapterId));
 statements.push(...captureReleaseStatements(database,projectId,revision,createdAt));
 return statements;
}
export async function withdrawPublication(database:D1Database,projectId:string,chapterId?:string){const statements=await withdrawalStatements(database,projectId,chapterId);if(statements.length)await database.batch(statements);}
