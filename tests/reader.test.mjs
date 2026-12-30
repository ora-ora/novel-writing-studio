import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir, mkdtemp, rm, writeFile, stat } from "node:fs/promises";
import os from "node:os";
import {execFileSync} from "node:child_process";
import path from "node:path";
import vm from "node:vm";
import { DatabaseSync } from "node:sqlite";
import ts from "typescript";
import { batchAround, fetchChapterBatch, hasBody } from "../lib/chapters.ts";
import { moveChapterId } from "../lib/chapter-order.ts";
import { mergeCreativeStyle } from "../lib/creative-style.ts";
import { cleanAIChapterTitle } from "../lib/chapter-title.ts";
import { paragraphDiff,applyParagraphChoices } from "../lib/paragraph-diff.ts";
import { validateExportManifest,validateExportBatch,markdownHeader,markdownChapter } from "../lib/export-manifest.ts";
import { selectSettings, contextBudget, fingerprint } from "../lib/longform.ts";

const workspace = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const anotherWorkspace = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const root = path.resolve(import.meta.dirname, "..");

async function savePublicProfile(h,fields={}){
 const info=await (await h.publicationInfo()).json();
 const response=await h.publication({...info.profile,action:"saveProfile",title:"失眠警戒",author:"测试作者",intro:"一声警报，从失眠的夜晚开始。",tags:"悬疑，都市",...fields});
 assert.equal(response.status,200,JSON.stringify(await response.clone().json()));return response.json();
}
async function publishChapters(h,ids=["c0","c1"],syncOrder=false){
 const response=await h.publication({action:"preview",ids,syncOrder});
 const preview=await response.json();assert.equal(response.status,200,JSON.stringify(preview));
 const published=await h.publication({action:"publish",ids,syncOrder,token:preview.token});assert.equal(published.status,200,JSON.stringify(await published.clone().json()));
 return preview;
}

// Run the actual route modules against a real SQLite schema, with an offline
// Workers binding. No preview server, production credentials, or model calls.
async function harness(modelText, modelStream = false) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys=ON");
  for (const file of (await readdir(path.join(root, "drizzle"))).filter(f => f.endsWith(".sql") && f !== "0009_shared_workspace.sql").sort()) {
    sqlite.exec(await readFile(path.join(root, "drizzle", file), "utf8"));
  }
  const binding = {
    prepare(sql) {
      let args = [];
      return {
        bind(...values) { args = values; return this; },
        async all() { return { results: sqlite.prepare(sql).all(...args) }; },
        async first() { return sqlite.prepare(sql).get(...args) || null; },
        async run() { return { meta: { changes: sqlite.prepare(sql).run(...args).changes } }; },
      };
    },
    async batch(statements) { sqlite.exec("BEGIN");try { const results = []; for (const statement of statements) results.push(await statement.run()); sqlite.exec("COMMIT");return results; } catch(e) {sqlite.exec("ROLLBACK");throw e;} },
  };
  const insertProject = sqlite.prepare("INSERT INTO projects (id,title,updated_at,workspace_id) VALUES (?,?,?,?)");
  insertProject.run("novel", "测试小说", "2026-10-15", workspace);
  insertProject.run("private", "原另一浏览器作品", "2026-10-15", anotherWorkspace);
  insertProject.run("trash", "已删除作品", "2026-10-15", anotherWorkspace);
  sqlite.prepare("UPDATE projects SET deleted_at=? WHERE id=?").run("2026-10-15", "trash");
  const insertChapter = sqlite.prepare("INSERT INTO chapters (id,project_id,position,title,synopsis,body,memory,updated_at,deleted_at) VALUES (?,?,?,?,?,?,?,?,?)");
  for (let i = 0; i < 165; i++) insertChapter.run(`c${i}`, "novel", i, `CHAPTER_${i}`, `SYNOPSIS_${i}`, `BODY_${i}\nPREVIOUS_END_${i}`, `MEMORY_${i}`, "2026-10-15", null);
  insertChapter.run("removed", "novel", 165, "已删除", "SECRET_DELETED", "SECRET_DELETED_BODY", "", "2026-10-15", "2026-10-15");
  insertChapter.run("foreign", "private", 0, "私人章节", "SECRET_PRIVATE", "SECRET_PRIVATE_BODY", "", "2026-10-15", null);
  insertChapter.run("trash-chapter", "trash", 0, "删除作品内正文", "", "PRESERVED_DELETED_BODY", "", "2026-10-15", null);
  sqlite.prepare("UPDATE chapters SET memory_revision=body_revision WHERE memory<>''").run();
  const legacyProject = sqlite.prepare("SELECT * FROM projects WHERE id=?").get("novel");
  const legacyChapters = sqlite.prepare("SELECT * FROM chapters WHERE project_id=? AND deleted_at IS NULL ORDER BY position").all("novel");
  sqlite.prepare("INSERT INTO project_snapshots (id,project_id,reason,payload,created_at) VALUES (?,?,?,?,?)").run("before-sharing", "novel", "共享前版本", JSON.stringify({ project: legacyProject, chapters: legacyChapters }), "2026-10-15");
  sqlite.prepare("INSERT INTO generation_drafts (id,project_id,kind,content,created_at) VALUES (?,?,?,?,?)").run("old-draft", "novel", "body", "PRESERVED_DRAFT", "2026-10-15");
  sqlite.exec(await readFile(path.join(root, "drizzle/0009_shared_workspace.sql"), "utf8"));
  const prompts = [];
  const context = vm.createContext({
    Request, Response, Headers, URL, TextEncoder, TextDecoder, ReadableStream, AbortController,
    atob,btoa,crypto: globalThis.crypto, setTimeout, clearTimeout, console,
    fetch: async (_url, options) => {
      const payload = JSON.parse(options.body);
      const prompt = payload.messages[1].content; prompts.push(prompt);
      const modelContent = typeof modelText === "function" ? modelText(prompt,options) : modelText;
      if(modelContent instanceof Response)return modelContent;
      if (modelStream) {
        const content = modelContent ?? "离线测试稿";
        return new Response(content.match(/.{1,12}/gs).map(delta => "data: " + JSON.stringify({ choices: [{ delta: { content: delta } }] }) + "\n\n").join("") + "data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
      }
      return Response.json({ choices: [{ message: { content: modelContent ?? (prompt.includes("JSON 数组") ? '[{"title":"离线大纲","synopsis":"测试"}]' : "离线测试稿") } }] });
    },
  });
  const modules = new Map();
  const environment={ DB: binding, DEEPSEEK_API_KEY: "offline-hosted-key", ADMIN_PASSWORD:"offline-admin-password-only", SESSION_SIGNING_KEY:"offline-test-signing-key-only-not-a-production-secret" };
  const workers = new vm.SyntheticModule(["env"], function () { this.setExport("env", environment); }, { context });
  async function load(file) {
    if (modules.has(file)) return modules.get(file);
    const task=(async()=>{
      const source = await readFile(file, "utf8");
      const code = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
      const module = new vm.SourceTextModule(code, { context, identifier: file });
      await module.link((name, importer) => name === "cloudflare:workers" ? workers : load(path.resolve(path.dirname(importer.identifier), name.endsWith(".ts")?name:name + ".ts")));
      await module.evaluate(); return module;
    })();
    modules.set(file,task);
    return task;
  }
  const route = await load(path.join(root, "app/api/workspace/route.ts"));
  const generate = await load(path.join(root, "app/api/generate/route.ts"));
  const consistencyRoute = await load(path.join(root, "app/api/consistency/route.ts"));
  const admin=await load(path.join(root,"app/api/admin/route.ts"));
  const taskRoute=await load(path.join(root,"app/api/tasks/route.ts"));
  const exportRoute=await load(path.join(root,"app/api/export/route.ts"));
  const publicationRoute=await load(path.join(root,"app/api/publication/route.ts"));
  const publicRoute=await load(path.join(root,"app/api/library/route.ts"));
  const publicationUtilities=(await load(path.join(root,"lib/publication.ts"))).namespace;
  const login=await admin.namespace.POST(new Request("https://novel.test/api/admin",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({password:"offline-admin-password-only"})}));
  const cookie=login.headers.get("set-cookie").split(";")[0];
  const identityHeaders=identity=>({cookie:cookie+(identity?`; novel_ws=${identity}`:"")});
  function get(params = {}, identity = workspace) {
    return route.namespace.GET(new Request(`https://novel.test/api/workspace?${new URLSearchParams({ view: "catalog", ...params })}`, { headers: identityHeaders(identity) }));
  }
  function post(fields, identity = workspace) {
    const source=fields.id&&sqlite.prepare("SELECT project_id,body_revision,outline_revision FROM chapters WHERE id=?").get(fields.id);
    const snapshot=fields.action==="restoreSnapshot"?sqlite.prepare("SELECT project_id FROM project_snapshots WHERE id=?").get(fields.id):null;
    const owner=fields.projectId||source?.project_id||snapshot?.project_id||(fields.action==="deleteProject"?fields.id:undefined);
    const revisions=owner&&sqlite.prepare("SELECT project_revision,order_revision FROM projects WHERE id=?").get(owner);
    fields={...(revisions?{expectedProjectRevision:revisions.project_revision,expectedOrderRevision:revisions.order_revision}:{}),...(source?{expectedBodyRevision:source.body_revision,expectedOutlineRevision:source.outline_revision}:{}),...fields};
    return route.namespace.POST(new Request("https://novel.test/api/workspace", { method: "POST", headers: { ...(identityHeaders(identity)), "Content-Type": "application/json" }, body: JSON.stringify(fields) }));
  }
  function ai(fields = {}, identity = workspace) {
    return generate.namespace.POST(new Request("https://novel.test/api/generate", { method: "POST", headers: { ...(identityHeaders(identity)), "Content-Type": "application/json" }, body: JSON.stringify({ kind: "body", projectId: "novel", selected: { id: "c164" }, chapters: [], endpoint: "https://model.example.test/v1/chat/completions", key: "offline-test-only", model: "offline", ...fields }) }));
  }
  function consistency(fields) {
    return consistencyRoute.namespace.POST(new Request("https://novel.test/api/consistency", { method:"POST",headers:{cookie,"Content-Type":"application/json"},body:JSON.stringify({projectId:"novel",...fields}) }));
  }
  function details(projectId="novel") {return consistencyRoute.namespace.GET(new Request("https://novel.test/api/consistency?"+new URLSearchParams({projectId}),{headers:{cookie}}));}
  const publication=fields=>publicationRoute.namespace.POST(new Request("https://novel.test/api/publication",{method:"POST",headers:{cookie,"Content-Type":"application/json"},body:JSON.stringify({projectId:"novel",...fields})}));
  const publicationInfo=()=>publicationRoute.namespace.GET(new Request("https://novel.test/api/publication?projectId=novel",{headers:{cookie}}));
  const library=params=>publicRoute.namespace.GET(new Request("https://novel.test/api/library?"+new URLSearchParams(params||{})));
  const tasks=(projectId="novel",id)=>taskRoute.namespace.GET(new Request("https://novel.test/api/tasks?"+new URLSearchParams({projectId,...(id?{id}:{})}),{headers:{cookie}}));
  const cancelTask=(id,projectId="novel")=>taskRoute.namespace.POST(new Request("https://novel.test/api/tasks",{method:"POST",headers:{cookie,"Content-Type":"application/json"},body:JSON.stringify({action:"cancel",projectId,id})}));
  const createExport=(projectId="novel")=>exportRoute.namespace.POST(new Request("https://novel.test/api/export",{method:"POST",headers:{cookie,"Content-Type":"application/json"},body:JSON.stringify({projectId})}));
  const exportBatch=(snapshotId,ids,projectId="novel")=>exportRoute.namespace.GET(new Request("https://novel.test/api/export?"+new URLSearchParams({projectId,snapshotId,...(ids?{ids:ids.join(",")}:{})}),{headers:{cookie}}));
  return { get, post, ai, consistency, details,tasks,cancelTask,rawTasks:taskRoute.namespace,createExport,exportBatch,rawExport:exportRoute.namespace, prompts, publication,publicationInfo,library,environment,cookie,admin:admin.namespace,raw:route.namespace,rawAI:generate.namespace,rawConsistency:consistencyRoute.namespace,rawPublication:publicationRoute.namespace,publicationUtilities,database: sqlite, close: () => sqlite.close() };
}

