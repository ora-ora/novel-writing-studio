import { env } from "cloudflare:workers";
const name="__Host-novel-admin";
const encode=(bytes:Uint8Array)=>btoa(String.fromCharCode(...bytes)).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
const decode=(value:string)=>Uint8Array.from(atob(value.replace(/-/g,"+").replace(/_/g,"/")),c=>c.charCodeAt(0));
const bytes=(value:string)=>new TextEncoder().encode(value);
export function adminConfigured(){return !!env.ADMIN_PASSWORD&&env.ADMIN_PASSWORD.length>=12&&env.ADMIN_PASSWORD.length<=256;}
async function key(){return crypto.subtle.importKey("raw",bytes("novel-admin-v1:"+env.ADMIN_PASSWORD),{name:"HMAC",hash:"SHA-256"},false,["sign","verify"]);}
export function privateResponse(response:Response){
 const headers=new Headers(response.headers);headers.set("Cache-Control","private, no-store");headers.set("Vary","Cookie");
 return new Response(response.body,{status:response.status,statusText:response.statusText,headers});
}
export function sameOrigin(request:Request){
 const origin=request.headers.get("Origin");
 return (!origin||origin===new URL(request.url).origin)&&request.headers.get("Sec-Fetch-Site")!=="cross-site";
}
export async function authenticated(request:Request){
 if(!adminConfigured())return false;
 try{
  const token=request.headers.get("Cookie")?.split(";").map(c=>c.trim()).find(c=>c.startsWith(name+"="))?.slice(name.length+1);
  if(!token||token.length>1000)return false;
  const [payload,signature]=token.split(".");
  if(!payload||!signature||!await crypto.subtle.verify("HMAC",await key(),decode(signature),bytes(payload)))return false;
  const data=JSON.parse(new TextDecoder().decode(decode(payload))) as {expires?:number};
  return typeof data.expires==="number"&&data.expires>Date.now()&&data.expires<=Date.now()+8*86400000;
 }catch{return false;}
}
export async function requireAdmin(request:Request){
 if(!adminConfigured())return privateResponse(Response.json({error:"管理口令未配置，请在部署环境设置至少 12 位的 ADMIN_PASSWORD。"},{status:503}));
 if(!await authenticated(request))return privateResponse(Response.json({error:"请先输入管理口令",code:"ADMIN_REQUIRED"},{status:401}));
 if(request.method!=="GET"&&(!sameOrigin(request)||!request.headers.get("Content-Type")?.includes("application/json")))return privateResponse(Response.json({error:"请求来源无效"},{status:403}));
 return null;
}
export async function loginCookie(){
 const payload=encode(bytes(JSON.stringify({expires:Date.now()+7*86400000,nonce:crypto.randomUUID()})));
 const signature=encode(new Uint8Array(await crypto.subtle.sign("HMAC",await key(),bytes(payload))));
 return `${name}=${payload}.${signature}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=604800`;
}
export const logoutCookie=()=>name+"=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0";
export async function passwordMatches(value:string){
 const provided=new Uint8Array(await crypto.subtle.digest("SHA-256",bytes(value)));
 const expected=new Uint8Array(await crypto.subtle.digest("SHA-256",bytes(env.ADMIN_PASSWORD||"")));
 let difference=0;for(let i=0;i<provided.length;i++)difference|=provided[i]^expected[i];
 return difference===0;
}
