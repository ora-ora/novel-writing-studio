"use client";
import {useEffect,useState} from "react";
import Studio from "./Studio";
export default function ManageGate(){
 const [status,setStatus]=useState<{configured:boolean;authenticated:boolean}|null>(null),[password,setPassword]=useState(""),[error,setError]=useState(""),[busy,setBusy]=useState(false);
 async function load(){try{const r=await fetch("/api/admin",{cache:"no-store"});if(!r.ok)throw new Error("暂时无法读取管理状态");setStatus(await r.json() as {configured:boolean;authenticated:boolean});setError("");}catch(e){setError(e instanceof Error?e.message:"读取失败");}}
 useEffect(()=>{void load();},[]);
 async function login(e:React.FormEvent){
  e.preventDefault();setBusy(true);setError("");
  try{const r=await fetch("/api/admin",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({password})});const data=await r.json() as {error?:string};if(!r.ok)throw new Error(data.error);setPassword("");await load();}catch(e){setError(e instanceof Error?e.message:"验证失败");}finally{setBusy(false);}
 }
 async function logout(){await fetch("/api/admin",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"logout"})});setStatus(s=>s?{...s,authenticated:false}:s);}
 if(status?.authenticated)return <Studio onLogout={()=>void logout()}/>;
 return <div className="public-shell"><header className="public-header"><a className="public-brand" href="/">纸间<span>小说书城</span></a><a href="/">返回书城</a></header><main className="admin-entry"><span className="public-kicker">创作管理</span><h1>继续写你的故事</h1><p>输入管理口令，管理创作稿与小说发布。读者阅读无需口令。</p>
  {!status&&!error?<p role="status">正在读取管理状态…</p>:status?.configured?<form onSubmit={login}><label htmlFor="admin-password">管理口令</label><input id="admin-password" type="password" autoComplete="current-password" required value={password} onChange={e=>setPassword(e.target.value)} maxLength={256}/><button className="public-button" disabled={busy} type="submit">{busy?"正在验证…":"进入管理"}</button></form>:status&&<div className="admin-setup"><strong>管理口令尚未配置</strong><p>请在 GitHub 仓库的 Actions Secrets 新增 <code>ADMIN_PASSWORD</code>（至少 12 位），然后重新运行 Cloudflare 流水线。也可直接在 Worker 的 Secrets 中配置。</p><button onClick={()=>void load()}>配置完成后重新检查</button></div>}
  {error&&<p role="alert" className="public-error">{error}<button onClick={()=>void load()}>重试</button></p>}
 </main></div>;
}