test("management auth protects all private APIs, rejects forged cookies and cross-origin writes",async()=>{
 const h=await harness();try{
  const request=new Request("https://novel.test/api/workspace");assert.equal((await h.raw.GET(request)).status,401);
  for(const route of [h.raw,h.rawAI,h.rawConsistency,h.rawPublication])assert.equal((await route.POST(new Request("https://novel.test/api/anything",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"}))).status,401);
  assert.equal(h.prompts.length,0);
  assert.equal((await h.raw.GET(new Request(request,{headers:{cookie:h.cookie+"x"}}))).status,401);
  assert.equal((await h.raw.POST(new Request(request,{method:"POST",headers:{cookie:h.cookie,Origin:"https://evil.test","Content-Type":"application/json"},body:JSON.stringify({action:"createProject",title:"should not exist"})}))).status,403);
  const status=await h.admin.GET(new Request("https://novel.test/api/admin",{headers:{cookie:h.cookie}}));assert.equal((await status.json()).authenticated,true);assert.match(status.headers.get("Cache-Control"),/no-store/);
  const logout=await h.admin.POST(new Request("https://novel.test/api/admin",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"logout"})}));assert.match(logout.headers.get("Set-Cookie"),/Max-Age=0/);
  h.environment.SESSION_SIGNING_KEY="offline-new-signing-key-only-not-a-production-secret";
  assert.equal((await h.raw.GET(new Request(request,{headers:{cookie:h.cookie}}))).status,401);
  assert.equal((await h.library()).status,200);
 }finally{h.close();}
});

test("management requires two independent secrets and fails closed without either",async()=>{
 const h=await harness();try{
  const request=new Request("https://novel.test/api/admin",{headers:{cookie:h.cookie}});
  const login=password=>h.admin.POST(new Request("https://novel.test/api/admin",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({password})}));
  assert.equal((await login("not-the-managed-password")).status,401);
  const password=h.environment.ADMIN_PASSWORD,key=h.environment.SESSION_SIGNING_KEY;
  for(const [p,k] of [["",key],[password,""],["short",key],[password,password]]){
   h.environment.ADMIN_PASSWORD=p;h.environment.SESSION_SIGNING_KEY=k;
   assert.deepEqual(await (await h.admin.GET(request)).json(),{configured:false,authenticated:false});
   assert.equal((await login(password)).status,503);
   assert.equal((await h.raw.GET(new Request("https://novel.test/api/workspace",{headers:{cookie:h.cookie}}))).status,401);
   assert.equal((await h.library()).status,200);
  }
  h.environment.ADMIN_PASSWORD=password;h.environment.SESSION_SIGNING_KEY="a-rotated-test-only-signing-secret-of-sufficient-length";
  assert.equal((await h.admin.GET(request)).status,200);assert.equal((await (await h.admin.GET(request)).json()).authenticated,false);
  const result=await login(password);assert.equal(result.status,200);
  const cookie=result.headers.get("set-cookie").split(";")[0];
  assert.equal((await h.raw.GET(new Request("https://novel.test/api/workspace",{headers:{cookie}}))).status,200);
 }finally{h.close();}
});

test("management login rate limits wrong passwords and uses a secure httpOnly cookie",async()=>{
 const h=await harness();try{
  assert.match(h.cookie,/^__Host-novel-admin=/);
  const login=password=>h.admin.POST(new Request("https://novel.test/api/admin",{method:"POST",headers:{"Content-Type":"application/json","CF-Connecting-IP":"192.0.2.9"},body:JSON.stringify({password})}));
  const ok=await login("offline-admin-password-only");assert.equal(ok.status,200);assert.match(ok.headers.get("Set-Cookie"),/HttpOnly; Secure; SameSite=Strict/);
  for(let i=0;i<8;i++)assert.equal((await login("wrong")).status,401);
  assert.equal((await login("offline-admin-password-only")).status,429);
 }finally{h.close();}
});

test("drafts remain private until explicit publication, and published snapshots survive draft edits",async()=>{
 const h=await harness();try{
  h.database.prepare("UPDATE projects SET summary='PRIVATE_ENDING',story_bible='PRIVATE_BIBLE',book_outline='PRIVATE_OUTLINE' WHERE id='novel'").run();
  assert.equal((await (await h.library()).json()).total,0);assert.equal((await h.library({view:"book",id:"novel"})).status,404);
  await savePublicProfile(h);assert.equal((await (await h.library()).json()).total,0);
  const preview=await publishChapters(h);assert.equal(preview.counts.added,2);
  const listing=await (await h.library()).json();assert.equal(listing.total,1);assert.equal(listing.books[0].title,"失眠警戒");assert.equal(listing.books[0].chapter_count,2);assert.ok(!JSON.stringify(listing).includes("PRIVATE_"));
  const publicBook=await (await h.library({view:"book",id:"novel"})).json();assert.equal(publicBook.chapters.length,2);assert.ok(!JSON.stringify(publicBook).includes("SYNOPSIS"));
  h.database.prepare("UPDATE chapters SET body='NEW_DRAFT_BODY',body_revision=body_revision+1 WHERE id='c0'").run();
  const unchanged=await (await h.library({view:"chapter",id:"novel",chapterId:"c0"})).json();assert.match(unchanged.chapter.body,/BODY_0/);assert.equal(unchanged.next.id,"c1");assert.equal(unchanged.chapter.number,1);
  const info=await (await h.publicationInfo()).json();assert.equal(info.chapters.find(c=>c.id==="c0").changed,1);assert.ok(!JSON.stringify(info.chapters).includes("NEW_DRAFT_BODY"));
  await publishChapters(h,["c0"]);assert.equal((await (await h.library({view:"chapter",id:"novel",chapterId:"c0"})).json()).chapter.body,"NEW_DRAFT_BODY");
  const event=h.database.prepare("SELECT id,payload FROM publication_events WHERE project_id='novel' AND revision=2").get();assert.equal(JSON.parse(event.payload).format,2);const parts=h.database.prepare("SELECT side,body FROM publication_event_chapters WHERE event_id=? AND chapter_id='c0'").all(event.id);assert.match(parts.find(p=>p.side==="before").body,/BODY_0/);assert.equal(parts.find(p=>p.side==="after").body,"NEW_DRAFT_BODY");
 }finally{h.close();}
});

test("publication rejects stale previews, missing chapters, duplicate selection, and empty bodies",async()=>{
 const h=await harness();try{
  await savePublicProfile(h);const preview=await (await h.publication({action:"preview",ids:["c0"]})).json();
  h.database.prepare("UPDATE chapters SET body='changed' WHERE id='c0'").run();assert.equal((await h.publication({action:"publish",ids:["c0"],token:preview.token})).status,409);
  assert.equal((await h.publication({action:"preview",ids:[]})).status,400);
  for(const ids of [["removed"],["foreign"],["c0","c0"],Array.from({length:51},(_,i)=>"c"+i)])assert.equal((await h.publication({action:"preview",ids})).status,400);
  h.database.prepare("UPDATE chapters SET body='   ' WHERE id='c0'").run();assert.equal((await h.publication({action:"preview",ids:["c0"]})).status,400);
  assert.equal((await (await h.library()).json()).total,0);
 }finally{h.close();}
});

test("chapter unpublication updates navigation and invalidates cached availability; withdrawing hides every public route",async()=>{
 const h=await harness();try{
  await savePublicProfile(h);await publishChapters(h,["c0","c1","c2"]);
  const before=await (await h.library({view:"availability",id:"novel",chapterId:"c2"})).json();
  assert.equal((await h.publication({action:"unpublishChapter",chapterId:"c1"})).status,200);
  assert.equal((await h.library({view:"chapter",id:"novel",chapterId:"c1"})).status,404);assert.equal((await h.library({view:"availability",id:"novel",chapterId:"c1"})).status,404);
  const next=await (await h.library({view:"chapter",id:"novel",chapterId:"c0"})).json();assert.equal(next.next.id,"c2");
  const second=await (await h.library({view:"chapter",id:"novel",chapterId:"c2"})).json();assert.equal(second.chapter.number,2);assert.ok(second.book.revision>before.bookRevision);
  await h.publication({action:"withdraw"});assert.equal((await (await h.library()).json()).total,0);
  for(const view of ["book","chapter","availability","cover"])assert.equal((await h.library({view,id:"novel",chapterId:"c0"})).status,404);
  assert.match(h.database.prepare("SELECT body FROM published_chapters WHERE chapter_id='c0'").get().body,/BODY_0/);
  await publishChapters(h,[]);assert.equal((await h.library({view:"book",id:"novel"})).status,200);
 }finally{h.close();}
});

test("publication is atomic when a chapter write fails",async()=>{
 const h=await harness();try{
  await savePublicProfile(h);const preview=await (await h.publication({action:"preview",ids:["c0","c1"]})).json();
  h.database.exec("CREATE TRIGGER fail_publish BEFORE INSERT ON published_chapters WHEN NEW.chapter_id='c1' BEGIN SELECT RAISE(ABORT,'offline write failure'); END;");
  assert.equal((await h.publication({action:"publish",ids:["c0","c1"],token:preview.token})).status,400);
  for(const table of ["published_books","published_chapters","publication_events"])assert.equal(h.database.prepare("SELECT COUNT(*) AS n FROM "+table).get().n,0);
 }finally{h.close();}
});

test("publication previews expire when public metadata or the catalog changes",async()=>{
 const h=await harness();try{
  await savePublicProfile(h);let preview=await (await h.publication({action:"preview",ids:["c0","c1"]})).json();
  await savePublicProfile(h,{intro:"调整后的公开介绍"});assert.equal((await h.publication({action:"publish",ids:["c0","c1"],token:preview.token})).status,409);
  preview=await (await h.publication({action:"preview",ids:["c0","c1"]})).json();h.database.prepare("UPDATE chapters SET position=-1 WHERE id='c1'").run();
  assert.equal((await h.publication({action:"publish",ids:["c0","c1"],token:preview.token})).status,409);
 }finally{h.close();}
});

test("soft deletion withdraws published content while outline replacement preserves independent public snapshots",async()=>{
 const h=await harness();try{
  await savePublicProfile(h);await publishChapters(h,["c0","c1"]);
  assert.equal((await h.post({action:"deleteChapter",id:"c0"})).status,200);assert.equal((await h.library({view:"chapter",id:"novel",chapterId:"c0"})).status,404);assert.ok(h.database.prepare("SELECT body FROM chapters WHERE id='c0'").get().body);
  assert.equal((await h.post({action:"replaceOutline",projectId:"novel",chapters:[{title:"新大纲",synopsis:"新的蓝图"}]})).status,200);assert.equal((await h.library({view:"chapter",id:"novel",chapterId:"c1"})).status,200);
  assert.equal((await h.post({action:"deleteProject",id:"novel"})).status,200);assert.equal((await h.library({view:"book",id:"novel"})).status,404);assert.equal((await (await h.library()).json()).total,0);
 }finally{h.close();}
});

test("publication preserves public order unless explicitly synchronized and supports 50-chapter batches",async()=>{
 const h=await harness();try{
  await savePublicProfile(h);await publishChapters(h,["c0","c2"]);
  h.database.prepare("UPDATE chapters SET position=-1 WHERE id='c2'").run();await publishChapters(h,["c1"]);
  assert.deepEqual((await (await h.library({view:"book",id:"novel"})).json()).chapters.map(c=>c.id),["c0","c1","c2"]);
  await publishChapters(h,[],true);assert.deepEqual((await (await h.library({view:"book",id:"novel"})).json()).chapters.map(c=>c.id),["c2","c0","c1"]);
  await publishChapters(h,Array.from({length:50},(_,i)=>"c"+i));assert.equal((await (await h.library({view:"book",id:"novel"})).json()).chapters.length,50);
 }finally{h.close();}
});

test("public search handles SQL wildcards and filters published tags and status only",async()=>{
 const h=await harness();try{
  await savePublicProfile(h,{title:"100% 警报_夜",status:"completed"});await publishChapters(h,["c0"]);
  for(const params of [{q:"100%"},{q:"作者"},{tag:"悬疑"},{status:"completed"},{page:"1.5"}]){const response=await h.library(params);assert.equal(response.status,200);assert.equal((await response.json()).total,1);}
  assert.equal((await (await h.library({q:"%_"})).json()).total,0);assert.equal((await (await h.library({tag:"悬"})).json()).total,0);assert.equal((await (await h.library({status:"ongoing"})).json()).total,0);
 }finally{h.close();}
});

test("cover publication validates raster types and keeps private covers unavailable before publication",async()=>{
 const h=await harness();try{
  assert.equal(h.publicationUtilities.validateCover("data:image/svg+xml;base64,"+btoa("<svg/>")),false);assert.equal(h.publicationUtilities.validateCover("data:image/png;base64,"+btoa("not png")),false);
  const cover="data:image/jpeg;base64,"+btoa("\xff\xd8\xfftesting");assert.equal(h.publicationUtilities.validateCover(cover),true);
  await savePublicProfile(h,{cover});assert.equal((await h.library({view:"cover",id:"novel"})).status,404);
  await publishChapters(h,["c0"]);const response=await h.library({view:"cover",id:"novel"});assert.equal(response.status,200);assert.equal(response.headers.get("Content-Type"),"image/jpeg");assert.match(response.headers.get("Cache-Control"),/no-store/);
 }finally{h.close();}
});

test("AI public introduction excludes private bible, full outline, and later chapter secrets",async()=>{
 const h=await harness();try{
  await h.ai({kind:"publicIntro",title:"失眠",summary:"SECRET_SUMMARY",story_bible:"SECRET_BIBLE",book_outline:"SECRET_OUTLINE"});assert.ok(h.prompts[0].includes("SYNOPSIS_0"));for(const text of ["SECRET_SUMMARY","SECRET_BIBLE","SECRET_OUTLINE","SYNOPSIS_164"])assert.ok(!h.prompts[0].includes(text));
 }finally{h.close();}
});

test("public order insertion keeps existing chapter order",async()=>{
 const h=await harness();try{assert.deepEqual([...h.publicationUtilities.publicationOrder(["a","c"],["a","b","c"],["b"],false)],["a","b","c"]);}finally{h.close();}
});

test("shared directory is lightweight, merges former workspaces, and excludes deleted data", async () => {
  const h = await harness();
  try {
    const response = await h.get(); const data = await response.json();
    assert.equal(response.status, 200); assert.equal(data.chapters.length, 166);
    assert.equal(data.projects.length, 2);
    assert.ok(data.chapters.every(c => c.body === "" && c.synopsis === "" && !c.body_loaded && c.body_length > 0));
    assert.ok(!JSON.stringify(data).includes("SECRET_PRIVATE"));
    assert.equal(data.drafts[0].content, "PRESERVED_DRAFT");
    assert.equal(data.snapshots[0].id, "before-sharing");
  } finally { h.close(); }
});

