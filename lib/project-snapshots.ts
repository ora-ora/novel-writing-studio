// Immutable chapter content is deduplicated by monotonic revision; snapshot
// metadata is sharded per item so no whole book is serialized into one D1 row.
const projectFields="id title premise summary story_bible mainline important_notes genre style book_outline tags updated_at workspace_id deleted_at project_revision order_revision";
const chapterFields="id project_id position outline_revision body_outline_revision updated_at memory continuity_review body_revision memory_revision";
const characterFields="id project_id name role goal traits relationships secret arc from_chapter until_chapter updated_at";
const loreFields="id project_id category content from_chapter until_chapter done updated_at";
const settingFields="id project_id kind name aliases content status hard reveal_position reveal_chapter_id source_chapter_id source_revision evidence effective_from_chapter_id effective_until_chapter_id fact_state foreshadow_stage evidence_start evidence_end version updated_at";
const memoryFields="chapter_id project_id body_revision summary facts candidates updated_at";
const json=(fields:string,alias:string)=>"json_object("+fields.split(" ").map(k=>"'"+k+"',"+alias+"."+k).join(",")+")";
const at=(field:string,alias="i")=>"json_extract("+alias+".payload,'$."+field+"')";

export function snapshotStatements(db:D1Database,projectId:string,reason:string){
 const id=crypto.randomUUID(),time=new Date().toISOString();
 return [
  db.prepare("INSERT INTO project_snapshots (id,project_id,reason,payload,created_at) SELECT ?,p.id,?,json_object('format',2,'project',"+json(projectFields,"p")+"),? FROM projects p WHERE p.id=?").bind(id,reason,time,projectId),
  db.prepare("INSERT OR IGNORE INTO chapter_revision_contents (chapter_id,project_id,body_revision,outline_revision,title,synopsis,body) SELECT id,project_id,body_revision,outline_revision,title,synopsis,body FROM chapters WHERE project_id=? AND deleted_at IS NULL").bind(projectId),
  db.prepare("INSERT INTO project_snapshot_items (snapshot_id,kind,item_id,payload) SELECT ?,'chapter',c.id,"+json(chapterFields,"c")+" FROM chapters c WHERE c.project_id=? AND c.deleted_at IS NULL").bind(id,projectId),
  db.prepare("INSERT INTO project_snapshot_items (snapshot_id,kind,item_id,payload) SELECT ?,'character',c.id,"+json(characterFields,"c")+" FROM characters c WHERE c.project_id=?").bind(id,projectId),
  db.prepare("INSERT INTO project_snapshot_items (snapshot_id,kind,item_id,payload) SELECT ?,'lore',c.id,"+json(loreFields,"c")+" FROM lore_cards c WHERE c.project_id=?").bind(id,projectId),
  db.prepare("INSERT INTO project_snapshot_items (snapshot_id,kind,item_id,payload) SELECT ?,'setting',s.id,"+json(settingFields,"s")+" FROM setting_entries s WHERE s.project_id=?").bind(id,projectId),
  db.prepare("INSERT INTO project_snapshot_items (snapshot_id,kind,item_id,payload) SELECT ?,'memory',m.chapter_id,"+json(memoryFields,"m")+" FROM chapter_memories m JOIN chapters c ON c.id=m.chapter_id WHERE m.project_id=? AND c.deleted_at IS NULL").bind(id,projectId)
 ];
}
export async function validateManifest(db:D1Database,snapshotId:string,projectId:string){
 const missing=await db.prepare("SELECT COUNT(*) AS n FROM project_snapshot_items i LEFT JOIN chapter_revision_contents r ON r.chapter_id=i.item_id AND r.body_revision="+at("body_revision")+" AND r.outline_revision="+at("outline_revision")+" AND r.project_id=? WHERE i.snapshot_id=? AND i.kind='chapter' AND r.chapter_id IS NULL").bind(projectId,snapshotId).first<{n:number}>();
 if(missing?.n)throw new Error("快照缺少章节版本，已停止恢复");
}
export function restoreManifestStatements(db:D1Database,snapshotId:string,projectId:string,time:string){
 const match="i.snapshot_id=? AND i.kind=";
 const select=(fields:string)=>fields.split(" ").map(f=>at(f)).join(",");
 return [
  // Restore the exact chapter identities; advance revision counters monotonically,
  // even when restoring a much older version. Old drafts must not become current.
  db.prepare("INSERT INTO chapters (id,project_id,position,title,synopsis,body,outline_revision,body_revision,body_outline_revision,memory,memory_revision,continuity_review,updated_at,deleted_at) SELECT i.item_id,?,"+at("position")+",r.title,r.synopsis,r.body,1,1,CASE WHEN "+at("body_outline_revision")+"="+at("outline_revision")+" THEN 1 ELSE NULL END,"+at("memory")+",CASE WHEN "+at("memory_revision")+"="+at("body_revision")+" THEN 1 ELSE 0 END,"+at("continuity_review")+",?,NULL FROM project_snapshot_items i JOIN chapter_revision_contents r ON r.chapter_id=i.item_id AND r.body_revision="+at("body_revision")+" AND r.outline_revision="+at("outline_revision")+" AND r.project_id=? WHERE "+match+"'chapter' ON CONFLICT(id) DO UPDATE SET position=excluded.position,title=excluded.title,synopsis=excluded.synopsis,body=excluded.body,outline_revision=chapters.outline_revision+1,body_revision=chapters.body_revision+1,body_outline_revision=CASE WHEN excluded.body_outline_revision=1 THEN chapters.outline_revision+1 ELSE NULL END,memory=excluded.memory,memory_revision=CASE WHEN excluded.memory_revision=1 THEN chapters.body_revision+1 ELSE 0 END,continuity_review=excluded.continuity_review,updated_at=excluded.updated_at,deleted_at=NULL WHERE chapters.project_id=excluded.project_id").bind(projectId,time,projectId,snapshotId),
  db.prepare("DELETE FROM characters WHERE project_id=?").bind(projectId),
  db.prepare("INSERT INTO characters ("+characterFields.split(" ").join(",")+") SELECT "+select(characterFields)+" FROM project_snapshot_items i WHERE "+match+"'character'").bind(snapshotId),
  db.prepare("DELETE FROM lore_cards WHERE project_id=?").bind(projectId),
  db.prepare("INSERT INTO lore_cards ("+loreFields.split(" ").join(",")+") SELECT "+select(loreFields)+" FROM project_snapshot_items i WHERE "+match+"'lore'").bind(snapshotId),
  // Keep historical setting rows and version history; set post-snapshot entries
  // to ignored rather than deleting them.
  db.prepare("UPDATE setting_entries SET status='ignored',version=version+1,updated_at=? WHERE project_id=? AND status<>'ignored' AND NOT EXISTS (SELECT 1 FROM project_snapshot_items i WHERE "+match+"'setting' AND i.item_id=setting_entries.id)").bind(time,projectId,snapshotId),
  db.prepare("INSERT INTO setting_entries (id,project_id,kind,name,aliases,content,status,hard,reveal_position,reveal_chapter_id,source_chapter_id,source_revision,evidence,effective_from_chapter_id,effective_until_chapter_id,fact_state,foreshadow_stage,evidence_start,evidence_end,version,updated_at) SELECT i.item_id,?,"+select("kind name aliases content status hard reveal_position reveal_chapter_id source_chapter_id")+",CASE WHEN "+at("source_revision")+"=json_extract(ci.payload,'$.body_revision') THEN c.body_revision ELSE "+at("source_revision")+" END,"+at("evidence")+","+select("effective_from_chapter_id effective_until_chapter_id")+",COALESCE("+at("fact_state")+",'fact'),COALESCE("+at("foreshadow_stage")+",'unspecified'),"+select("evidence_start evidence_end")+",COALESCE((SELECT MAX(v.version)+1 FROM setting_versions v WHERE v.entry_id=i.item_id),1),? FROM project_snapshot_items i LEFT JOIN project_snapshot_items ci ON ci.snapshot_id=i.snapshot_id AND ci.kind='chapter' AND ci.item_id="+at("source_chapter_id")+" LEFT JOIN chapters c ON c.id=ci.item_id WHERE "+match+"'setting' ON CONFLICT(id) DO UPDATE SET kind=excluded.kind,name=excluded.name,aliases=excluded.aliases,content=excluded.content,status=excluded.status,hard=excluded.hard,reveal_position=excluded.reveal_position,reveal_chapter_id=excluded.reveal_chapter_id,source_chapter_id=excluded.source_chapter_id,source_revision=excluded.source_revision,evidence=excluded.evidence,effective_from_chapter_id=excluded.effective_from_chapter_id,effective_until_chapter_id=excluded.effective_until_chapter_id,fact_state=excluded.fact_state,foreshadow_stage=excluded.foreshadow_stage,evidence_start=excluded.evidence_start,evidence_end=excluded.evidence_end,version=MAX(setting_entries.version+1,excluded.version),updated_at=excluded.updated_at WHERE setting_entries.project_id=excluded.project_id").bind(projectId,time,snapshotId),
  db.prepare("INSERT OR IGNORE INTO setting_versions (entry_id,version,payload,created_at) SELECT s.id,s.version,"+json(settingFields,"s")+",? FROM setting_entries s WHERE s.project_id=? AND s.updated_at=?").bind(time,projectId,time),
  // Reattach memory only when the snapshot's memory actually matched its body.
  db.prepare("DELETE FROM chapter_memories WHERE project_id=? AND chapter_id IN (SELECT item_id FROM project_snapshot_items WHERE snapshot_id=? AND kind='chapter')").bind(projectId,snapshotId),
  db.prepare("INSERT INTO chapter_memories (chapter_id,project_id,body_revision,summary,facts,candidates,updated_at) SELECT i.item_id,?,CASE WHEN "+at("body_revision")+"=json_extract(ci.payload,'$.body_revision') THEN c.body_revision ELSE 0 END,"+select("summary facts candidates")+",? FROM project_snapshot_items i JOIN project_snapshot_items ci ON ci.snapshot_id=i.snapshot_id AND ci.kind='chapter' AND ci.item_id=i.item_id JOIN chapters c ON c.id=i.item_id AND c.project_id=? WHERE "+match+"'memory'").bind(projectId,time,projectId,snapshotId)
 ];
}
