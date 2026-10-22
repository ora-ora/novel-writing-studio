import {env} from "cloudflare:workers";
import {adminConfigured,authenticated,loginCookie,logoutCookie,passwordMatches,privateResponse,sameOrigin} from "../../../lib/admin-auth";
import {fingerprint} from "../../../lib/longform";
export const runtime="edge";
export async function GET(request:Request){return privateResponse(Response.json({configured:adminConfigured(),authenticated:await authenticated(request)}));}
export async function POST(request:Request){
 if(!sameOrigin(request)||!request.headers.get("Content-Type")?.includes("application/json"))return privateResponse(Response.json({error:"请求来源无效"},{status:403}));
 try{
  const input=await request.json() as {action?:string;password?:string};
  if(input.action==="logout")return privateResponse(Response.json({ok:true},{headers:{"Set-Cookie":logoutCookie()}}));
  if(!adminConfigured()||!env.DB)return privateResponse(Response.json({error:"请先在 Cloudflare 配置至少 12 位的 ADMIN_PASSWORD，或通过 GitHub Secret 同步。"},{status:503}));
  const bucket=Math.floor(Date.now()/600000),identity=await fingerprint(request.headers.get("CF-Connecting-IP")||"unknown");
  await env.DB.prepare("DELETE FROM admin_attempts WHERE bucket<?").bind(bucket-2).run();
  await env.DB.prepare("INSERT INTO admin_attempts (identity,bucket,attempts) VALUES (?,?,1) ON CONFLICT(identity,bucket) DO UPDATE SET attempts=attempts+1").bind(identity,bucket).run();
  const row=await env.DB.prepare("SELECT attempts FROM admin_attempts WHERE identity=? AND bucket=?").bind(identity,bucket).first<{attempts:number}>();
  if((row?.attempts||0)>8)return privateResponse(Response.json({error:"尝试次数较多，请稍后重试"},{status:429,headers:{"Retry-After":"600"}}));
  if(typeof input.password!=="string"||input.password.length>256||!await passwordMatches(input.password))return privateResponse(Response.json({error:"管理口令不正确"},{status:401}));
  await env.DB.prepare("DELETE FROM admin_attempts WHERE identity=?").bind(identity).run();
  return privateResponse(Response.json({ok:true},{headers:{"Set-Cookie":await loginCookie()}}));
 }catch{return privateResponse(Response.json({error:"暂时无法验证口令，请稍后重试"},{status:503}));}
}