test("chapter batches preserve requested order and outline batches do not fetch body content", async () => {
  const h = await harness();
  try {
    const outline = await (await h.get({ view: "chapters", projectId: "novel", ids: "c164,c2,c80", content: "outline" })).json();
    assert.deepEqual(outline.chapters.map(c => c.id), ["c164", "c2", "c80"]);
    assert.equal(outline.chapters[0].synopsis, "SYNOPSIS_164"); assert.equal(outline.chapters[0].body, "");
    assert.equal(outline.chapters[0].body_loaded, false);
    const body = await (await h.get({ view: "chapters", projectId: "novel", ids: "c80,c164", content: "body" })).json();
    assert.match(body.chapters[1].body, /BODY_164/); assert.equal(body.chapters[1].body_loaded, true);
  } finally { h.close(); }
});

test("older open clients retain the full workspace response until they refresh", async () => {
  const h = await harness();
  try {
    const data = await (await h.get({ view: "" })).json();
    assert.equal(data.chapters[0].body, "BODY_0\nPREVIOUS_END_0");
    assert.equal(data.chapters[0].synopsis, "SYNOPSIS_0");
    assert.equal(data.chapters[0].body_loaded, true);
  } finally { h.close(); }
});

test("shared batches still enforce project membership, removed IDs, and batch limits", async () => {
  const h = await harness();
  try {
    assert.equal((await h.get({ view: "chapters", projectId: "private", ids: "foreign", content: "body" }, null)).status, 200);
    assert.equal((await h.get({ view: "chapters", projectId: "trash", ids: "trash-chapter", content: "body" })).status, 404);
    for (const ids of ["removed", "foreign", "c0') OR 1=1 --"]) assert.equal((await h.get({ view: "chapters", projectId: "novel", ids, content: "body" })).status, 409);
    for (const ids of ["c0,c0", Array.from({ length: 21 }, (_,i) => `c${i}`).join(",")]) assert.equal((await h.get({ view: "chapters", projectId: "novel", ids })).status, 400);
  } finally { h.close(); }
});

test("complete chapter traversal retrieves every body regardless of current reading page", async () => {
  const h = await harness();
  try {
    const catalog = (await (await h.get()).json()).chapters.filter(c => c.project_id === "novel");
    const fetched = [];
    for (let i = 0; i < catalog.length; i += 3) {
      const data = await (await h.get({ view: "chapters", projectId: "novel", ids: catalog.slice(i,i+3).map(c => c.id).join(","), content: "body" })).json();
      fetched.push(...data.chapters);
    }
    assert.deepEqual(fetched.map(c => c.id), catalog.map(c => c.id));
    assert.ok(fetched.every((c,i) => c.body.includes(`BODY_${i}`)));
  } finally { h.close(); }
});

test("AI resolves unloaded selected chapter, earlier memories, and previous three endings from D1", async () => {
  const h = await harness();
  try {
    const response = await h.ai(); assert.equal(response.status, 200);
    const prompt = h.prompts[0];
    for (const marker of ["SYNOPSIS_164", "MEMORY_163", "PREVIOUS_END_161", "PREVIOUS_END_162", "PREVIOUS_END_163"]) assert.ok(prompt.includes(marker), marker);
    assert.ok(!prompt.includes("SECRET_PRIVATE")); assert.ok(!prompt.includes("SECRET_DELETED"));
    const append = await h.ai({ kind: "append", selected: undefined }); assert.equal(append.status, 200);
    assert.ok(h.prompts[1].includes("SYNOPSIS_164"));
    assert.equal((await h.ai({ selected: { id: "foreign" } })).status, 404);
    assert.equal(h.prompts.length, 2);
  } finally { h.close(); }
});

test("prefetch windows cover book edges and body availability uses catalog length", () => {
  assert.deepEqual(batchAround(0, 165, "body"), { start: 0, end: 3 });
  assert.deepEqual(batchAround(164, 165, "body"), { start: 162, end: 165 });
  assert.deepEqual(batchAround(164, 165, "outline"), { start: 160, end: 165 });
  assert.equal(hasBody({ body: "", body_length: 123 }), true);
  assert.equal(hasBody({ body: "", body_length: 0 }), false);
});

test("authorized managers share works across former browser workspaces", async () => {
  const h = await harness();
  try {
    const first = await (await h.get({}, workspace)).json();
    for (const identity of [anotherWorkspace, null]) {
      const response = await h.get({}, identity);
      assert.equal(response.headers.get("Set-Cookie"), null);
      const data = await response.json();
      assert.deepEqual(data.projects.map(p => p.id), first.projects.map(p => p.id));
      assert.deepEqual(data.chapters.map(c => c.id), first.chapters.map(c => c.id));
    }
  } finally { h.close(); }
});

test("sharing migration preserves bodies, history, drafts, and deletion markers", async () => {
  const h = await harness();
  try {
    assert.ok(h.database.prepare("SELECT workspace_id FROM projects").all().every(p => p.workspace_id === "shared"));
    assert.equal(h.database.prepare("SELECT body FROM chapters WHERE id='c164'").get().body, "BODY_164\nPREVIOUS_END_164");
    assert.equal(h.database.prepare("SELECT deleted_at FROM projects WHERE id='trash'").get().deleted_at, "2026-10-15");
    assert.equal(h.database.prepare("SELECT body FROM chapters WHERE id='trash-chapter'").get().body, "PRESERVED_DELETED_BODY");
    assert.equal(JSON.parse(h.database.prepare("SELECT payload FROM project_snapshots WHERE id='before-sharing'").get().payload).project.workspace_id, workspace);
    assert.equal(h.database.prepare("SELECT content FROM generation_drafts WHERE id='old-draft'").get().content, "PRESERVED_DRAFT");
    // An old Worker can finish a write during rollout. Its old association must
    // not make that work disappear after the new shared Worker takes over.
    h.database.prepare("INSERT INTO projects (id,title,updated_at,workspace_id) VALUES (?,?,?,?)").run("late-write", "旧版本完成的写入", "2026-10-15", anotherWorkspace);
    assert.ok((await (await h.get({}, null)).json()).projects.some(p => p.id === "late-write"));
  } finally { h.close(); }
});

test("authorized manager can create, edit, and soft-delete shared data without a legacy workspace cookie", async () => {
  const h = await harness();
  try {
    const created = await h.post({ action: "createProject", title: "共享新作品" }, null);
    assert.equal(created.status, 200); const { id } = await created.json();
    assert.equal(h.database.prepare("SELECT workspace_id FROM projects WHERE id=?").get(id).workspace_id, "shared");
    assert.ok((await (await h.get({}, anotherWorkspace)).json()).projects.some(p => p.id === id));
    assert.equal((await h.post({ action: "updateChapter", id: "c1", body: "CROSS_BROWSER_EDIT" }, anotherWorkspace)).status, 200);
    const batch = await (await h.get({ view: "chapters", projectId: "novel", ids: "c1", content: "body" }, null)).json();
    assert.equal(batch.chapters[0].body, "CROSS_BROWSER_EDIT");
    assert.equal((await h.post({ action: "deleteChapter", id: "c1" }, null)).status, 200);
    assert.ok(!(await (await h.get()).json()).chapters.some(c => c.id === "c1"));
    assert.equal(h.database.prepare("SELECT body FROM chapters WHERE id='c1'").get().body, "CROSS_BROWSER_EDIT");
    assert.equal((await h.post({ action: "deleteProject", id: "private" }, null)).status, 200);
    assert.ok(!(await (await h.get()).json()).projects.some(p => p.id === "private"));
    assert.equal((await h.get({ view: "chapters", projectId: "private", ids: "foreign", content: "body" })).status, 404);
    assert.equal(h.database.prepare("SELECT body FROM chapters WHERE id='foreign'").get().body, "SECRET_PRIVATE_BODY");
  } finally { h.close(); }
});

test("old snapshots remain restorable from another browser without restoring browser isolation", async () => {
  const h = await harness();
  try {
    await h.post({ action: "updateChapter", id: "c0", body: "CHANGED" }, workspace);
    assert.equal((await h.post({ action: "restoreSnapshot", id: "before-sharing" }, null)).status, 200);
    const batch = await (await h.get({ view: "chapters", projectId: "novel", ids: "c0", content: "body" }, anotherWorkspace)).json();
    assert.equal(batch.chapters[0].body, "BODY_0\nPREVIOUS_END_0");
    assert.equal(h.database.prepare("SELECT workspace_id FROM projects WHERE id='novel'").get().workspace_id, "shared");
  } finally { h.close(); }
});

test("authorized AI requests preserve the existing global daily ceiling", async () => {
  const h = await harness();
  try {
    assert.equal((await h.ai({ projectId: "private", selected: { id: "foreign" } }, null)).status, 200);
    assert.ok(h.prompts[0].includes("SECRET_PRIVATE"));
    const day = new Date().toISOString().slice(0,10);
    h.database.prepare("INSERT INTO generation_quota (day,workspace_id,calls) VALUES (?,?,?)").run(day, "global", 29);
    const hosted = { kind: "test", endpoint: "https://api.deepseek.com/chat/completions", model: "deepseek-flash", key: "", selected: undefined };
    assert.equal((await h.ai(hosted, null)).status, 200);
    assert.equal((await h.ai(hosted, anotherWorkspace)).status, 429);
    assert.equal(h.database.prepare("SELECT calls FROM generation_quota WHERE day=? AND workspace_id='global'").get(day).calls, 30);
  } finally { h.close(); }
});

test("AI chapter titles drop explicit chapter numbering and retain meaningful numbers", () => {
  for (const title of ["第123章 午夜警报", "第十二章：午夜警报", "第１２３章 — 午夜警报", "【第一百零二章】午夜警报", "### 第两百章：午夜警报", "第1章 第2章 午夜警报"]) {
    assert.equal(cleanAIChapterTitle(title), "午夜警报", title);
  }
  for (const title of ["第七次警报", "第一章的秘密", "失眠第365天", "午夜警报"]) assert.equal(cleanAIChapterTitle(title), title);
  assert.equal(cleanAIChapterTitle("第123章"), "未命名章节");
});

test("outline AI removes chapter numbering in normal, fallback, and streaming responses", async () => {
  const model = JSON.stringify([{ title: "第123章 午夜警报", synopsis: "原始概述" }]);
  for (const streaming of [false, true]) {
    const h = await harness(model, streaming);
    try {
      for (const kind of ["outline", "append", "insert", "rewrite"]) {
        const response = await h.ai({ kind, afterChapterId: "c0", stream: streaming });
        assert.equal(response.status, 200);
        const result = streaming ? (await response.text()).split("\n\n").filter(Boolean).map(line => JSON.parse(line.slice(6))).find(item => item.done) : await response.json();
        assert.deepEqual(result.chapters, [{ title: "午夜警报", synopsis: "原始概述" }]);
        assert.ok(h.prompts.at(-1).includes("章序由系统"));
      }
    } finally { h.close(); }
  }
  const fallback = await harness(model);
  try {
    const response = await fallback.ai({ kind: "insert", afterChapterId: "c0", stream: true });
    assert.ok((await response.text()).includes('"title":"午夜警报"'));
  } finally { fallback.close(); }
});

test("inserting numbered AI titles cleans only incoming titles and preserves existing bodies", async () => {
  const h = await harness();
  try {
    const before = h.database.prepare("SELECT id,title,synopsis,body,memory FROM chapters ORDER BY id").all();
    const response = await h.post({ action: "insertOutline", projectId: "novel", afterChapterId: "c0", chapters: [{ title: "第999章：午夜警报", synopsis: "新的过渡情节" }] });
    assert.equal(response.status, 200);
    const { id } = await response.json();
    const inserted = h.database.prepare("SELECT * FROM chapters WHERE id=?").get(id);
    assert.equal(inserted.title, "午夜警报"); assert.equal(inserted.position, 1);
    assert.equal(inserted.synopsis, "新的过渡情节");
    assert.equal(h.database.prepare("SELECT position FROM chapters WHERE id='c1'").get().position, 2);
    assert.deepEqual(h.database.prepare("SELECT id,title,synopsis,body,memory FROM chapters WHERE id<>? ORDER BY id").all(id), before);
    assert.equal((await h.post({ action: "updateChapter", id, title: "第一章的秘密" })).status, 200);
    assert.equal(h.database.prepare("SELECT title FROM chapters WHERE id=?").get(id).title, "第一章的秘密");
  } finally { h.close(); }
});

test("legacy genre and style merge without losing either field or duplicating on reload", () => {
  const merged = mergeCreativeStyle("都市悬疑", "克制、第一人称\n章末保留悬念");
  assert.equal(merged, "题材：都市悬疑\n\n文风：克制、第一人称\n章末保留悬念");
  assert.equal(mergeCreativeStyle("", merged), merged);
  assert.equal(mergeCreativeStyle(null, undefined), "");
  assert.equal(mergeCreativeStyle("科幻", ""), "题材：科幻");
  assert.equal(mergeCreativeStyle("", "自由标签：保留换行\n"), "自由标签：保留换行\n");
});

