import {env} from "cloudflare:workers";
import {privateResponse,requireAdmin} from "../../../lib/admin-auth";
import {cancelTask,listTasks,quotaStatus,readTask,validTaskId} from "../../../lib/generation-tasks";
export const runtime="edge";
const fail=(error:string,status=400)=>privateResponse(Response.json({error},{status}));
async function projectExists(db:D1Database,id:string){
 return !!await db.prepare("SELECT id FROM projects WHERE id=? AND deleted_at IS NULL").bind(id).first();
}
export async function GET(request:Request){
 const denied=await requireAdmin(request);if(denied)return denied;
 try{
  const d=env.DB;if(!d)return fail("任务数据库暂不可用",503);
  const params=new URL(request.url).searchParams,projectId=params.get("projectId")||"";
  if(!await projectExists(d,projectId))return fail("作品不存在",404);
  const id=params.get("id");
  if(id){if(!validTaskId(id))return fail("无效任务");const task=await readTask(d,projectId,id);if(!task)return fail("任务不存在",404);return privateResponse(Response.json({task}));}
  const [tasks,quota]=await Promise.all([listTasks(d,projectId),quotaStatus(d)]);
  return privateResponse(Response.json({tasks,quota}));
 }catch{return fail("暂时无法读取生成任务",503);}
}
export async function POST(request:Request){
 const denied=await requireAdmin(request);if(denied)return denied;
 try{
  const d=env.DB;if(!d)return fail("任务数据库暂不可用",503);
  const data=await request.json() as {projectId?:string;id?:string;action?:string};
  if(!data.projectId||!await projectExists(d,data.projectId))return fail("作品不存在",404);
  if(!validTaskId(data.id)||data.action!=="cancel")return fail("无效任务操作");
  if(!await readTask(d,data.projectId,data.id))return fail("任务不存在",404);
  await cancelTask(d,data.projectId,data.id);
  return privateResponse(Response.json({ok:true}));
 }catch{return fail("暂时无法取消生成任务",503);}
}
