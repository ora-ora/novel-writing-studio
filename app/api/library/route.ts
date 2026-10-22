import {env} from "cloudflare:workers";
export const runtime="edge";
const headers={"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"};
const reply=(data:unknown,status=200)=>Response.json(data,{status,headers});
const columns="b.project_id AS id,b.title,b.author,b.intro,b.tags,b.status,b.revision,b.published_at,b.updated_at,CASE WHEN b.cover<>'' THEN 1 ELSE 0 END AS has_cover,(SELECT COUNT(*) FROM published_chapters c WHERE c.project_id=b.project_id AND c.visible=1) AS chapter_count,(SELECT COALESCE(SUM(LENGTH(c.body)),0) FROM published_chapters c WHERE c.project_id=b.project_id AND c.visible=1) AS words";
const visible="b.visible=1 AND p.deleted_at IS NULL AND EXISTS (SELECT 1 FROM published_chapters ch WHERE ch.project_id=b.project_id AND ch.visible=1)";
async function book(id:string){return env.DB!.prepare("SELECT "+columns+" FROM published_books b JOIN projects p ON p.id=b.project_id WHERE "+visible+" AND b.project_id=?").bind(id).first<Record<string,unknown>>();}
export async function GET(request:Request){
 try{
  if(!env.DB)return reply({error:"书库暂时无法读取"},503);
  const params=new URL(request.url).searchParams,view=params.get("view")||"list",id=(params.get("id")||"").slice(0,100),d=env.DB;
  if(view==="list"){
   const q=(params.get("q")||"").trim().slice(0,120).replace(/[\\%_]/g,"\\$&"),tag=(params.get("tag")||"").slice(0,24),status=params.get("status")||"";
   const page=Math.min(100000,Math.max(1,Math.floor(Number(params.get("page"))||1))),size=12;
   const clauses=[visible],args:(string|number)[]=[];
   if(q){clauses.push("(b.title LIKE ? ESCAPE '\\' OR b.author LIKE ? ESCAPE '\\')");args.push("%"+q+"%","%"+q+"%");}
   if(tag){clauses.push("instr(','||b.tags||',',','||?||',')>0");args.push(tag);}
   if(status==="ongoing"||status==="completed"){clauses.push("b.status=?");args.push(status);}
   const where=clauses.join(" AND ");
   const [books,total,tags]=await Promise.all([
    d.prepare("SELECT "+columns+" FROM published_books b JOIN projects p ON p.id=b.project_id WHERE "+where+" ORDER BY b.updated_at DESC,b.project_id LIMIT ? OFFSET ?").bind(...args,size,(page-1)*size).all(),
    d.prepare("SELECT COUNT(*) AS total FROM published_books b JOIN projects p ON p.id=b.project_id WHERE "+where).bind(...args).first<{total:number}>(),
    d.prepare("SELECT b.tags FROM published_books b JOIN projects p ON p.id=b.project_id WHERE "+visible).all<{tags:string}>()
   ]);
   return reply({books:books.results,total:total?.total||0,page,size,tags:Array.from(new Set(tags.results.flatMap(row=>row.tags.split(",").filter(Boolean)))).sort()});
  }
  const current=await book(id);if(!current)return reply({error:"作品暂不可读，可能尚未发布或已下架"},404);
  if(view==="availability"){
   const row=await d.prepare("SELECT revision FROM published_chapters WHERE project_id=? AND chapter_id=? AND visible=1").bind(id,(params.get("chapterId")||"").slice(0,100)).first<{revision:number}>();
   return row?reply({bookRevision:current.revision,chapterRevision:row.revision}):reply({error:"本章暂不可读"},404);
  }
  if(view==="book"){
   const chapters=await d.prepare("SELECT chapter_id AS id,title,position,revision,LENGTH(body) AS words,published_at,updated_at FROM published_chapters WHERE project_id=? AND visible=1 ORDER BY position,chapter_id").bind(id).all();
   return reply({book:current,chapters:chapters.results});
  }
  if(view==="chapter"){
   const chapterId=(params.get("chapterId")||"").slice(0,100);
   const chapter=await d.prepare("SELECT chapter_id AS id,title,body,position,revision,published_at,updated_at FROM published_chapters WHERE project_id=? AND chapter_id=? AND visible=1").bind(id,chapterId).first<{id:string;title:string;body:string;position:number;revision:number}>();
   if(!chapter)return reply({error:"本章暂不可读，可能已取消发布"},404);
   const [previous,next]=await Promise.all([
    d.prepare("SELECT chapter_id AS id,title FROM published_chapters WHERE project_id=? AND visible=1 AND position<? ORDER BY position DESC,chapter_id DESC LIMIT 1").bind(id,chapter.position).first(),
    d.prepare("SELECT chapter_id AS id,title FROM published_chapters WHERE project_id=? AND visible=1 AND position>? ORDER BY position,chapter_id LIMIT 1").bind(id,chapter.position).first()
   ]);
   const ordinal=await d.prepare("SELECT COUNT(*) AS n FROM published_chapters WHERE project_id=? AND visible=1 AND position<=?").bind(id,chapter.position).first<{n:number}>();
   return reply({book:current,chapter:{...chapter,number:ordinal?.n||1},previous,next});
  }
  if(view==="cover"){
   const row=await d.prepare("SELECT cover FROM published_books WHERE project_id=? AND visible=1").bind(id).first<{cover:string}>();
   const match=row?.cover.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+=*)$/);
   if(!match)return reply({error:"没有封面"},404);
   const body=Uint8Array.from(atob(match[2]),c=>c.charCodeAt(0));
   return new Response(body,{headers:{...headers,"Content-Type":match[1],"Cross-Origin-Resource-Policy":"same-origin"}});
  }
  return reply({error:"未知阅读请求"},400);
 }catch{return reply({error:"书库暂时无法读取，请稍后重试"},503);}
}