test("unified creative style saves beyond the old limit and survives snapshot restoration", async () => {
  const h = await harness();
  try {
    h.database.prepare("UPDATE projects SET genre=?,style=? WHERE id='novel'").run("悬疑", "冷峻");
    const old = (await (await h.get()).json()).projects.find(p => p.id === "novel");
    const unified = mergeCreativeStyle(old.genre, old.style);
    const style = unified + "\n节奏：" + "逐步推进。".repeat(600);
    assert.ok(style.length > 2000);
    const originalBody = h.database.prepare("SELECT body FROM chapters WHERE id='c0'").get().body;
    assert.equal((await h.post({ ...old, action: "updateProject", genre: "", style })).status, 200);
    assert.equal((await h.post({ action: "snapshotProject", projectId: "novel", reason: "风格恢复测试" })).status, 200);
    const saved = (await (await h.get()).json()).projects.find(p => p.id === "novel");
    assert.equal(saved.genre, ""); assert.equal(saved.style, style);
    const snapshot = h.database.prepare("SELECT id FROM project_snapshots WHERE reason='风格恢复测试'").get().id;
    await h.post({ ...saved, action: "updateProject", style: "新风格" });
    assert.equal((await h.post({ action: "restoreSnapshot", id: snapshot })).status, 200);
    const restored = (await (await h.get()).json()).projects.find(p => p.id === "novel");
    assert.equal(restored.style, style);
    assert.equal(h.database.prepare("SELECT body FROM chapters WHERE id='c0'").get().body, originalBody);
    const created = await (await h.post({ action: "createProject", title: "新作", style })).json();
    assert.equal(h.database.prepare("SELECT style FROM projects WHERE id=?").get(created.id).style, style);
  } finally { h.close(); }
});

test("style AI supports all operations, preserves drafts, and informs outline and body prompts", async () => {
  const h = await harness();
  try {
    const style = "题材：悬疑\n视角：第一人称\n避免：旁白解释" + "。".repeat(2100) + "末尾风格约束";
    h.database.prepare("UPDATE projects SET style=? WHERE id='novel'").run(style);
    for (const operation of ["generate", "expand", "rewrite"]) {
      const response = await h.ai({ kind: "projectField", field: "style", operation, style, selected: undefined });
      assert.equal(response.status, 200);
      assert.ok(h.prompts.at(-1).includes("只输出可直接填入「创作风格」"));
      assert.ok(h.prompts.at(-1).includes("末尾风格约束"));
    }
    const count = h.prompts.length;
    h.database.prepare("UPDATE projects SET style='' WHERE id='novel'").run();
    assert.equal((await h.ai({ kind: "projectField", field: "style", operation: "expand", style: "", selected: undefined })).status, 400);
    assert.equal(h.prompts.length, count);
    h.database.prepare("UPDATE projects SET style=? WHERE id='novel'").run(style);
    for (const kind of ["outline", "body"]) {
      assert.equal((await h.ai({ kind, style:"WRONG_CLIENT_STYLE" })).status, 200);
      assert.ok(h.prompts.at(-1).includes("创作风格：" + style));
    }
    const draft = await h.post({ action: "saveDraft", projectId: "novel", kind: "style", content: JSON.stringify({ field: "style", text: "预览草稿", draft: false }) });
    assert.equal(draft.status, 200);
    assert.ok((await (await h.get()).json()).drafts.some(d => d.kind === "style" && d.content.includes("预览草稿")));
    assert.equal(h.database.prepare("SELECT style FROM projects WHERE id='novel'").get().style, style);
  } finally { h.close(); }
});

test("chapter moves use final positions, preserve other order, and reject invalid destinations", () => {
  const ids = ["a", "b", "c", "d"];
  assert.deepEqual(moveChapterId(ids, "b", 3), ["a", "c", "d", "b"]);
  assert.deepEqual(moveChapterId(ids, "d", 0), ["d", "a", "b", "c"]);
  assert.deepEqual(moveChapterId(ids, "b", 0), ["b", "a", "c", "d"]);
  assert.deepEqual(moveChapterId(ids, "b", 1), ids);
  assert.deepEqual(ids, ["a", "b", "c", "d"]);
  for (const position of [-1, 4, 1.5, NaN]) assert.throws(() => moveChapterId(ids, "b", position));
  assert.throws(() => moveChapterId(ids, "missing", 0));
});

test("moving a chapter across a long directory changes only positions and survives reload", async () => {
  const h = await harness();
  try {
    const before = h.database.prepare("SELECT * FROM chapters ORDER BY id").all();
    const original = Array.from({ length: 165 }, (_, i) => `c${i}`);
    const moved = moveChapterId(original, "c164", 0);
    assert.equal((await h.post({ action: "reorder", projectId: "novel", ids: moved }, null)).status, 200);
    const directory = (await (await h.get({}, anotherWorkspace)).json()).chapters.filter(c => c.project_id === "novel");
    assert.deepEqual(directory.map(c => c.id), moved);
    assert.deepEqual(directory.map(c => c.position), Array.from({ length: 165 }, (_, i) => i));
    const after = h.database.prepare("SELECT * FROM chapters ORDER BY id").all();
    const withoutPosition = rows => rows.map(({ position, ...chapter }) => chapter);
    assert.deepEqual(withoutPosition(after), withoutPosition(before));
    for (const id of ["removed", "foreign", "trash-chapter"]) {
      assert.deepEqual(after.find(c => c.id === id), before.find(c => c.id === id));
    }
    assert.equal((await h.post({ action: "reorder", projectId: "novel", ids: moveChapterId(moved, "c164", 164) })).status, 200);
    assert.deepEqual(h.database.prepare("SELECT id FROM chapters WHERE project_id='novel' AND deleted_at IS NULL ORDER BY position").all().map(c => c.id), original);
  } finally { h.close(); }
});

test("stale or invalid reorder lists cannot drop, duplicate, or mix chapters", async () => {
  const h = await harness();
  try {
    const ids = Array.from({ length: 165 }, (_, i) => `c${i}`);
    for (const invalid of [ids.slice(1), [...ids.slice(0, -1), "c0"], [...ids.slice(0, -1), "foreign"], [...ids, "removed"]]) {
      assert.equal((await h.post({ action: "reorder", projectId: "novel", ids: invalid })).status, 409);
      assert.deepEqual(h.database.prepare("SELECT id FROM chapters WHERE project_id='novel' AND deleted_at IS NULL ORDER BY position").all().map(c => c.id), ids);
    }
  } finally { h.close(); }
});

test("setting retrieval matches unique aliases, respects explicit choices, and marks future secrets", () => {
  const base={project_id:"novel",kind:"character",status:"confirmed",hard:0,source_chapter_id:null,source_revision:null,evidence:"",version:1,updated_at:"now",reveal_position:null};
  const entries=[
    {...base,id:"a",name:"张医生",aliases:'["老张","队长"]',content:"过去已死亡",reveal_position:10},
    {...base,id:"b",name:"李队长",aliases:'["队长"]',content:"仍然在场"},
    {...base,id:"rule",kind:"world",name:"不可复活",aliases:"[]",content:"死亡不可逆",hard:1}
  ];
  assert.deepEqual(selectSettings(entries,"老张在场",2).map(x=>x.entry.id),["rule","a"]);
  assert.equal(selectSettings(entries,"老张在场",2).find(x=>x.entry.id==="a").secret,true);
  assert.deepEqual(selectSettings(entries,"队长",2).map(x=>x.entry.id),["rule"]);
  assert.deepEqual(selectSettings(entries,"",2,["b"],["rule"]).map(x=>x.entry.id),["rule","b"]);
  assert.equal(contextBudget(24000),15952);
});

test("batch extraction uses real body revisions, saves per-chapter memories, and resumes with a lease", async () => {
  const model=JSON.stringify({summary:"独立摘要",facts:"正文明确事实",candidates:[
    {kind:"character",name:"张医生",aliases:["老张"],content:"已死亡，发生在本章",evidence:"BODY_0"},
    {kind:"world",name:"捏造事实",content:"不存在",evidence:"不在正文的证据"}
  ]});
  const h=await harness(model);
  try{
    const job=await (await h.consistency({action:"createJob",start:1,end:2})).json();
    assert.equal((await h.consistency({action:"jobState",id:job.id,status:"running",owner:"tab-a"})).status,200);
    assert.equal((await h.consistency({action:"jobState",id:job.id,status:"running",owner:"tab-b"})).status,409);
    const result=await (await h.ai({kind:"extractChapter",selected:{id:"c0"}})).json();
    assert.equal(result.bodyRevision,1);
    const saved=await h.consistency({action:"saveExtraction",chapterId:"c0",bodyRevision:result.bodyRevision,result:JSON.parse(result.text),jobId:job.id,owner:"tab-a"});
    assert.equal(saved.status,200);assert.equal((await saved.json()).rejected,1);
    let data=await (await h.details()).json();
    assert.equal(data.memories[0].summary,"独立摘要");assert.equal(data.entries.length,1);
    assert.equal(data.entries[0].status,"candidate");
    assert.equal(JSON.parse(data.jobs[0].completed).c0,1);
    assert.equal((await h.consistency({action:"jobState",id:job.id,status:"paused",owner:"tab-a"})).status,200);
    assert.equal((await h.consistency({action:"jobState",id:job.id,status:"running",owner:"tab-b"})).status,200);
    await h.post({action:"updateChapter",id:"c0",body:"新正文"});
    assert.equal((await h.consistency({action:"saveExtraction",chapterId:"c0",bodyRevision:1,result:JSON.parse(result.text)})).status,409);
    assert.equal((await h.consistency({action:"acceptCandidates",ids:[data.entries[0].id]})).status,409);
    data=await (await h.details()).json();assert.notEqual(data.memories[0].current_revision,data.memories[0].body_revision);
    await h.ai({kind:"body",selected:{id:"c2"}});
    assert.ok(!h.prompts.at(-1).includes("独立摘要"));
  }finally{h.close();}
});

test("reference snapshots identify exact impacts; adopting a draft does not invalidate its own baseline", async () => {
 const h=await harness();
 try{
  const entry=await (await h.consistency({action:"saveEntry",kind:"character",name:"张医生",aliases:["老张"],content:"已死亡",status:"confirmed"})).json();
  const response=await h.ai({kind:"body",selected:{id:"c2"},instruction:"老张的往事"});
  assert.equal(response.status,200);const result=await response.json();
  assert.ok(result.runId);assert.ok(h.prompts.at(-1).includes("已死亡"));
  let run=h.database.prepare("SELECT * FROM reference_runs WHERE id=?").get(result.runId);
  const refs=JSON.parse(run.refs);
  assert.ok(refs.some(r=>r.type==="setting"&&r.id===entry.id&&r.version===1));
  assert.ok(JSON.parse(run.snapshot).prompt.includes("已死亡"));
  await h.post({action:"updateChapter",id:"c2",body:"采用的新正文"});
  assert.equal((await h.consistency({action:"adoptRun",runId:result.runId})).status,200);
  assert.equal(h.database.prepare("SELECT stale FROM reference_runs WHERE id=?").get(result.runId).stale,0);
  assert.equal((await h.consistency({action:"saveEntry",id:entry.id,version:1,kind:"character",name:"张医生",aliases:["老张"],content:"失踪，未确认死亡",status:"confirmed"})).status,200);
  assert.equal(h.database.prepare("SELECT stale FROM reference_runs WHERE id=?").get(result.runId).stale,1);
  assert.equal(h.database.prepare("SELECT continuity_review FROM chapters WHERE id='c2'").get().continuity_review,1);
  assert.equal(h.database.prepare("SELECT continuity_review FROM chapters WHERE id='c100'").get().continuity_review,0);
  assert.equal((await h.consistency({action:"saveEntry",id:entry.id,version:1,kind:"character",name:"张医生",content:"过期修改",status:"confirmed"})).status,409);
  assert.equal(h.database.prepare("SELECT COUNT(*) AS n FROM setting_versions WHERE entry_id=?").get(entry.id).n,2);
 }finally{h.close();}
});

test("a check stores evidenced findings and resolutions and becomes stale after a referenced change",async()=>{
 let entryId;
 const h=await harness(()=>JSON.stringify({findings:[{severity:"conflict",quote:"老张走进房间",referenceId:entryId,evidence:"已确认死亡",reason:"人物无解释复活",suggestion:"改为回忆"}]}));
 try{
  entryId=(await (await h.consistency({action:"saveEntry",kind:"character",name:"张医生",aliases:["老张"],content:"已确认死亡",status:"confirmed"})).json()).id;
  const response=await h.ai({kind:"checkDraft",selected:{id:"c2"},draft:"老张走进房间"});
  assert.equal(response.status,200);const result=await response.json();
  assert.ok(result.checkId);assert.equal(JSON.parse(result.text).findings[0].sourceLabel,"张医生");
  const check=h.database.prepare("SELECT * FROM consistency_checks WHERE id=?").get(result.checkId);
  assert.equal(check.draft_hash,await fingerprint("老张走进房间"));
  await h.consistency({action:"resolveFinding",id:result.checkId,index:0,resolution:"有意安排"});
  assert.equal(JSON.parse(h.database.prepare("SELECT resolutions FROM consistency_checks WHERE id=?").get(result.checkId).resolutions)["0"],"有意安排");
  await h.consistency({action:"saveEntry",id:entryId,version:1,kind:"character",name:"张医生",aliases:["老张"],content:"死亡记录不可靠",status:"confirmed"});
  assert.equal(h.database.prepare("SELECT stale FROM consistency_checks WHERE id=?").get(result.checkId).stale,1);
 }finally{h.close();}
});

