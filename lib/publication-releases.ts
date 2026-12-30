import {fingerprint} from "./longform";
type Book={project_id:string;title:string;author:string;intro:string;tags:string;status:string;cover:string;visible:number;revision:number;published_at:string;updated_at:string};
type Release={id:string;project_id:string;revision:number;book_payload:string;capture_token:string;created_at:string};
type Item={chapter_id:string;title:string;source_hash:string;position:number;visible:number;chapter_revision:number;active:number;published_at:string;updated_at:string};
const bookFields="project_id title author intro tags status cover visible revision published_at updated_at";
const bookJSON="json_object("+bookFields.split(" ").map(f=>"'"+f+"',b."+f).join(",")+")";
const releaseId=(projectId:string,revision:number)=>projectId+":"+revision;
export function captureReleaseStatements(db:D1Database,projectId:string,revision:number,time=new Date().toISOString()){
 const id=releaseId(projectId,revision),nonce=crypto.randomUUID();
 // The nonce ties item insertion to this specific capture. A repeated call
 // cannot append new items into an existing immutable release.
 return [
  db.prepare("INSERT OR IGNORE INTO publication_releases(id,project_id,revision,book_payload,capture_token,created_at) SELECT ?,b.project_id,b.revision,"+bookJSON+",?,? FROM published_books b WHERE b.project_id=? AND b.revision=?").bind(id,nonce,time,projectId,revision),
  db.prepare("INSERT OR IGNORE INTO publication_release_contents(project_id,chapter_id,source_hash,title,body) SELECT p.project_id,p.chapter_id,p.source_hash,p.title,p.body FROM published_chapters p JOIN publication_releases r ON r.id=? AND r.capture_token=? AND r.project_id=p.project_id WHERE p.project_id=?").bind(id,nonce,projectId),
  db.prepare("INSERT INTO publication_release_items(release_id,chapter_id,source_hash,position,chapter_revision,visible,published_at,updated_at) SELECT r.id,p.chapter_id,p.source_hash,p.position,p.revision,p.visible,p.published_at,p.updated_at FROM published_chapters p JOIN publication_releases r ON r.id=? AND r.capture_token=? AND r.project_id=p.project_id WHERE p.project_id=?").bind(id,nonce,projectId)
 ];
}
export async function captureCurrentRelease(db:D1Database,projectId:string){
 const book=await db.prepare("SELECT revision FROM published_books WHERE project_id=?").bind(projectId).first<{revision:number}>();
 if(!book)throw new Error("作品尚无公开版本");
 await db.batch(captureReleaseStatements(db,projectId,book.revision));
 const r=await db.prepare("SELECT id FROM publication_releases WHERE project_id=? AND revision=?").bind(projectId,book.revision).first();
 if(!r)throw new Error("公开版本已变化，请重新刷新");
 return book.revision;
}
export async function listReleases(db:D1Database,projectId:string){
 const rows=await db.prepare("SELECT r.revision,r.created_at,json_extract(r.book_payload,'$.title') AS title,json_extract(r.book_payload,'$.visible') AS visible,(SELECT COUNT(*) FROM publication_release_items i WHERE i.release_id=r.id AND i.visible=1) AS chapter_count FROM publication_releases r WHERE r.project_id=? ORDER BY r.revision DESC LIMIT 50").bind(projectId).all();
 return rows.results;
}
export async function rollbackPlan(db:D1Database,projectId:string,targetRevision:number){
 if(!Number.isSafeInteger(targetRevision)||targetRevision<1)throw new Error("请选择有效的公开版本");
 const current=await db.prepare("SELECT * FROM published_books WHERE project_id=?").bind(projectId).first<Book>();
 if(!current||targetRevision>=current.revision)throw new Error("请选择早于当前公开版本的恢复点");
 const release=await db.prepare("SELECT * FROM publication_releases WHERE project_id=? AND revision=? AND id=?").bind(projectId,targetRevision,releaseId(projectId,targetRevision)).first<Release>();
 if(!release)throw new Error("该旧历史没有完整发布恢复点，不能自动回滚");
 const book=JSON.parse(release.book_payload) as Book;
 if(book.project_id!==projectId||book.revision!==targetRevision)throw new Error("公开版本恢复点不完整");
 const target=(await db.prepare("SELECT i.chapter_id,c.title,i.source_hash,i.position,i.visible,i.chapter_revision,i.published_at,i.updated_at,CASE WHEN d.id IS NOT NULL AND d.deleted_at IS NULL THEN 1 ELSE 0 END AS active FROM publication_release_items i JOIN publication_release_contents c ON c.project_id=? AND c.chapter_id=i.chapter_id AND c.source_hash=i.source_hash LEFT JOIN chapters d ON d.id=i.chapter_id AND d.project_id=c.project_id WHERE i.release_id=? ORDER BY i.position,i.chapter_id").bind(projectId,release.id).all<Item>()).results;
 const expected=await db.prepare("SELECT COUNT(*) n FROM publication_release_items WHERE release_id=?").bind(release.id).first<{n:number}>();
 if(target.length!==expected?.n)throw new Error("公开版本缺少正文内容，已停止回滚");
 const currentItems=(await db.prepare("SELECT chapter_id,title,source_hash,position,visible,revision AS chapter_revision,published_at,updated_at FROM published_chapters WHERE project_id=? ORDER BY position,chapter_id").bind(projectId).all<Item>()).results;
 const targetVisible=book.visible?target.filter(c=>c.visible):[],currentVisible=current.visible?currentItems.filter(c=>c.visible):[];
 const old=new Map(currentVisible.map(c=>[c.chapter_id,c])),next=new Map(targetVisible.map(c=>[c.chapter_id,c]));
 const changes=[
  ...targetVisible.map(c=>{const before=old.get(c.chapter_id);return {id:c.chapter_id,title:c.title,type:!before?"restore":before.source_hash!==c.source_hash?"replace":before.position!==c.position?"reorder":"unchanged"};}),
  ...currentVisible.filter(c=>!next.has(c.chapter_id)).map(c=>({id:c.chapter_id,title:c.title,type:"hide"}))
 ];
 const removedPrivate=targetVisible.filter(c=>!c.active).map(c=>({id:c.chapter_id,title:c.title}));
 const token=await fingerprint([projectId,current.revision,current.visible,release.id,book,target.map(c=>[c.chapter_id,c.source_hash,c.position,c.visible,c.active]),currentItems.map(c=>[c.chapter_id,c.source_hash,c.position,c.visible,c.chapter_revision])]);
 return {token,current,release,book,target,changes,removedPrivate,order:targetVisible.map(c=>({id:c.chapter_id,title:c.title}))};
}
export function publicRollbackPreview(plan:Awaited<ReturnType<typeof rollbackPlan>>){
 const {cover:_cover,...book}=plan.book;
 return {token:plan.token,fromRevision:plan.current.revision,targetRevision:plan.release.revision,book:{...book,hasCover:!!plan.book.cover},order:plan.order,changes:plan.changes,removedPrivate:plan.removedPrivate,counts:{restore:plan.changes.filter(c=>c.type==="restore").length,replace:plan.changes.filter(c=>c.type==="replace").length,hide:plan.changes.filter(c=>c.type==="hide").length,reorder:plan.changes.filter(c=>c.type==="reorder").length}};
}
export function rollbackStatements(db:D1Database,projectId:string,plan:Awaited<ReturnType<typeof rollbackPlan>>){
 const revision=plan.current.revision+1,time=new Date().toISOString(),book=plan.book;
 return {revision,statements:[
  ...captureReleaseStatements(db,projectId,plan.current.revision,time),
  // The event ID is unique per publication revision. A competing release
  // fails atomically, instead of overwriting the reader's newer version.
  db.prepare("INSERT INTO publication_events (id,project_id,revision,event,payload,created_at) VALUES (?,?,?,?,?,?)").bind(releaseId(projectId,revision),projectId,revision,"rollback",JSON.stringify({format:2,previousRevision:plan.current.revision,targetRevision:plan.release.revision}),time),
  db.prepare("UPDATE published_books SET title=?,author=?,intro=?,tags=?,status=?,cover=?,visible=?,revision=?,published_at=?,updated_at=? WHERE project_id=? AND revision=?").bind(book.title,book.author,book.intro,book.tags,book.status,book.cover,book.visible,revision,book.published_at,time,projectId,plan.current.revision),
  // Unselected/removed public rows remain history, but are hidden from readers.
  db.prepare("UPDATE published_chapters SET visible=0,revision=revision+1,updated_at=? WHERE project_id=? AND visible=1 AND chapter_id NOT IN (SELECT chapter_id FROM publication_release_items WHERE release_id=?)").bind(time,projectId,plan.release.id),
  db.prepare("INSERT INTO published_chapters (project_id,chapter_id,title,body,position,source_hash,revision,visible,published_at,updated_at) SELECT ?,i.chapter_id,c.title,c.body,i.position,i.source_hash,1,i.visible,i.published_at,? FROM publication_release_items i JOIN publication_release_contents c ON c.project_id=? AND c.chapter_id=i.chapter_id AND c.source_hash=i.source_hash WHERE i.release_id=? ON CONFLICT(project_id,chapter_id) DO UPDATE SET title=excluded.title,body=excluded.body,position=excluded.position,source_hash=excluded.source_hash,revision=published_chapters.revision+1,visible=excluded.visible,published_at=excluded.published_at,updated_at=excluded.updated_at").bind(projectId,time,projectId,plan.release.id),
  ...captureReleaseStatements(db,projectId,revision,time)
 ]};
}
