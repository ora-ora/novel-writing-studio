import {env} from "cloudflare:workers";
import {requireAdmin,privateResponse} from "../../../lib/admin-auth";
import {snapshotStatements,validateManifest} from "../../../lib/project-snapshots";
import {manifestDigest,chapterDigest,ExportManifest,ExportChapter,ExportProject,ExportRow} from "../../../lib/export-manifest";
import {mergeCreativeStyle} from "../../../lib/creative-style";
export const runtime="edge";
const fail=(error:string,status=400)=>privateResponse(Response.json({error},{status}));
async function active(d:D1Database,projectId:string){return d.prepare("SELECT id FROM projects WHERE id=? AND deleted_at IS NULL").bind(projectId).first();}
async function snapshot(d:D1Database,projectId:string,snapshotId:string){
 const row=await d.prepare("SELECT id,payload,created_at FROM project_snapshots WHERE id=? AND project_id=?").bind(snapshotId,projectId).first<{id:string;payload:string;created_at:string}>();
 if(!row)return null;
 const record=JSON.parse(row.payload) as {format?:number;project?:Record<string,unknown>};
 if(record.format!==2||!record.project||record.project.id!==projectId)return null;
 return {row,project:record.project};
}
const chaptersSQL="SELECT i.item_id AS id,CAST(json_extract(i.payload,'$.position') AS INTEGER) AS position,r.body_revision,r.outline_revision,LENGTH(CAST(r.body AS BLOB)) AS body_bytes,LENGTH(CAST(r.title AS BLOB))+LENGTH(CAST(r.synopsis AS BLOB)) AS outline_bytes";
const joinSQL=" FROM project_snapshot_items i JOIN chapter_revision_contents r ON r.chapter_id=i.item_id AND r.body_revision=json_extract(i.payload,'$.body_revision') AND r.outline_revision=json_extract(i.payload,'$.outline_revision') AND r.project_id=? WHERE i.snapshot_id=? AND i.kind='chapter'";
async function manifest(d:D1Database,projectId:string,snapshotId:string):Promise<ExportManifest|null>{
 const record=await snapshot(d,projectId,snapshotId);if(!record)return null;
 await validateManifest(d,snapshotId,projectId);
 const rows=(await d.prepare(chaptersSQL+joinSQL+" ORDER BY position,id").bind(projectId,snapshotId).all<ExportChapter>()).results;
 const p=record.project;
 const project:ExportProject={id:projectId,title:String(p.title||""),summary:String(p.summary||""),book_outline:String(p.book_outline||""),style:mergeCreativeStyle(p.genre,p.style),story_bible:String(p.story_bible||""),project_revision:Number(p.project_revision),order_revision:Number(p.order_revision)};
 const clean={snapshotId,createdAt:record.row.created_at,project,chapters:rows,chapterCount:rows.length};
 return {...clean,manifestHash:await manifestDigest(clean)};
}
export async function POST(request:Request){
 const denied=await requireAdmin(request);if(denied)return denied;
 try{
  const d=env.DB;if(!d)return fail("数据库暂不可用",503);
  const data=await request.json() as {projectId?:string};const projectId=data.projectId||"";
  if(!await active(d,projectId))return fail("作品不存在或已删除",404);
  // A single D1 transaction captures project metadata and every chapter
  // identity/revision, including its immutable content. Later edits cannot
  // change any row in this manifest.
  const id=crypto.randomUUID();await d.batch(snapshotStatements(d,projectId,"固定版本导出",id));
  const result=await manifest(d,projectId,id);if(!result)return fail("无法创建固定版本",409);
  return privateResponse(Response.json({manifest:result}));
 }catch{return fail("固定版本导出准备失败，请重试",503);}
}
export async function GET(request:Request){
 const denied=await requireAdmin(request);if(denied)return denied;
 try{
  const d=env.DB;if(!d)return fail("数据库暂不可用",503);
  const params=new URL(request.url).searchParams,projectId=params.get("projectId")||"",snapshotId=params.get("snapshotId")||"";
  if(!await active(d,projectId)||!await snapshot(d,projectId,snapshotId))return fail("固定版本不存在",404);
  const ids=params.get("ids")?.split(",").filter(Boolean);
  if(!ids){const result=await manifest(d,projectId,snapshotId);return privateResponse(Response.json({manifest:result}));}
  if(ids.length<1||ids.length>3||new Set(ids).size!==ids.length||ids.some(id=>id.length>100))return fail("导出章节请求无效");
  const rows=(await d.prepare(chaptersSQL+",r.title,r.synopsis,r.body"+joinSQL+" AND i.item_id IN (SELECT value FROM json_each(?))").bind(projectId,snapshotId,JSON.stringify(ids)).all<Omit<ExportRow,"hash">>()).results;
  if(rows.length!==ids.length)return fail("固定版本章节不完整，请停止导出",409);
  const byId=new Map(rows.map(row=>[row.id,row]));
  const chapters=await Promise.all(ids.map(async id=>{const row=byId.get(id)!;return {...row,hash:await chapterDigest(row)};}));
  return privateResponse(Response.json({chapters}));
 }catch{return fail("固定版本读取失败，请重试",503);}
}