test("unverifiable check citations are rejected rather than shown as authoritative findings",async()=>{
 const h=await harness(JSON.stringify({findings:[{quote:"原句",referenceId:"unknown",evidence:"捏造",reason:"冲突"}]}));
 try{
  assert.equal((await h.ai({kind:"checkDraft",selected:{id:"c0"},draft:"原句"})).status,502);
  assert.equal(h.database.prepare("SELECT COUNT(*) AS n FROM consistency_checks").get().n,0);
 }finally{h.close();}
});

test("candidate confirmation rejects conflicting identities without changing official facts",async()=>{
 const h=await harness();
 try{
  await h.consistency({action:"saveEntry",kind:"character",name:"张医生",content:"已死亡",status:"confirmed"});
  await h.consistency({action:"saveExtraction",chapterId:"c0",bodyRevision:1,result:{summary:"摘要",facts:"事实",candidates:[{kind:"character",name:"张医生",content:"仍活着",evidence:"BODY_0"}]}});
  const data=await (await h.details()).json();const candidate=data.entries.find(e=>e.status==="candidate");
  assert.equal((await h.consistency({action:"acceptCandidates",ids:[candidate.id]})).status,409);
  assert.equal(h.database.prepare("SELECT content FROM setting_entries WHERE status='confirmed'").get().content,"已死亡");
 }finally{h.close();}
});

test("manual chapter memory edits replace current memory and invalidate its references",async()=>{
 const h=await harness();
 try{
  await h.consistency({action:"saveExtraction",chapterId:"c0",bodyRevision:1,result:{summary:"旧摘要",facts:"事实",candidates:[]}});
  const result=await (await h.ai({kind:"body",selected:{id:"c2"}})).json();
  await h.post({action:"updateChapter",id:"c0",memory:"作者修正的摘要"});
  assert.equal(h.database.prepare("SELECT summary FROM chapter_memories WHERE chapter_id='c0'").get().summary,"作者修正的摘要");
  assert.equal(h.database.prepare("SELECT stale FROM reference_runs WHERE id=?").get(result.runId).stale,1);
  await h.consistency({action:"adoptRun",runId:result.runId});
  assert.equal(h.database.prepare("SELECT stale FROM reference_runs WHERE id=?").get(result.runId).stale,1);
 }finally{h.close();}
});

test("context refuses to drop required rules or truncate the target body to fit a small budget",async()=>{
 const h=await harness();
 try{
  for(let i=0;i<2;i++)await h.consistency({action:"saveEntry",kind:"world",name:"规则"+i,content:"必须遵守。".repeat(900),hard:true,status:"confirmed"});
  const response=await h.ai({kind:"body",selected:{id:"c2"},contextWindow:12000});
  assert.notEqual(response.status,200);assert.equal(h.prompts.length,0);
 }finally{h.close();}
 const separate=await harness();
 try{
  await separate.post({action:"updateChapter",id:"c0",body:"完整正文".repeat(8000)});
  const large=await separate.ai({kind:"bodyRewrite",selected:{id:"c0"},contextWindow:12000});
  assert.equal(large.status,400);assert.equal(separate.prompts.length,0);
 }finally{separate.close();}
});

test("shared editor compare-and-save protects newer body and outline revisions",async()=>{
 const h=await harness();
 try{
  assert.equal((await h.post({action:"updateChapter",id:"c0",body:"新正文",expectedBodyRevision:1})).status,200);
  assert.equal((await h.post({action:"updateChapter",id:"c0",body:"过期正文",expectedBodyRevision:1})).status,409);
  assert.equal(h.database.prepare("SELECT body FROM chapters WHERE id='c0'").get().body,"新正文");
  assert.equal((await h.post({action:"updateChapter",id:"c0",title:"新标题",expectedOutlineRevision:1})).status,200);
  assert.equal((await h.post({action:"updateChapter",id:"c0",title:"过期标题",expectedOutlineRevision:1})).status,409);
  assert.equal(h.database.prepare("SELECT title FROM chapters WHERE id='c0'").get().title,"新标题");
 }finally{h.close();}
});

test("full-book consistency scans persist their task type and checked revisions across resume",async()=>{
 const h=await harness('{"findings":[]}');
 try{
  const job=await (await h.consistency({action:"createJob",kind:"scan",start:1,end:1})).json();
  await h.consistency({action:"jobState",id:job.id,status:"running",owner:"scan"});
  const checked=await h.ai({kind:"checkDraft",selected:{id:"c0"},draft:"BODY_0\nPREVIOUS_END_0"});
  assert.equal(checked.status,200);assert.ok((await checked.json()).checkId);
  assert.equal((await h.consistency({action:"jobProgress",id:job.id,chapterId:"c0",bodyRevision:1,owner:"scan"})).status,200);
  await h.consistency({action:"jobState",id:job.id,status:"completed",owner:"scan"});
  const data=await (await h.details()).json();assert.equal(data.jobs[0].kind,"scan");
  assert.equal(JSON.parse(data.jobs[0].completed).c0,1);
  await h.post({action:"updateChapter",id:"c0",body:"修改后"});
  assert.equal((await h.consistency({action:"jobProgress",id:job.id,chapterId:"c0",bodyRevision:1,owner:"scan"})).status,409);
 }finally{h.close();}
});

test("candidate insertion and memory writes do not alter existing body text",async()=>{
 const h=await harness();
 try{
  const before=h.database.prepare("SELECT id,body FROM chapters ORDER BY id").all();
  await h.consistency({action:"saveExtraction",chapterId:"c0",bodyRevision:1,result:{summary:"摘要",facts:"事实",candidates:[{kind:"timeline",name:"第一天",content:"事件发生",evidence:"BODY_0"}]}});
  const candidate=(await (await h.details()).json()).entries[0];
  assert.equal((await h.consistency({action:"acceptCandidates",ids:[candidate.id]})).status,200);
  assert.deepEqual(h.database.prepare("SELECT id,body FROM chapters ORDER BY id").all(),before);
  assert.equal((await h.details("trash")).status,404);
  assert.equal((await h.consistency({action:"saveMemory",chapterId:"foreign",bodyRevision:1,summary:"跨作品"})).status,409);
 }finally{h.close();}
});

test("freeform setting organization verifies original evidence and source changes",async()=>{
 const h=await harness(JSON.stringify({candidates:[{kind:"world",name:"不可复活",content:"死亡不可逆",evidence:"死亡不可逆",hard:true}]}));
 try{
  const old=(await (await h.get()).json()).projects.find(p=>p.id==="novel");
  await h.post({...old,action:"updateProject",story_bible:"# 世界规则\n死亡不可逆"});
  const result=await (await h.ai({kind:"organizeSettings",selected:undefined})).json();
  assert.equal((await h.consistency({action:"saveSettingExtraction",sourceHash:result.sourceHash,result:JSON.parse(result.text)})).status,200);
  const data=await (await h.details()).json();
  assert.equal(data.entries[0].status,"candidate");
  assert.equal((await h.consistency({action:"acceptCandidates",ids:[data.entries[0].id]})).status,200);
  assert.equal(h.database.prepare("SELECT status FROM setting_entries LIMIT 1").get().status,"confirmed");
  const latest=(await (await h.get()).json()).projects.find(p=>p.id==="novel");
  assert.equal((await h.post({...latest,action:"updateProject",story_bible:"修改后的规则"})).status,200);
  assert.equal((await h.consistency({action:"saveSettingExtraction",sourceHash:result.sourceHash,result:JSON.parse(result.text)})).status,409);
 }finally{h.close();}
});

test("book outline and labels persist independently of chapter outlines and bodies",async()=>{
 const h=await harness();
 try{
  const old=(await (await h.get()).json()).projects.find(p=>p.id==="novel");
  assert.equal((await h.post({...old,action:"updateProject",book_outline:"开端—转折—结局",tags:"连载中，悬疑"})).status,200);
  const saved=(await (await h.get()).json()).projects.find(p=>p.id==="novel");
  assert.equal(saved.book_outline,"开端—转折—结局");assert.equal(saved.tags,"连载中，悬疑");
  assert.equal(h.database.prepare("SELECT synopsis FROM chapters WHERE id='c0'").get().synopsis,"SYNOPSIS_0");
  assert.equal((await h.ai({kind:"projectField",field:"book_outline",operation:"generate",selected:undefined,book_outline:saved.book_outline})).status,200);
  assert.ok(h.prompts.at(-1).includes("全书大纲"));
 }finally{h.close();}
});

test("reveal boundaries follow chapter IDs through insertion and distant reorder without flagging unrelated appends",async()=>{
 const h=await harness();
 try{
  const entry=(await (await h.consistency({action:"saveEntry",kind:"foreshadow",name:"暗号",content:"真相尚未揭露",reveal_position:10,status:"confirmed"})).json()).id;
  assert.equal(h.database.prepare("SELECT reveal_chapter_id FROM setting_entries WHERE id=?").get(entry).reveal_chapter_id,"c10");
  const generated=await (await h.ai({kind:"body",selected:{id:"c5"},instruction:"暗号"})).json();
  assert.ok(h.prompts.at(-1).includes("本章禁止揭露"));
  await h.post({action:"addChapter",projectId:"novel",title:"末章"});
  assert.equal(h.database.prepare("SELECT stale FROM reference_runs WHERE id=?").get(generated.runId).stale,0);
  await h.post({action:"insertOutline",projectId:"novel",afterChapterId:"",chapters:[{title:"新增开篇",synopsis:"过渡"}]});
  assert.equal(h.database.prepare("SELECT reveal_chapter_id FROM setting_entries WHERE id=?").get(entry).reveal_chapter_id,"c10");
  let rows=(await (await h.get()).json()).chapters.filter(c=>c.project_id==="novel");
  const fresh=await (await h.ai({kind:"body",selected:{id:"c5"},instruction:"暗号"})).json();
  assert.ok(h.prompts.at(-1).includes("本章禁止揭露"));
  const ordered=moveChapterId(rows.map(c=>c.id),"c10",0);
  assert.equal((await h.post({action:"reorder",projectId:"novel",ids:ordered})).status,200);
  assert.equal(h.database.prepare("SELECT stale FROM reference_runs WHERE id=?").get(fresh.runId).stale,1);
  await h.ai({kind:"body",selected:{id:"c5"},instruction:"暗号"});
  assert.ok(!h.prompts.at(-1).includes("作者秘密，本章禁止揭露"));
 }finally{h.close();}
});

test("browser batch loader rejects missing chapters instead of silently exporting partial content", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => Response.json({ chapters: [{ id: "c0" }] });
    await assert.rejects(fetchChapterBatch("novel", ["c0", "c1"], "body"), /目录已变化/);
  } finally { globalThis.fetch = original; }
});

