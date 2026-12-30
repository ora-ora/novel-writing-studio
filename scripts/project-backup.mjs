#!/usr/bin/env node
// Project-scoped, point-in-time backup for an authorized *local* SQLite copy.
// This deliberately has no remote/D1 credentials, production endpoints or
// overwrite option. Restore always verifies into a newly created database.
import {DatabaseSync} from "node:sqlite";
import {createHash} from "node:crypto";
import {createReadStream,existsSync,statSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,openSync,closeSync,writeSync,fsyncSync,chmodSync,linkSync,rmSync} from "node:fs";
import readline from "node:readline";
import path from "node:path";
import os from "node:os";
import {fileURLToPath} from "node:url";
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
const format="zhijian-project-jsonl-v1";
const migrationDir=path.join(root,"drizzle");
const migrations=readdirSync(migrationDir).filter(f=>/^\d+.*\.sql$/.test(f)).sort().map(name=>({name,sha256:createHash("sha256").update(readFileSync(path.join(migrationDir,name))).digest("hex")}));
const direct=table=>`SELECT t.* FROM "${table}" t WHERE t.project_id=?`;
const scopes=[
 ["projects","SELECT t.* FROM projects t WHERE t.id=?"],
 ...["chapters","characters","lore_cards","project_snapshots","chapter_revision_contents"].map(t=>[t,direct(t)]),
 ["project_snapshot_items","SELECT t.* FROM project_snapshot_items t JOIN project_snapshots p ON p.id=t.snapshot_id WHERE p.project_id=?"],
 ...["generation_drafts","setting_entries"].map(t=>[t,direct(t)]),
 ["setting_versions","SELECT t.* FROM setting_versions t JOIN setting_entries p ON p.id=t.entry_id WHERE p.project_id=?"],
 ...["chapter_memories","reference_runs","reference_items","consistency_checks","extraction_jobs","draft_adoptions","generation_tasks"].map(t=>[t,direct(t)]),
 ["generation_task_chunks","SELECT t.* FROM generation_task_chunks t JOIN generation_tasks p ON p.id=t.task_id WHERE p.project_id=?"],
 ...["publication_profiles","published_books","published_chapters","publication_events"].map(t=>[t,direct(t)]),
 ["publication_event_chapters","SELECT t.* FROM publication_event_chapters t JOIN publication_events p ON p.id=t.event_id WHERE p.project_id=?"],
 ...["publication_releases","publication_release_contents"].map(t=>[t,direct(t)]),
 ["publication_release_items","SELECT t.* FROM publication_release_items t JOIN publication_releases p ON p.id=t.release_id WHERE p.project_id=?"]
];
const allowed=new Map(scopes);
const q=name=>'"'+name.replaceAll('"','""')+'"';
const sha=()=>createHash("sha256");
const columns=(db,t)=>db.prepare("PRAGMA table_info("+q(t)+")").all();
function createEmpty(file){
 const db=new DatabaseSync(file);
 try{db.exec("PRAGMA foreign_keys=ON; PRAGMA journal_mode=DELETE;");
  for(const m of migrations)db.exec(readFileSync(path.join(migrationDir,m.name),"utf8"));
  db.exec("PRAGMA foreign_keys=ON");return db;
 }catch(e){db.close();throw e;}
}
function currentSchema(){
 const db=createEmpty(":memory:");
 try{return new Map(scopes.map(([t])=>[t,columns(db,t).map(c=>[c.name,c.type]) ]));}finally{db.close();}
}
function schemaCheck(db,expected){
 for(const [table,cols] of expected)if(JSON.stringify(columns(db,table).map(c=>[c.name,c.type]))!==JSON.stringify(cols))throw new Error("本地数据库结构与当前迁移不匹配："+table);
}
function writeAll(fd,buffer){let offset=0;while(offset<buffer.length)offset+=writeSync(fd,buffer,offset,buffer.length-offset);}
function assertNew(file){if(existsSync(file))throw new Error("目标文件已存在；为保护数据，不会覆盖");}
function rowValueCheck(value){if(value===null||typeof value==="string"||typeof value==="number"&&Number.isSafeInteger(value))return;throw new Error("不支持的字段数据类型");}
function backup(source,projectId,destination){
 if(!existsSync(source)||!statSync(source).isFile())throw new Error("源 SQLite 文件不存在");
 assertNew(destination);const output=path.resolve(destination);mkdirSync(path.dirname(output),{recursive:true});
 const temp=mkdtempSync(path.join(path.dirname(output),".zhijian-backup-")),file=path.join(temp,"archive.jsonl");
 const db=new DatabaseSync(source,{readOnly:true}),fd=openSync(file,"wx",0o600);
 try{
  schemaCheck(db,currentSchema());db.exec("BEGIN");
  if(!db.prepare("SELECT id FROM projects WHERE id=?").get(projectId))throw new Error("源数据库没有该作品");
  const digest=sha(),counts={},tableHashes={};
  function line(obj,include=true){const bytes=Buffer.from(JSON.stringify(obj)+"\n","utf8");writeAll(fd,bytes);if(include)digest.update(bytes);return bytes;}
  line({format,projectId,createdAt:new Date().toISOString(),migrations,tables:scopes.map(([t])=>t)});
  for(const [table,scope] of scopes){
   const keys=columns(db,table).filter(c=>c.pk).sort((a,b)=>a.pk-b.pk).map(c=>"t."+q(c.name));
   const hash=sha();let count=0;
   for(const row of db.prepare(scope+(keys.length?" ORDER BY "+keys.join(","):"")).iterate(projectId)){
    for(const value of Object.values(row))rowValueCheck(value);
    hash.update(line({table,row}));count++;
   }
   counts[table]=count;tableHashes[table]=hash.digest("hex");
  }
  line({footer:true,counts,tableHashes,sha256:digest.digest("hex")},false);
  db.exec("COMMIT");fsyncSync(fd);closeSync(fd);
  // Atomic, no-clobber publication of the freshly written archive.
  linkSync(file,output);console.log(JSON.stringify({ok:true,format,projectId,counts,path:output}));
 }finally{try{db.close();}catch{}try{closeSync(fd);}catch{}rmSync(temp,{recursive:true,force:true});}
}
async function restore(archive,destination){
 if(!existsSync(archive)||!statSync(archive).isFile())throw new Error("备份文件不存在");
 const target=destination?path.resolve(destination):null;
 if(target){assertNew(target);mkdirSync(path.dirname(target),{recursive:true});}
 const temp=mkdtempSync(path.join(target?path.dirname(target):os.tmpdir(),".zhijian-verify-"));
 const dbFile=path.join(temp,"restored.sqlite"),db=createEmpty(dbFile);chmodSync(dbFile,0o600);
 let header=null,footer=null,tableAt=-1,projectId="";
 const counts=Object.fromEntries(scopes.map(([table])=>[table,0]));
 const hashes=new Map(scopes.map(([table])=>[table,sha()]));
 const digest=sha(),statements=new Map();
 try{
  db.exec("BEGIN");
  for await(const line of readline.createInterface({input:createReadStream(archive),crlfDelay:Infinity})){
   if(!line||Buffer.byteLength(line)>16*1024*1024)throw new Error("备份记录为空或超过安全大小");
   let item;try{item=JSON.parse(line);}catch{throw new Error("备份 JSON 记录损坏");}
   if(footer)throw new Error("备份结束标记后仍有额外记录");
   if(!header){
    header=item;projectId=String(item.projectId||"");
    if(item.format!==format||!projectId||projectId.length>200||JSON.stringify(item.migrations)!==JSON.stringify(migrations)||JSON.stringify(item.tables)!==JSON.stringify(scopes.map(([table])=>table)))throw new Error("备份格式或迁移版本不匹配；使用对应源码版本恢复");
    digest.update(line+"\n");continue;
   }
   if(item.footer===true){footer=item;continue;}
   const index=scopes.findIndex(([table])=>table===item.table);
   if(index<0||index<tableAt||!item.row||typeof item.row!=="object"||Array.isArray(item.row))throw new Error("备份记录的表或顺序无效");
   tableAt=index;const table=item.table,cols=columns(db,table).map(c=>c.name);
   if(Object.keys(item.row).length!==cols.length||!cols.every(c=>Object.hasOwn(item.row,c)))throw new Error("备份字段不匹配："+table);
   for(const c of cols)rowValueCheck(item.row[c]);
   if(!statements.has(table))statements.set(table,db.prepare("INSERT INTO "+q(table)+"("+cols.map(q).join(",")+") VALUES ("+cols.map(()=>"?").join(",")+")"));
   statements.get(table).run(...cols.map(c=>item.row[c]));counts[table]++;
   hashes.get(table).update(line+"\n");digest.update(line+"\n");
  }
  if(!header||!footer||footer.sha256!==digest.digest("hex"))throw new Error("备份全文校验失败，未恢复任何目标文件");
  for(const [table,scope] of scopes){
   if(footer.counts?.[table]!==counts[table]||footer.tableHashes?.[table]!==hashes.get(table).digest("hex"))throw new Error("备份表校验失败："+table);
   const inside=db.prepare("SELECT COUNT(*) n FROM ("+scope+")").get(projectId).n,total=db.prepare("SELECT COUNT(*) n FROM "+q(table)).get().n;
   if(inside!==total||total!==counts[table])throw new Error("备份作品归属或行数校验失败："+table);
  }
  if(counts.projects!==1||db.prepare("PRAGMA foreign_key_check").all().length||db.prepare("PRAGMA integrity_check").get().integrity_check!=="ok")throw new Error("恢复完整性校验失败");
  db.exec("COMMIT");db.close();
  if(target)linkSync(dbFile,target);
  console.log(JSON.stringify({ok:true,verified:true,projectId,counts,restored:target||null,sha256:footer.sha256}));
 }finally{try{db.close();}catch{}rmSync(temp,{recursive:true,force:true});}
}
try{
 const [mode,a,b,c,...extra]=process.argv.slice(2);
 if(extra.length)throw new Error("参数过多");
 if(mode==="backup"&&a&&b&&c)backup(a,b,c);
 else if(mode==="verify"&&a&&!b&&!c)await restore(a,null);
 else if(mode==="restore"&&a&&b&&!c)await restore(a,b);
 else throw new Error("用法：backup <本地SQLite> <作品ID> <新备份.jsonl> | verify <备份.jsonl> | restore <备份.jsonl> <全新本地SQLite>");
}catch(e){console.error(e instanceof Error?e.message:"备份或恢复失败");process.exitCode=1;}
