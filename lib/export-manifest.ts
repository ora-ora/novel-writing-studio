import {fingerprint} from "./longform.ts";
export type ExportProject={id:string;title:string;summary:string;book_outline:string;style:string;story_bible:string;project_revision:number;order_revision:number};
export type ExportChapter={id:string;position:number;body_revision:number;outline_revision:number;body_bytes:number;outline_bytes:number};
export type ExportManifest={snapshotId:string;createdAt:string;project:ExportProject;chapters:ExportChapter[];chapterCount:number;manifestHash:string};
export type ExportRow=ExportChapter&{title:string;synopsis:string;body:string;hash:string};
export function manifestDigest(manifest:Omit<ExportManifest,"manifestHash">){
 const p=manifest.project;
 return fingerprint([manifest.snapshotId,manifest.createdAt,[p.id,p.title,p.summary,p.book_outline,p.style,p.story_bible,p.project_revision,p.order_revision],manifest.chapters.map(c=>[c.id,c.position,c.body_revision,c.outline_revision,c.body_bytes,c.outline_bytes]),manifest.chapterCount]);
}
export function chapterDigest(row:Omit<ExportRow,"hash">){
 return fingerprint([row.id,row.position,row.body_revision,row.outline_revision,row.title,row.synopsis,row.body]);
}
export async function validateExportManifest(manifest:ExportManifest){
 if(manifest.chapterCount!==manifest.chapters.length||new Set(manifest.chapters.map(c=>c.id)).size!==manifest.chapterCount||await manifestDigest(manifest)!==manifest.manifestHash)throw new Error("导出版本清单校验失败，请重新导出");
}
export async function validateExportBatch(expected:ExportChapter[],rows:ExportRow[]){
 if(expected.length!==rows.length)throw new Error("导出章节数量不一致");
 for(let i=0;i<expected.length;i++){
  const a=expected[i],b=rows[i];
  if(a.id!==b.id||a.position!==b.position||a.body_revision!==b.body_revision||a.outline_revision!==b.outline_revision||a.body_bytes!==new TextEncoder().encode(b.body).length||a.outline_bytes!==new TextEncoder().encode(b.title+b.synopsis).length||await chapterDigest(b)!==b.hash)throw new Error("固定版本中的章节校验失败："+a.id);
 }
}
export async function fetchExportManifest(projectId:string){
 const response=await fetch("/api/export",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({projectId})});
 const data=await response.json() as {manifest?:ExportManifest;error?:string};
 if(!response.ok||!data.manifest)throw new Error(data.error||"无法创建固定导出版本");
 await validateExportManifest(data.manifest);return data.manifest;
}
export async function fetchExportBatch(manifest:ExportManifest,expected:ExportChapter[]){
 const params=new URLSearchParams({projectId:manifest.project.id,snapshotId:manifest.snapshotId,ids:expected.map(c=>c.id).join(",")});
 const response=await fetch("/api/export?"+params,{cache:"no-store"});
 const data=await response.json() as {chapters?:ExportRow[];error?:string};
 if(!response.ok||!data.chapters)throw new Error(data.error||"固定版本章节读取失败");
 await validateExportBatch(expected,data.chapters);return data.chapters;
}
export function markdownHeader(manifest:ExportManifest){
 const p=manifest.project;
 return `# ${p.title}\n\n<!-- 纸间固定版本导出 · snapshot: ${manifest.snapshotId} · 章数: ${manifest.chapterCount} · 清单 SHA-256: ${manifest.manifestHash} -->\n\n## 小说概要\n\n${p.summary||""}\n\n## 全书大纲\n\n${p.book_outline||""}\n\n## 创作风格\n\n${p.style||""}\n\n## 故事资料\n\n${p.story_bible||""}\n\n`;
}
export function markdownChapter(row:ExportRow,index:number){
 return `## 第${index+1}章 ${row.title}\n\n<!-- 章版本: ${row.body_revision}/${row.outline_revision} · SHA-256: ${row.hash} -->\n\n> ${row.synopsis}\n\n${row.body||""}\n\n`;
}