test("P0: stale project metadata and missing versions cannot silently overwrite newer settings",async()=>{
 const h=await harness();try{
  const old=(await (await h.get()).json()).projects.find(p=>p.id==="novel");
  const a=await h.post({action:"updateProject",id:"novel",expectedProjectRevision:old.project_revision,summary:"当前概要"});assert.equal(a.status,200);
  const b=await h.post({action:"updateProject",id:"novel",expectedProjectRevision:old.project_revision,summary:"旧概要",style:"另一编辑"});assert.equal(b.status,409);
  const saved=h.database.prepare("SELECT summary,style,project_revision FROM projects WHERE id='novel'").get();
  assert.equal(saved.summary,"当前概要");assert.equal(saved.style,"");assert.equal(saved.project_revision,old.project_revision+1);
 }finally{h.close();}
});
test("P0: stale order or deletion fails atomically even for same chapter IDs",async()=>{
 const h=await harness();try{
  const ids=h.database.prepare("SELECT id FROM chapters WHERE project_id='novel' AND deleted_at IS NULL ORDER BY position,id").all().map(c=>c.id);
  const base=h.database.prepare("SELECT order_revision FROM projects WHERE id='novel'").get().order_revision;
  const next=[...ids].reverse();
  assert.equal((await h.post({action:"reorder",projectId:"novel",ids:next,expectedOrderRevision:base})).status,200);
  assert.equal((await h.post({action:"reorder",projectId:"novel",ids,expectedOrderRevision:base})).status,409);
  await savePublicProfile(h);await publishChapters(h,["c0"]);
  const count=h.database.prepare("SELECT COUNT(*) n FROM project_snapshots WHERE project_id='novel'").get().n;
  assert.equal((await h.post({action:"deleteChapter",id:"c0",expectedOrderRevision:base})).status,409);
  assert.equal(h.database.prepare("SELECT deleted_at FROM chapters WHERE id='c0'").get().deleted_at,null);
  assert.equal(h.database.prepare("SELECT visible FROM published_chapters WHERE chapter_id='c0'").get().visible,1);
  assert.equal(h.database.prepare("SELECT COUNT(*) n FROM project_snapshots WHERE project_id='novel'").get().n,count);
  assert.deepEqual(h.database.prepare("SELECT id FROM chapters WHERE project_id='novel' AND deleted_at IS NULL ORDER BY position,id").all().map(c=>c.id),next);
 }finally{h.close();}
});
test("P0: large manifests deduplicate revisions, restore chapters and structured canon, retain published snapshots",async()=>{
 const h=await harness();try{
  // 300 chapters of 4,500 Chinese characters: previously >4 MB per snapshot.
  h.database.prepare("UPDATE chapters SET body=? WHERE project_id='novel' AND deleted_at IS NULL").run("旧".repeat(4500));
  const insert=h.database.prepare("INSERT INTO chapters(id,project_id,position,title,body,updated_at) VALUES (?,?,?,?,?,?)");
  for(let i=165;i<300;i++)insert.run("large"+i,"novel",i,"第"+i+"章","旧".repeat(4500),"2026-12-30");
  const canon=await (await h.consistency({action:"saveEntry",kind:"world",name:"规则",content:"旧规则",status:"confirmed",hard:true})).json();
  assert.equal((await h.consistency({action:"saveMemory",chapterId:"c0",bodyRevision:1,summary:"旧记忆",facts:"旧事实"})).status,200);
  await savePublicProfile(h);await publishChapters(h,["c0"]);
  assert.equal((await h.post({action:"snapshotProject",projectId:"novel",reason:"large-manifest"})).status,200);
  const snap=h.database.prepare("SELECT id,payload FROM project_snapshots WHERE reason='large-manifest'").get();
  assert.equal(JSON.parse(snap.payload).format,2);
  assert.ok(Buffer.byteLength(snap.payload)<100000);
  assert.equal(h.database.prepare("SELECT COUNT(*) n FROM project_snapshot_items WHERE snapshot_id=? AND kind='chapter'").get(snap.id).n,300);
  assert.equal(h.database.prepare("SELECT COUNT(*) n FROM chapter_revision_contents WHERE project_id='novel'").get().n,300);
  assert.equal((await h.post({action:"snapshotProject",projectId:"novel",reason:"unchanged-manifest"})).status,200);
  assert.equal(h.database.prepare("SELECT COUNT(*) n FROM chapter_revision_contents WHERE project_id='novel'").get().n,300);
  assert.equal((await h.post({action:"updateChapter",id:"c0",body:"新版",expectedBodyRevision:1})).status,200);
  assert.equal((await h.consistency({action:"saveEntry",id:canon.id,version:canon.version,kind:"world",name:"规则",content:"新规则",status:"confirmed",hard:true})).status,200);
  const newer=await (await h.consistency({action:"saveEntry",kind:"world",name:"后新增",content:"新事实",status:"confirmed"})).json();
  assert.equal((await h.post({action:"restoreSnapshot",id:snap.id})).status,200);
  const chapter=h.database.prepare("SELECT body,body_revision,memory_revision FROM chapters WHERE id='c0'").get();
  assert.equal(chapter.body,"旧".repeat(4500));assert.ok(chapter.body_revision>2);assert.equal(chapter.memory_revision,chapter.body_revision);
  const memory=h.database.prepare("SELECT * FROM chapter_memories WHERE chapter_id='c0'").get();assert.equal(memory.summary,"旧记忆");assert.equal(memory.body_revision,chapter.body_revision);
  const restored=h.database.prepare("SELECT content,version FROM setting_entries WHERE id=?").get(canon.id);assert.equal(restored.content,"旧规则");assert.ok(restored.version>2);
  assert.equal(h.database.prepare("SELECT status FROM setting_entries WHERE id=?").get(newer.id).status,"ignored");
  assert.equal(h.database.prepare("SELECT body FROM published_chapters WHERE chapter_id='c0'").get().body,"旧".repeat(4500));
  assert.ok(h.database.prepare("SELECT MAX(length(CAST(body AS BLOB))) AS bytes FROM chapter_revision_contents").get().bytes<2000000);
 }finally{h.close();}
});
test("P0: canonical project values match actual AI prompt and reference snapshot",async()=>{
 const h=await harness();try{
  h.database.prepare("UPDATE projects SET summary='DB_NEW_SUMMARY',genre='科幻',style='DB_STYLE' WHERE id='novel'").run();
  const r=await h.ai({selected:{id:"c3"},summary:"CLIENT_OLD_SUMMARY",style:"CLIENT_STYLE"});
  assert.equal(r.status,200);const prompt=h.prompts.at(-1);
  assert.ok(prompt.includes("DB_NEW_SUMMARY"));assert.ok(prompt.includes("DB_STYLE"));assert.ok(!prompt.includes("CLIENT_OLD_SUMMARY"));assert.ok(!prompt.includes("CLIENT_STYLE"));
  const saved=h.database.prepare("SELECT refs FROM reference_runs WHERE project_id='novel' ORDER BY created_at DESC LIMIT 1").get();
  const source=JSON.parse(saved.refs).find(x=>x.type==="project").content;
  assert.ok(source.includes("DB_NEW_SUMMARY")&&prompt.includes(source));
 }finally{h.close();}
});

test("P0: accepting a chapter draft is atomic and idempotent",async()=>{
 const h=await harness();try{
  const r=await h.ai({selected:{id:"c0"}});assert.equal(r.status,200);const g=await r.json();
  const mutation={action:"adoptChapter",id:"c0",projectId:"novel",adoptionId:"test-adoption-1",body:"新正文",body_outline_revision:-1,runId:g.runId,expectedProjectRevision:g.projectRevision,expectedOrderRevision:g.orderRevision,expectedBodyRevision:g.bodyRevision,expectedOutlineRevision:g.outlineRevision};
  const count=h.database.prepare("SELECT COUNT(*) n FROM project_snapshots").get().n;
  // Inject a failure inside the transaction after the guarded idempotency row and snapshot.
  h.database.exec("CREATE TRIGGER fail_adopt BEFORE UPDATE OF body ON chapters WHEN NEW.id='c0' BEGIN SELECT RAISE(ABORT,'forced adoption failure'); END");
  assert.equal((await h.post(mutation)).status,503);
  assert.equal(h.database.prepare("SELECT COUNT(*) n FROM draft_adoptions").get().n,0);
  assert.equal(h.database.prepare("SELECT COUNT(*) n FROM project_snapshots").get().n,count);
  assert.equal(h.database.prepare("SELECT adopted FROM reference_runs WHERE id=?").get(g.runId).adopted,0);
  h.database.exec("DROP TRIGGER fail_adopt");
  const first=await h.post(mutation);assert.equal(first.status,200);const result=await first.json();assert.equal(result.bodyRevision,g.bodyRevision+1);
  const retry=await h.post(mutation);assert.equal(retry.status,200);assert.equal((await retry.json()).alreadyAdopted,true);
  assert.equal(h.database.prepare("SELECT COUNT(*) n FROM draft_adoptions").get().n,1);assert.equal(h.database.prepare("SELECT COUNT(*) n FROM project_snapshots").get().n,count+1);
  assert.equal(h.database.prepare("SELECT body FROM chapters WHERE id='c0'").get().body,"新正文");
  const ref=h.database.prepare("SELECT adopted,stale FROM reference_runs WHERE id=?").get(g.runId);assert.equal(ref.adopted,1);assert.equal(ref.stale,0);
  assert.equal((await h.post({...mutation,body:"其他内容"})).status,409);
 }finally{h.close();}
});
test("P0: stale context and chapter generation baselines reject without mutation",async()=>{
 const h=await harness();try{
  const r=await h.ai({selected:{id:"c1"}});assert.equal(r.status,200);const g=await r.json();
  const p=h.database.prepare("SELECT project_revision FROM projects WHERE id='novel'").get();
  assert.equal((await h.post({action:"updateProject",id:"novel",expectedProjectRevision:p.project_revision,summary:"changed"})).status,200);
  assert.equal((await h.post({action:"adoptChapter",projectId:"novel",id:"c1",adoptionId:"stale-before-adopt",body:"不许采用",runId:g.runId,expectedProjectRevision:g.projectRevision,expectedOrderRevision:g.orderRevision,expectedBodyRevision:g.bodyRevision,expectedOutlineRevision:g.outlineRevision})).status,409);
  assert.match(h.database.prepare("SELECT body FROM chapters WHERE id='c1'").get().body,/BODY_1/);
  const old=g.bodyRevision;assert.equal((await h.post({action:"updateChapter",id:"c1",body:"当前正文",expectedBodyRevision:old})).status,200);
  assert.equal((await h.ai({kind:"bodyRewrite",selected:{id:"c1"},expectedBodyRevision:old})).status,409);
 }finally{h.close();}
});
test("P0: publishing 50 long chapters writes sharded event history",async()=>{
 const h=await harness();try{
  h.database.prepare("UPDATE chapters SET body=? WHERE project_id='novel' AND position<50").run("长".repeat(16000));
  await savePublicProfile(h);await publishChapters(h,Array.from({length:50},(_,i)=>"c"+i));
  const event=h.database.prepare("SELECT id,payload FROM publication_events WHERE project_id='novel' AND revision=1").get();
  assert.equal(JSON.parse(event.payload).afterChapterIds.length,50);
  assert.ok(Buffer.byteLength(event.payload)<200000);
  assert.equal(h.database.prepare("SELECT COUNT(*) n FROM publication_event_chapters WHERE event_id=? AND side='after'").get(event.id).n,50);
  assert.equal(h.database.prepare("SELECT body FROM publication_event_chapters WHERE event_id=? AND chapter_id='c0'").get(event.id).body,"长".repeat(16000));
 }finally{h.close();}
});

function modelEvent(delta){return "data: "+JSON.stringify({choices:[{delta:{content:delta}}]})+"\n\n";}
test("P1: generation tasks replay a completed request without another provider call or quota charge",async()=>{
 const h=await harness("虚构草稿🙂");try{
  const args={kind:"body",selected:{id:"c3"},taskId:"p1-idempotent",endpoint:"https://api.deepseek.com/chat/completions",model:"deepseek-flash",key:"",stream:false};
  const first=await h.ai(args);assert.equal(first.status,200);const output=await first.json();assert.equal(output.taskId,args.taskId);
  const again=await h.ai({...args,stream:true});assert.equal(again.status,200);const sse=await again.text();assert.match(sse,/虚构草稿🙂/);assert.match(sse,/"done":true/);
  assert.equal(h.prompts.length,1);
  const overview=await (await h.tasks()).json();assert.equal(overview.quota.used,1);assert.equal(overview.quota.remaining,29);
  const saved=(await (await h.tasks("novel",args.taskId)).json()).task;assert.equal(saved.status,"completed");assert.equal(saved.text,"虚构草稿🙂");assert.equal(saved.quota_charged,1);assert.equal(saved.result.runId,output.runId);
  assert.equal((await h.ai({...args,kind:"bodyRewrite"})).status,409);
  assert.equal((await h.tasks("private",args.taskId)).status,404);
  assert.equal((await h.rawTasks.GET(new Request("https://novel.test/api/tasks?projectId=novel"))).status,401);
  const raw=h.database.prepare("SELECT * FROM generation_tasks WHERE id=?").get(args.taskId);assert.ok(!JSON.stringify(raw).includes("offline-hosted-key"));assert.ok(!JSON.stringify(raw).includes("api.deepseek.com"));
 }finally{h.close();}
});
test("P1: interrupted SSE is checkpointed, recoverable and resumes only on the same baseline",async()=>{
 let attempt=0;const prefix="未完成的测试稿🙂".repeat(400),tail="后续虚构文字";
 const h=await harness(()=>new Response(modelEvent(++attempt===1?prefix:tail)+(attempt===1?"":"data: [DONE]\n\n"),{headers:{"Content-Type":"text/event-stream"}}));
 try{
  const args={kind:"body",selected:{id:"c2"},taskId:"p1-partial",stream:true,instruction:"保持主角"};
  const first=await h.ai(args);assert.equal(first.status,200);const content=await first.text();assert.match(content,/模型输出未正常完成/);assert.ok(!content.includes('"done":true'));
  const raw=(await (await h.tasks("novel",args.taskId)).json()).task;assert.equal(raw.text,prefix);assert.equal(raw.status,"partial");assert.ok(raw.request.runId);
  assert.ok(h.database.prepare("SELECT COUNT(*) n FROM generation_task_chunks WHERE task_id=?").get(args.taskId).n>1);
  const continued=await h.ai({...args,taskId:"p1-resume",resumeTaskId:args.taskId,instruction:"不应该替换原指令"});assert.equal(continued.status,200);
  const final=await continued.text();assert.match(final,/"done":true/);
  const resumed=(await (await h.tasks("novel","p1-resume")).json()).task;
  assert.equal(resumed.text,prefix+tail);assert.equal(resumed.status,"completed");assert.equal(resumed.resume_of,args.taskId);assert.ok(h.prompts[1].includes(prefix));assert.ok(h.prompts[1].includes("保持主角"));assert.ok(!h.prompts[1].includes("不应该替换原指令"));
  assert.equal((await (await h.tasks("novel",args.taskId)).json()).task.text,prefix);
  assert.equal((await h.post({action:"updateChapter",id:"c2",body:"作者新版"})).status,200);
  assert.equal((await h.ai({...args,taskId:"p1-stale-resume",resumeTaskId:args.taskId})).status,409);
  assert.equal(h.prompts.length,2);
 }finally{h.close();}
});
test("P1: cancel prevents further checkpoint writes and preserves received prose",async()=>{
 let controller;
 const first="先保存的内容".repeat(250);
 const h=await harness(()=>new Response(new ReadableStream({start(c){controller=c;c.enqueue(new TextEncoder().encode(modelEvent(first)));}}),{headers:{"Content-Type":"text/event-stream"}}));
 try{
  const args={kind:"body",selected:{id:"c1"},taskId:"p1-cancel",stream:true};
  const response=await h.ai(args);assert.equal(response.status,200);const reader=response.body.getReader();
  await reader.read();const acknowledged=await reader.read();assert.match(new TextDecoder().decode(acknowledged.value),/先保存的内容/);
  assert.equal((await h.cancelTask(args.taskId)).status,200);
  controller.enqueue(new TextEncoder().encode(modelEvent("停止后内容")+"data: [DONE]\n\n"));controller.close();
  while(!(await reader.read()).done){}
  const saved=(await (await h.tasks("novel",args.taskId)).json()).task;assert.equal(saved.status,"cancelled");assert.equal(saved.text,first);
  assert.equal((await h.ai(args)).status,409);assert.equal(h.prompts.length,1);
 }finally{h.close();}
});
test("P1: expired task lease reports interrupted without spending another model call",async()=>{
 const h=await harness("已保存片段");try{
  await h.ai({taskId:"p1-expired",selected:{id:"c4"}});
  h.database.prepare("UPDATE generation_tasks SET status='running',lease_until=0 WHERE id='p1-expired'").run();
  const task=(await (await h.tasks("novel","p1-expired")).json()).task;assert.equal(task.status,"interrupted");assert.equal(task.text,"已保存片段");
  assert.equal((await h.ai({taskId:"p1-expired",selected:{id:"c4"}})).status,409);assert.equal(h.prompts.length,1);
 }finally{h.close();}
});

test("P1: reference index is maintained and legacy unindexed runs remain safely invalidatable",async()=>{
 const h=await harness();try{
  const generated=await (await h.ai({selected:{id:"c20"},taskId:"indexed-run"})).json();
  const run=h.database.prepare("SELECT refs,refs_indexed FROM reference_runs WHERE id=?").get(generated.runId);
  assert.equal(run.refs_indexed,1);
  assert.equal(h.database.prepare("SELECT COUNT(*) n FROM reference_items WHERE run_id=?").get(generated.runId).n,JSON.parse(run.refs).length);
  // Recreate legacy rows with the same snapshot and no index; both fallback and backfill work.
  const copy=h.database.prepare("INSERT INTO reference_runs(id,project_id,chapter_id,kind,snapshot,refs,created_at) SELECT ?,project_id,chapter_id,kind,snapshot,refs,created_at FROM reference_runs WHERE id=?");
  copy.run("legacy-index-target",generated.runId);
  const indexed=await (await h.consistency({action:"indexReferences"})).json();assert.equal(indexed.indexed,1);assert.equal(indexed.remaining,0);
  assert.equal(h.database.prepare("SELECT refs_indexed FROM reference_runs WHERE id='legacy-index-target'").get().refs_indexed,1);
  copy.run("legacy-unindexed",generated.runId);
  assert.equal((await h.post({action:"updateChapter",id:"c19",synopsis:"前章新章纲"})).status,200);
  for(const id of [generated.runId,"legacy-index-target","legacy-unindexed"])assert.equal(h.database.prepare("SELECT stale FROM reference_runs WHERE id=?").get(id).stale,1);
 }finally{h.close();}
});
test("P1: bounded retrieval includes an explicitly relevant old memory in a 1000-chapter book and excludes future events",async()=>{
 const h=await harness();try{
  const insert=h.database.prepare("INSERT INTO chapters (id,project_id,position,title,synopsis,body,memory,memory_revision,updated_at) VALUES (?,?,?,?,?,?,?,1,?)");
  for(let i=165;i<1000;i++)insert.run("long"+i,"novel",i,"长篇"+i,"本章一般事件","前文末段","普通事实"+i,"2026-12-30");
  h.database.prepare("UPDATE chapters SET memory='远期钥匙关键证据_第一章',memory_revision=body_revision WHERE id='c0'").run();
  h.database.prepare("UPDATE chapters SET memory='远期钥匙未来答案_禁止提前',memory_revision=body_revision WHERE id='long999'").run();
  const s=await h.consistency({action:"saveEntry",kind:"foreshadow",name:"远期钥匙",content:"尚有伏笔",status:"confirmed"});assert.equal(s.status,200);
  const r=await h.ai({selected:{id:"long900"},instruction:"远期钥匙",taskId:"long-memory-retrieval"});assert.equal(r.status,200);
  const generated=await r.json(),prompt=h.prompts.at(-1);
  assert.ok(prompt.includes("远期钥匙关键证据_第一章"));assert.ok(!prompt.includes("远期钥匙未来答案_禁止提前"));
  const refs=JSON.parse(h.database.prepare("SELECT refs FROM reference_runs WHERE id=?").get(generated.runId).refs);
  assert.ok(refs.some(x=>x.id==="c0"&&x.type==="legacyMemory"));assert.ok(refs.filter(x=>["memory","legacyMemory"].includes(x.type)).length<=52);
 }finally{h.close();}
});
test("P1: scoped canon distinguishes character states, plans, foreshadow stage and evidence range",async()=>{
 const h=await harness();try{
  const older={action:"saveEntry",kind:"character",name:"林舟",content:"早期身份_MARK",status:"confirmed",effective_from_chapter_id:"c0",effective_until_chapter_id:"c4"};
  const later={...older,content:"后期身份_MARK",effective_from_chapter_id:"c5",effective_until_chapter_id:null};
  const [a,b]=[await h.consistency(older),await h.consistency(later)];assert.equal(a.status,200);assert.equal(b.status,200);
  assert.equal((await h.consistency({action:"saveEntry",kind:"foreshadow",name:"密盒",content:"计划未来回收_PLAN",status:"confirmed",fact_state:"plan",foreshadow_stage:"planned"})).status,200);
  await h.ai({selected:{id:"c3"},instruction:"林舟 密盒",taskId:"early-scope"});assert.ok(h.prompts.at(-1).includes("早期身份_MARK"));assert.ok(!h.prompts.at(-1).includes("后期身份_MARK"));assert.ok(h.prompts.at(-1).includes("作者规划，非已发生事实"));
  await h.ai({selected:{id:"c8"},instruction:"林舟",taskId:"late-scope"});assert.ok(h.prompts.at(-1).includes("后期身份_MARK"));assert.ok(!h.prompts.at(-1).includes("早期身份_MARK"));
  assert.equal((await h.consistency({action:"saveEntry",kind:"foreshadow",name:"密盒",content:"已经回收",status:"confirmed",foreshadow_stage:"resolved"})).status,400);
  assert.equal((await h.consistency({action:"saveExtraction",chapterId:"c7",bodyRevision:1,result:{summary:"摘要",facts:"事实",candidates:[{kind:"foreshadow",name:"秘密",content:"伏笔回收_FACT",evidence:"BODY_7",foreshadow_stage:"resolved"}]}})).status,200);
  const entry=h.database.prepare("SELECT * FROM setting_entries WHERE name='秘密'").get();assert.equal(entry.effective_from_chapter_id,"c7");assert.equal(entry.evidence_start,0);assert.equal(entry.evidence_end,6);assert.equal(entry.foreshadow_stage,"resolved");
  assert.equal((await h.consistency({action:"acceptCandidates",ids:[entry.id]})).status,200);
  await h.ai({selected:{id:"c6"},instruction:"秘密",taskId:"before-reveal"});assert.ok(!h.prompts.at(-1).includes("伏笔回收_FACT"));
  await h.ai({selected:{id:"c7"},instruction:"秘密",taskId:"after-reveal"});assert.ok(h.prompts.at(-1).includes("伏笔回收_FACT"));
  assert.equal((await h.post({action:"snapshotProject",projectId:"novel",reason:"temporal-test"})).status,200);
  const snap=h.database.prepare("SELECT id FROM project_snapshots WHERE reason='temporal-test'").get();
  const current=h.database.prepare("SELECT * FROM setting_entries WHERE id=?").get(entry.id);
  assert.equal((await h.consistency({action:"saveEntry",...current,aliases:[],foreshadow_stage:"open",effective_from_chapter_id:"c8"})).status,200);
  assert.equal((await h.post({action:"restoreSnapshot",id:snap.id})).status,200);
  const restored=h.database.prepare("SELECT * FROM setting_entries WHERE id=?").get(entry.id);assert.equal(restored.foreshadow_stage,"resolved");assert.equal(restored.effective_from_chapter_id,"c7");assert.equal(restored.evidence_start,0);
 }finally{h.close();}
});
test("P1: scan progress refuses a stale check even if body revision is unchanged",async()=>{
 const h=await harness('{"findings":[]}');try{
  const rule=await (await h.consistency({action:"saveEntry",kind:"world",name:"世界",content:"旧规则",hard:true,status:"confirmed"})).json();
  const job=await (await h.consistency({action:"createJob",kind:"scan",start:1,end:1})).json();
  await h.consistency({action:"jobState",id:job.id,status:"running",owner:"scan"});
  const body=h.database.prepare("SELECT body FROM chapters WHERE id='c0'").get().body;
  const r=await h.ai({kind:"checkDraft",selected:{id:"c0"},draft:body,taskId:"scan-c0"});assert.equal(r.status,200);
  assert.equal((await h.consistency({action:"jobProgress",id:job.id,chapterId:"c0",bodyRevision:1,owner:"scan"})).status,200);
  assert.equal((await h.consistency({action:"saveEntry",id:rule.id,version:rule.version,kind:"world",name:"世界",content:"新规则",hard:true,status:"confirmed"})).status,200);
  assert.equal((await h.consistency({action:"jobProgress",id:job.id,chapterId:"c0",bodyRevision:1,owner:"scan"})).status,409);
 }finally{h.close();}
});

test("P1: short streamed fragment is checkpointed on a timer even when provider stalls; actual usage is retained",async()=>{
 let controller;
 const h=await harness(()=>new Response(new ReadableStream({start(c){controller=c;c.enqueue(new TextEncoder().encode(modelEvent("短片段🙂")));}}),{headers:{"Content-Type":"text/event-stream"}}));try{
  const r=await h.ai({taskId:"p1-timer",selected:{id:"c5"},stream:true});
  const reader=r.body.getReader();await reader.read();const delta=await reader.read();assert.match(new TextDecoder().decode(delta.value),/短片段🙂/);
  const checkpoint=(await (await h.tasks("novel","p1-timer")).json()).task;assert.equal(checkpoint.text,"短片段🙂");assert.equal(checkpoint.status,"running");
  controller.enqueue(new TextEncoder().encode('data: {"choices":[],"usage":{"prompt_tokens":321,"completion_tokens":7,"total_tokens":328}}\n\ndata: [DONE]\n\n'));
  controller.close();while(!(await reader.read()).done){}
  const done=(await (await h.tasks("novel","p1-timer")).json()).task;assert.equal(done.status,"completed");assert.deepEqual(done.usage,{inputTokens:321,outputTokens:7,totalTokens:328});
 }finally{h.close();}
});

test("P2: fixed export uses immutable ordered chapters even after cross-device edits",async()=>{
 const h=await harness();try{
  const result=await h.createExport();assert.equal(result.status,200);const {manifest}=await result.json();await validateExportManifest(manifest);
  assert.equal(manifest.chapterCount,165);assert.equal(manifest.chapters[0].id,"c0");
  const first=(await (await h.exportBatch(manifest.snapshotId,["c0","c1"])).json()).chapters;await validateExportBatch(manifest.chapters.slice(0,2),first);
  assert.equal((await h.post({action:"updateChapter",id:"c2",body:"未同步的新正文"})).status,200);
  const current=h.database.prepare("SELECT project_revision FROM projects WHERE id='novel'").get();assert.equal((await h.post({action:"updateProject",id:"novel",expectedProjectRevision:current.project_revision,title:"新版标题"})).status,200);
  const second=(await (await h.exportBatch(manifest.snapshotId,["c2","c3"])).json()).chapters;await validateExportBatch(manifest.chapters.slice(2,4),second);
  assert.match(second[0].body,/BODY_2/);assert.ok(!second[0].body.includes("未同步的新正文"));
  const reread=(await (await h.exportBatch(manifest.snapshotId)).json()).manifest;assert.equal(reread.manifestHash,manifest.manifestHash);assert.notEqual(reread.project.title,"新版标题");
  const tampered=[{...second[0],body:"修改"},second[1]];await assert.rejects(validateExportBatch(manifest.chapters.slice(2,4),tampered));
  assert.match(markdownHeader(manifest),/章数: 165/);assert.match(markdownChapter(second[0],2),/第3章/);
  assert.equal((await h.exportBatch(manifest.snapshotId,["foreign"])).status,409);
  assert.equal((await h.exportBatch(manifest.snapshotId,["c0"],"private")).status,404);
  assert.equal((await h.rawExport.GET(new Request("https://novel.test/api/export?projectId=novel"))).status,401);
  const fresh=(await (await h.createExport()).json()).manifest;assert.notEqual(fresh.manifestHash,manifest.manifestHash);
  assert.equal((await (await h.exportBatch(fresh.snapshotId,["c2"])).json()).chapters[0].body,"未同步的新正文");
 }finally{h.close();}
});
test("P2: rollback preview restores the exact reader release without touching private draft, profile or history",async()=>{
 const h=await harness();try{
  await savePublicProfile(h);await publishChapters(h,["c0","c1"]);
  const initial=h.database.prepare("SELECT body FROM published_chapters WHERE chapter_id='c0'").get().body;
  assert.equal((await h.post({action:"updateChapter",id:"c0",body:"作者的新稿"})).status,200);
  await savePublicProfile(h,{title:"新版公开名"});await publishChapters(h,["c0","c2"]);
  const before=(await (await h.publicationInfo()).json());assert.equal(before.releases.length,2);
  const prep=await h.publication({action:"previewRollback",targetRevision:1});assert.equal(prep.status,200);const plan=await prep.json();assert.equal(plan.fromRevision,2);assert.equal(plan.counts.hide,1);assert.equal(plan.counts.replace,1);assert.deepEqual(plan.order.map(c=>c.id),["c0","c1"]);
  assert.equal((await (await h.library({view:"chapter",id:"novel",chapterId:"c0"})).json()).chapter.body,"作者的新稿");
  // Simulate another successful publish after preview. Old token must be refused.
  await savePublicProfile(h,{intro:"最新公开简介"});await publishChapters(h,[]);
  assert.equal((await h.publication({action:"rollback",targetRevision:1,token:plan.token})).status,409);
  const fresh=(await (await h.publication({action:"previewRollback",targetRevision:1})).json());
  const result=await h.publication({action:"rollback",targetRevision:1,token:fresh.token});assert.equal(result.status,200);assert.equal((await result.json()).revision,4);
  const restored=(await (await h.library({view:"book",id:"novel"})).json());assert.equal(restored.book.title,"失眠警戒");assert.deepEqual(restored.chapters.map(c=>c.id),["c0","c1"]);
  assert.equal((await (await h.library({view:"chapter",id:"novel",chapterId:"c0"})).json()).chapter.body,initial);
  assert.equal((await h.library({view:"chapter",id:"novel",chapterId:"c2"})).status,404);
  assert.equal(h.database.prepare("SELECT body FROM chapters WHERE id='c0'").get().body,"作者的新稿");
  assert.equal(h.database.prepare("SELECT intro FROM publication_profiles WHERE project_id='novel'").get().intro,"最新公开简介");
  assert.equal(h.database.prepare("SELECT event FROM publication_events WHERE project_id='novel' AND revision=4").get().event,"rollback");
  assert.equal(h.database.prepare("SELECT COUNT(*) n FROM publication_releases WHERE project_id='novel'").get().n,4);
  assert.equal(h.database.prepare("SELECT COUNT(*) n FROM publication_release_contents WHERE project_id='novel' AND chapter_id='c0'").get().n,2);
 }finally{h.close();}
});
test("P2: restoring deleted private chapters requires explicit re-publication confirmation; rollback is atomic",async()=>{
 const h=await harness();try{
  await savePublicProfile(h);await publishChapters(h,["c0","c1"]);
  assert.equal((await h.post({action:"deleteChapter",id:"c0"})).status,200);
  assert.equal((await h.library({view:"chapter",id:"novel",chapterId:"c0"})).status,404);
  const preview=(await (await h.publication({action:"previewRollback",targetRevision:1})).json());
  assert.deepEqual(preview.removedPrivate.map(c=>c.id),["c0"]);
  assert.equal((await h.publication({action:"rollback",targetRevision:1,token:preview.token})).status,409);
  h.database.exec("CREATE TRIGGER fail_rollback BEFORE UPDATE OF body ON published_chapters WHEN NEW.chapter_id='c0' BEGIN SELECT RAISE(ABORT,'rollback test failure'); END");
  assert.notEqual((await h.publication({action:"rollback",targetRevision:1,token:preview.token,confirmRemoved:true})).status,200);
  assert.equal(h.database.prepare("SELECT revision FROM published_books WHERE project_id='novel'").get().revision,2);
  assert.equal(h.database.prepare("SELECT COUNT(*) n FROM publication_events WHERE project_id='novel'").get().n,2);
  h.database.exec("DROP TRIGGER fail_rollback");
  assert.equal((await h.publication({action:"rollback",targetRevision:1,token:preview.token,confirmRemoved:true})).status,200);
  assert.equal((await h.library({view:"chapter",id:"novel",chapterId:"c0"})).status,200);
  assert.ok(h.database.prepare("SELECT deleted_at FROM chapters WHERE id='c0'").get().deleted_at);
 }finally{h.close();}
});
test("P2: legacy publication gets current baseline but does not invent missing historical releases",async()=>{
 const h=await harness();try{
  await savePublicProfile(h);await publishChapters(h,["c0"]);await publishChapters(h,["c1"]);
  // Simulate a pre-migration site with event history but no captured releases.
  h.database.prepare("DELETE FROM publication_release_items").run();h.database.prepare("DELETE FROM publication_releases").run();h.database.prepare("DELETE FROM publication_release_contents").run();
  assert.notEqual((await h.publication({action:"previewRollback",targetRevision:1})).status,200);
  assert.equal((await h.publication({action:"captureRelease"})).status,200);
  assert.equal((await h.publication({action:"captureRelease"})).status,200);
  assert.equal(h.database.prepare("SELECT COUNT(*) n FROM publication_releases").get().n,1);
  await h.publication({action:"unpublishChapter",chapterId:"c1"});
  const preview=await h.publication({action:"previewRollback",targetRevision:2});assert.equal(preview.status,200);
  assert.equal((await h.publication({action:"rollback",targetRevision:2,token:(await preview.json()).token})).status,200);
  assert.equal((await h.library({view:"chapter",id:"novel",chapterId:"c1"})).status,200);
 }finally{h.close();}
});

test("P2: complete local JSONL project archive verifies, restores history, excludes unrelated work and refuses tamper/overwrite",async()=>{
 const h=await harness(),dir=await mkdtemp(path.join(os.tmpdir(),"paper-backup-fixture-"));try{
  await savePublicProfile(h);await publishChapters(h,["c0"]);
  const gen=await h.ai({selected:{id:"c0"},taskId:"backup-fixture-task"});assert.equal(gen.status,200);
  await h.post({action:"saveDraft",projectId:"novel",kind:"body",content:"备份虚构草稿_MARK"});
  await h.consistency({action:"saveEntry",kind:"world",name:"虚构规则",content:"RULE_BACKUP_MARK",status:"confirmed"});
  await h.post({action:"snapshotProject",projectId:"novel",reason:"backup-fixture"});
  await h.post({action:"deleteChapter",id:"c1"});
  const source=path.join(dir,"source.sqlite"),archive=path.join(dir,"project.jsonl"),restored=path.join(dir,"restored.sqlite");
  h.database.exec("VACUUM INTO '"+source.replaceAll("'","''")+"'");
  const run=(...args)=>JSON.parse(execFileSync(process.execPath,["--experimental-sqlite",path.join(root,"scripts/project-backup.mjs"),...args],{encoding:"utf8",stdio:["ignore","pipe","pipe"]}));
  const saved=run("backup",source,"novel",archive);assert.equal(saved.ok,true);assert.equal(saved.counts.projects,1);
  assert.ok(saved.counts.generation_tasks>0&&saved.counts.publication_releases>0&&saved.counts.project_snapshot_items>0&&saved.counts.reference_items>0);
  const verified=run("verify",archive);assert.equal(verified.verified,true);assert.equal(verified.restored,null);
  const result=run("restore",archive,restored);assert.equal(result.verified,true);
  assert.equal((await stat(restored)).mode&0o777,0o600);
  const db=new DatabaseSync(restored,{readOnly:true});try{
   assert.equal(db.prepare("SELECT COUNT(*) n FROM projects").get().n,1);assert.equal(db.prepare("SELECT id FROM projects").get().id,"novel");
   assert.equal(db.prepare("SELECT content FROM setting_entries WHERE name='虚构规则'").get().content,"RULE_BACKUP_MARK");
   assert.ok(db.prepare("SELECT deleted_at FROM chapters WHERE id='c1'").get().deleted_at);
   assert.equal(db.prepare("SELECT content FROM generation_drafts WHERE content LIKE '%MARK'").get().content,"备份虚构草稿_MARK");
   assert.equal(db.prepare("SELECT body FROM published_chapters WHERE chapter_id='c0'").get().body,h.database.prepare("SELECT body FROM published_chapters WHERE chapter_id='c0'").get().body);
   assert.equal(db.prepare("SELECT COUNT(*) n FROM publication_release_items").get().n,saved.counts.publication_release_items);
   assert.equal(db.prepare("SELECT COUNT(*) n FROM reference_runs").get().n,saved.counts.reference_runs);
   assert.equal(db.prepare("SELECT COUNT(*) n FROM admin_attempts").get().n,0);
   assert.equal(db.prepare("SELECT COUNT(*) n FROM generation_quota").get().n,0);
  }finally{db.close();}
  assert.throws(()=>run("restore",archive,restored));
  const tampered=path.join(dir,"tampered.jsonl"),badTarget=path.join(dir,"bad.sqlite");
  await writeFile(tampered,(await readFile(archive,"utf8")).replace("RULE_BACKUP_MARK","TAMPERED_RULE"));
  assert.throws(()=>run("restore",tampered,badTarget));await assert.rejects(stat(badTarget));
 }finally{h.close();await rm(dir,{recursive:true,force:true});}
});

test("P2: selective outline plan keeps stable chapter IDs, body and reader snapshots",async()=>{
 const h=await harness('[{"title":"第一章 新开端","synopsis":"不同的第一章"},{"title":"后续","synopsis":"不同的第二章"}]');try{
  await savePublicProfile(h);await publishChapters(h,["c0","c1"]);
  const generated=await (await h.ai({kind:"outline",selected:undefined,count:2,taskId:"outline-plan-fixture"})).json();
  assert.equal(generated.outlineBaselines.length,100);
  const payload={projectId:"novel",chapters:generated.chapters,outlineBaselines:generated.outlineBaselines,expectedProjectRevision:generated.projectRevision,expectedOrderRevision:generated.orderRevision,runId:generated.runId};
  const preview=await h.post({action:"previewOutlinePlan",...payload});assert.equal(preview.status,200);const plan=await preview.json();
  assert.equal(plan.changes[0].hasBody,true);assert.equal(plan.retained,163);
  const before=h.database.prepare("SELECT id,title,body,outline_revision FROM chapters WHERE project_id='novel' AND deleted_at IS NULL ORDER BY position").all();
  const result=await h.post({action:"applyOutlinePlan",...payload,token:plan.token,selectedIndices:[0]});assert.equal(result.status,200);
  const after=h.database.prepare("SELECT id,title,body,outline_revision FROM chapters WHERE project_id='novel' AND deleted_at IS NULL ORDER BY position").all();
  assert.deepEqual(after.map(c=>[c.id,c.body]),before.map(c=>[c.id,c.body]));
  assert.equal(after[0].title,"新开端");assert.equal(after[0].outline_revision,before[0].outline_revision+1);assert.equal(after[1].title,before[1].title);
  assert.equal(h.database.prepare("SELECT continuity_review FROM chapters WHERE id='c0'").get().continuity_review,1);
  assert.equal(h.database.prepare("SELECT title FROM published_chapters WHERE chapter_id='c0'").get().title,before[0].title);
  assert.equal(h.database.prepare("SELECT adopted FROM reference_runs WHERE id=?").get(generated.runId).adopted,1);
  assert.equal((await h.post({action:"applyOutlinePlan",...payload,token:plan.token,selectedIndices:[0,1]})).status,409);
 }finally{h.close();}
});
test("P2: new outline can append selected chapters and stale preview never replaces an edited chapter",async()=>{
 const h=await harness('[{"title":"甲","synopsis":"第一章"},{"title":"乙","synopsis":"第二章"},{"title":"丙","synopsis":"第三章"}]');try{
  const {id}=await (await h.post({action:"createProject",title:"空白项目"})).json();
  const generated=await (await h.ai({projectId:id,kind:"outline",selected:undefined,count:3,taskId:"empty-outline-fixture"})).json();
  const payload={projectId:id,chapters:generated.chapters,outlineBaselines:generated.outlineBaselines,expectedProjectRevision:generated.projectRevision,expectedOrderRevision:generated.orderRevision,runId:generated.runId};
  const plan=await (await h.post({action:"previewOutlinePlan",...payload})).json();
  assert.equal((await h.post({action:"applyOutlinePlan",...payload,token:plan.token,selectedIndices:[0,2]})).status,200);
  assert.deepEqual(h.database.prepare("SELECT title,position FROM chapters WHERE project_id=? ORDER BY position").all(id).map(c=>[c.title,c.position]),[["甲",0],["丙",1]]);
  const generated2=await (await h.ai({kind:"outline",selected:undefined,count:3,taskId:"stale-outline-fixture"})).json();
  const next={projectId:"novel",chapters:generated2.chapters,outlineBaselines:generated2.outlineBaselines,expectedProjectRevision:generated2.projectRevision,expectedOrderRevision:generated2.orderRevision,runId:generated2.runId};
  const plan2=await (await h.post({action:"previewOutlinePlan",...next})).json();
  assert.equal((await h.post({action:"updateChapter",id:"c1",body:"作者同期手稿"})).status,200);
  assert.equal((await h.post({action:"applyOutlinePlan",...next,token:plan2.token,selectedIndices:[0,1]})).status,409);
  assert.equal(h.database.prepare("SELECT body FROM chapters WHERE id='c1'").get().body,"作者同期手稿");
  assert.equal(h.database.prepare("SELECT title FROM chapters WHERE id='c0'").get().title,"CHAPTER_0");
 }finally{h.close();}
});
test("P2: paragraph choices preserve every selected character and original line ending",()=>{
 const before="序言\r\n甲段🙂\n\n保持行\n乙段\n结尾",after="序言\r\n甲段新🙂\n\n保持行\n乙段新\n结尾";
 const hunks=paragraphDiff(before,after),changed=hunks.flatMap((h,i)=>h.changed?[i]:[]);
 assert.equal(changed.length,2);assert.equal(applyParagraphChoices(hunks,changed),after);assert.equal(applyParagraphChoices(hunks,[]),before);
 assert.equal(applyParagraphChoices(hunks,[changed[0]]),"序言\r\n甲段新🙂\n\n保持行\n乙段\n结尾");
 const longA="L\n".repeat(600)+"尾部A",longB="L\n".repeat(600)+"尾部B";const long=paragraphDiff(longA,longB);
 assert.equal(applyParagraphChoices(long,[]),longA);assert.equal(applyParagraphChoices(long,long.flatMap((h,i)=>h.changed?[i]:[])),longB);
});
