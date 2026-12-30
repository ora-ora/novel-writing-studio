import {claimTask,readTask,TaskWriter,validTaskId,recoverableProse,DEFAULT_DAILY_CALLS,RequestMeta} from "../../../lib/generation-tasks";
import { requireAdmin, privateResponse } from "../../../lib/admin-auth";
import { collectContext, contextBudget, projectContextText, orderContext, fingerprint, parseJSON, saveReferenceRun, Reference } from "../../../lib/longform";
import { cleanAIChapterTitle } from "../../../lib/chapter-title";
import { mergeCreativeStyle } from "../../../lib/creative-style";
import { env } from "cloudflare:workers";

export const runtime = "edge";

type Chapter = {id?:string;title:string; synopsis:string; body?:string;body_revision?:number;outline_revision?:number;memory_revision?:number};
const error = (message:string,status=400) => Response.json({error:message},{status});
function endpoint(raw: string) {
  const u = new URL(raw);
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (u.protocol !== "https:" || u.username || u.password || !host.includes(".") ||
    host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") ||
    /^(127|10|0|192\.168|169\.254|172\.(1[6-9]|2\d|3[01]))\./.test(host) ||
    host.includes(":") || host.endsWith(".internal")) throw new Error("模型地址须为公开的 HTTPS 地址");
  return u.toString();
}
function parseChapters(text:string) {
  const normalized = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const start = normalized.indexOf("["); const end = normalized.lastIndexOf("]");
  if (start < 0 || end < start) throw new Error("模型未返回章节列表，请调整要求后重试");
  const value = JSON.parse(normalized.slice(start,end+1));
  if (!Array.isArray(value) || value.length < 1 || value.length > 100) throw new Error("模型返回的章节数量不正确");
  return value.map((item:Record<string,unknown>)=>({title:cleanAIChapterTitle(item.title),synopsis:String(item.synopsis || "").slice(0,15000)}));
}
const sseHeaders={"Content-Type":"text/event-stream; charset=utf-8","Cache-Control":"no-cache","X-Accel-Buffering":"no"};
function parseUsage(raw:unknown){if(!raw||typeof raw!=="object")return undefined;const u=raw as Record<string,unknown>;const nums=[u.prompt_tokens,u.completion_tokens,u.total_tokens];if(!nums.every(n=>typeof n==="number"&&Number.isSafeInteger(n)&&Number(n)>=0))return undefined;return {inputTokens:Number(nums[0]),outputTokens:Number(nums[1]),totalTokens:Number(nums[2])};}
const event=(item:unknown)=>"data: "+JSON.stringify(item)+"\n\n";
async function handlePOST(request:Request) {
  let task:TaskWriter|null=null;
  async function failTask(code:string){try{await task?.fail(code);}catch{/* Leave existing checkpoints and lease recoverable. */}}
  try {
    const input = await request.json() as {kind:string; endpoint:string; key:string; model:string; title:string; summary:string; story_bible:string; book_outline?:string; genre:string; style:string; chapters:Chapter[]; selected?:Chapter; expectedBodyRevision?:number; expectedOutlineRevision?:number; taskId?:string; resumeTaskId?:string; selectionStart?:number; selectionEnd?:number; fieldSelectionStart?:number; fieldSelectionEnd?:number; instruction?:string; count?:number; temperature?:number; field?:string; operation?:string; stream?:boolean; projectId?:string; selection?:string; afterChapterId?:string; cursor?:number; fieldSelection?:string; draft?:string; runId?:string; contextWindow?:number; include?:string[]; exclude?:string[]};
    const defaultEndpoint = "https://api.deepseek.com/chat/completions";
    const defaultModel = "deepseek-flash";
    const useHostedDeepSeek =
      !input.key && String(input.endpoint || "") === defaultEndpoint &&
      String(input.model || "") === defaultModel;
    const url = endpoint(String(input.endpoint || ""));
    if (!input.model?.trim()) return error("请填写模型名称");
    const key = useHostedDeepSeek ? env.DEEPSEEK_API_KEY : input.key;
    if (!key) return error("请填写自定义模型密钥，或选择已配置的 DeepSeek");
    const kind = input.kind;
    let projectSnapshot:Record<string,unknown>|undefined;
    let chapters: Chapter[] = Array.isArray(input.chapters) ? input.chapters.slice(0,150) : [];
    if(input.projectId){
      const database=env.DB;
      if(!database)return error("数据库暂不可用",503);
      const active=await database.prepare("SELECT * FROM projects WHERE id=? AND deleted_at IS NULL").bind(input.projectId).first<Record<string,unknown>>();
      if(!active)return error("作品不存在或已删除",403);
      projectSnapshot=active;
      // Never trust stale client metadata for persistent projects. An unsaved
      // new work without projectId is a separate draft-only flow.
      for(const field of ["title","summary","story_bible","genre","style","book_outline"] as const)input[field]=String(active[field]||"");
      // Reading pages are lazy. Build AI context from the selected database work,
      // independently of which chapters happen to be loaded in the browser.
      const rows = await database.prepare("SELECT id,title,synopsis,memory,position,body_revision,outline_revision,memory_revision FROM chapters WHERE project_id=? AND deleted_at IS NULL ORDER BY position,id").bind(input.projectId).all<Chapter & { memory: string; position: number }>();
      chapters = rows.results.map(c=>({...c,memory:c.body_revision===c.memory_revision?c.memory:""}));
      if (input.selected?.id) {
        const selected = await database.prepare("SELECT id,title,synopsis,body,body_revision,outline_revision FROM chapters WHERE id=? AND project_id=? AND deleted_at IS NULL").bind(input.selected.id,input.projectId).first<Chapter>();
        if (!selected) return error("目标章节不存在或已删除",404);
        if(input.expectedBodyRevision!==undefined&&Number(input.expectedBodyRevision)!==selected.body_revision||input.expectedOutlineRevision!==undefined&&Number(input.expectedOutlineRevision)!==selected.outline_revision)return error("目标章节已变化，请刷新后生成",409);
        input.selected = selected;
        if (kind === "body") {
          const at = chapters.findIndex(c => c.id === selected.id);
          const previousIds = chapters.slice(Math.max(0,at-3),at).map(c=>c.id!);
          if (previousIds.length) {
            const previous = await database.prepare(`SELECT id,SUBSTR(body,-1400) AS body FROM chapters WHERE project_id=? AND deleted_at IS NULL AND id IN (${previousIds.map(()=>"?").join(",")})`).bind(input.projectId,...previousIds).all<{id:string;body:string}>();
            const endings = new Map(previous.results.map(c=>[c.id,c.body]));
            chapters = chapters.map(c=>({...c,body:endings.get(c.id!)||""}));
          }
        }
      }
    }
    let prefix="";
    if(input.taskId!==undefined&&!validTaskId(input.taskId))return error("无效生成任务编号");
    if(input.resumeTaskId){
      if(!input.projectId||!projectSnapshot||!validTaskId(input.resumeTaskId)||!recoverableProse(kind))return error("此任务类型不支持断点续写");
      const source=await readTask(env.DB!,input.projectId,input.resumeTaskId);
      if(!source||source.kind!==kind||source.chapter_id!==input.selected?.id||!["partial","cancelled","interrupted","failed"].includes(source.status)||!source.text.trim())return error("未找到可恢复的同一章节草稿",409);
      const base=source.request;
      if(base.projectRevision!==Number(projectSnapshot.project_revision)||base.orderRevision!==Number(projectSnapshot.order_revision)||base.bodyRevision!==input.selected?.body_revision||base.outlineRevision!==input.selected?.outline_revision)return error("作品或章节版本已变化，请复制草稿手动合并",409);
      if(base.runId){
        const ref=await env.DB!.prepare("SELECT stale,adopted FROM reference_runs WHERE id=? AND project_id=?").bind(base.runId,input.projectId).first<{stale:number;adopted:number}>();
        if(!ref||ref.stale||ref.adopted)return error("原草稿引用已变化，请先对照合并",409);
      }
      prefix=source.text;input.instruction=base.instruction;input.cursor=base.cursor;
    }
    let referenceId:string|undefined, referenceContext:Awaited<ReturnType<typeof collectContext>>|undefined;
    const referenceChapterId=["outline","append","bookOutline"].includes(kind)?undefined:input.selected?.id;
    const contextualKinds=["outline","append","insert","rewrite","body","continue","bodyRewrite","selection","checkDraft","bookOutline","projectField","reviewSettings"];
    if(input.projectId&&contextualKinds.includes(kind)){
      referenceContext=await collectContext(env.DB!,input.projectId,referenceChapterId,kind,String(input.instruction||"")+" "+String(input.draft||"").slice(0,12000),input.contextWindow,input.include||[],input.exclude||[],projectSnapshot);
    }
    const budget=referenceContext?.budget||contextBudget(input.contextWindow,["body","bodyRewrite"].includes(kind)?6000:4000);
    // Prioritize the target and actual preceding outline instead of slicing the
    // remote end of the book into an early chapter's prompt.
    const selectedIndex=input.selected?.id?chapters.findIndex(c=>c.id===input.selected?.id):-1;
    const candidateIndices=selectedIndex>=0&&!["append","outline","bookOutline","reviewSettings","projectField"].includes(kind)
      ? [selectedIndex,...Array.from({length:Math.min(8,selectedIndex)},(_,i)=>selectedIndex-1-i),...(selectedIndex+1<chapters.length?[selectedIndex+1]:[]),0]
      : Array.from({length:Math.min(chapters.length,32)},(_,i)=>chapters.length-1-i);
    const overviewLines:{index:number;line:string;ref?:Reference}[]=[];let outlineSize=0;
    for(const index of new Set(candidateIndices)){const c=chapters[index];if(!c)continue;const synopsis=c.synopsis.slice(0,1000);
      const line=`第${index+1}章 ${c.title}：${synopsis}${index===selectedIndex+1?"（后续计划，不得提前揭露）":""}`;
      if(outlineSize+line.length+1>Math.floor(budget*.22))continue;outlineSize+=line.length+1;
      overviewLines.push({index,line,ref:c.id?{type:"outline",id:c.id,version:Number(c.outline_revision||1),label:c.title,content:synopsis}:undefined});
    }
    const outline=overviewLines.sort((a,b)=>a.index-b.index).map(c=>c.line).join("\n");
    const addedOutlineRefs:Reference[]=[];
    const context = projectContextText(projectSnapshot??input,budget)+"\n"+(referenceContext?.text||"");
    const instruction = String(input.instruction || "").slice(0,3000);
    const count = Math.min(30,Math.max(1,Number(input.count)||8));
    let prompt = ""; let json = false;
    if(kind==="bookOutline"){prompt=`${context}\n请规划独立的全书大纲，以自由文本组织开端、主要冲突、关键转折、人物成长与结局方向。保持已有事实，不重写任何章节。要求：${instruction}`;}
    else if(kind==="organizeSettings"){
      const source=await env.DB!.prepare("SELECT story_bible FROM projects WHERE id=? AND deleted_at IS NULL").bind(input.projectId).first<{story_bible:string}>();
      if(!source?.story_bible.trim())return error("请先填写故事资料");
      prompt=`仅整理以下作者资料，不补写未确定事实。用人物、世界规则、时间线、伏笔分类；别名必须明确指向同一人物；注明适用时间和揭露边界。区分已发生事实和作者规划（fact_state: fact 或 plan）。每条提供资料逐字 evidence，不确定的留给作者确认。只返回 JSON 对象 {"candidates":[{"kind":"character","name":"名称","aliases":[],"content":"设定内容与适用时间","evidence":"资料原句","hard":false,"fact_state":"fact","reveal_position":null}]}，kind 仅可为 character/world/timeline/foreshadow；reveal_position 为最早可揭露章序减一，未知为 null。资料：\n${source.story_bible}`;
      input.story_bible=source.story_bible;
    }
    else if(kind==="extractChapter"&&input.selected){
      prompt=`请仅从以下正文提取事实，区分正文明确事实与推测，不替作者确认新设定。逐章独立摘要，不依赖滚动摘要。人物状态变化、时间事件与伏笔回收作为候选。伏笔候选可标注 foreshadow_stage（planned、open、developed、resolved）。每个候选附正文逐字引用 evidence；无原文证据不要输出。别名必须明确指向同一人物，通用称谓勿作别名。正文：\n${input.selected.body||""}\n只返回 JSON 对象：{"summary":"本章摘要","facts":"明确发生事实","candidates":[{"kind":"character/world/timeline/foreshadow 四者之一","name":"名称","aliases":[],"content":"事实及发生时间、揭露位置；不要当作全书永久状态","evidence":"正文原句","hard":false}]}。候选 kind 必须为上述一个英文值。`;
    }
    else if(kind==="checkDraft"){
      if(!input.draft?.trim())return error("没有待检查草稿");
      prompt=`${context}\n本章章纲：${input.selected?.synopsis||""}\n待采用的新正文：\n${input.draft}\n对照设定、时间线、人物状态、信息揭露边界、前情与相邻章纲，检查死亡人物无解释复活、时间倒错、提前泄密等。允许回忆、梦境、倒叙与有意安排，不把推测或作者规划当作已发生事实；超出适用章范围的状态不可作为当前事实。每条疑点必须有草稿逐字 quote、参考条目 referenceId、参考资料逐字 evidence；没有证据不要声称明确冲突。参考 ID：${referenceContext?.refs.map(r=>r.id).join(",")||"无"}。只返回 JSON 对象 {"findings":[{"severity":"conflict 或 suspect","quote":"草稿原句","referenceId":"参考ID","evidence":"参考原句","reason":"疑点及章节","suggestion":"修改建议"}]}；无疑点返回空 findings，不保证完全无错。`;
    }
    else if (kind === "outline") { json = true; prompt = `${context}\n请规划${count}章小说大纲。每章有具体标题与120到250字的剧情概述，推进人物动机、冲突与伏笔，结尾有发展空间。附加要求：${instruction}\n只返回 JSON 数组：[ {\"title\":\"章节标题\",\"synopsis\":\"章节概述\"} ]，不要其他文字。`; }
    else if (kind === "append") { json = true; prompt = `${context}\n当前章节大纲：\n${outline}\n请紧接当前结局追加${count}章，保持人物和时间线连贯，不重复旧章节。附加要求：${instruction}\n只返回 JSON 数组：[ {\"title\":\"章节标题\",\"synopsis\":\"章节概述\"} ]。`; }
    else if (kind === "insert") {
      json=true;
      const at=input.afterChapterId?chapters.findIndex(c=>c.id===input.afterChapterId)+1:0;
      if(input.afterChapterId&&at===0)return error("插入位置不存在");
      const before=chapters[at-1],after=chapters[at];
      prompt=`${context}\n全书现有大纲：\n${outline}\n请在${before?`「${before.title}」之后`:"全书开头"}、${after?`「${after.title}」之前`:"现有结尾之后"}插入${count}章。前章结局：${before?.synopsis||"无"}。后章开端：${after?.synopsis||"无"}。写出承上启下的新事件，保持人物、时间、伏笔和已有章节事实不变；不得重写已有章节。附加要求：${instruction}\n只返回新章节的 JSON 数组：[ {\"title\":\"章节标题\",\"synopsis\":\"章节概述\"} ]。`;
    }
    else if (kind === "rewrite" && input.selected) { json = true; prompt = `${context}\n全书已有大纲：\n${outline}\n仅重写目标章节「${input.selected.title}」的标题和概述，保持相邻剧情衔接。修改要求：${instruction || "增强情节张力与连贯性"}\n只返回一个元素的 JSON 数组：[ {\"title\":\"章节标题\",\"synopsis\":\"章节概述\"} ]。`; }
    else if (kind === "body" && input.selected) {
      const index = chapters.findIndex(c=>c.id===input.selected?.id);
      const memories = referenceContext?"见上方按章节版本选择的前情记忆":chapters.slice(0,index).map((c,i)=>`第${i+1}章已发生事实：${c.synopsis}`).join("\n").slice(-Math.floor(budget*.1));
      const previous = chapters.slice(Math.max(0,index-3),index).map((c,i)=>`前文第${Math.max(0,index-3)+i+1}章 ${c.title}：${c.synopsis}\n正文末段：${(c.body||"") .slice(-600)}`).join("\n");
      prompt = `${context}\n全书大纲：\n${outline}\n前文记忆：\n${memories}\n前文参考：\n${previous}\n现在创作「${input.selected.title}」正文，章节概述：${input.selected.synopsis}\n写出完整有场景、动作、对话与细节的小说正文，约2000到3000汉字。遵守大纲但自然展开，避免总结式叙述，不要重复书名或输出说明。附加要求：${instruction}`;
    } else if(kind==="continue"&&input.selected?.body){
      const body=String(input.selected.body);
      const cursor=Math.min(body.length,Math.max(0,input.cursor==null?body.length:Number(input.cursor)||0));
      prompt=`${context}\n全书大纲：\n${outline}\n本章「${input.selected.title}」概述：${input.selected.synopsis}\n光标前的正文末段：\n${body.slice(Math.max(0,cursor-7000),cursor)}\n光标后已有文字（不可重复或改动）：\n${body.slice(cursor,cursor+1500)||"（正文末尾）"}\n请从光标处自然续写约600到1200汉字，承接动作与情绪，不重述已写情节，不提前泄露尚未揭示的伏笔。附加要求：${instruction}\n只输出要插入的文字，不要标题或解释。`;
    } else if(kind==="bodyRewrite"&&input.selected?.body){
      prompt=`${context}\n全书大纲：\n${outline}\n本章「${input.selected.title}」概述：${input.selected.synopsis}\n原正文：\n${String(input.selected.body)}\n请根据要求重写整章，保留人物、事实、伏笔和相邻章节连续性，写成完整小说正文，不要解释。修改要求：${instruction||"改善场景与节奏，避免重复叙述"}`;
    } else if (kind === "projectField") {
      const field = input.field;
      const operation = input.operation;
      if (field !== "summary" && field !== "story_bible" && field !== "style" && field !== "book_outline") return error("未知作品字段");
      if (operation !== "generate" && operation !== "expand" && operation !== "rewrite") return error("未知修改方式");
      const current = field === "style" ? mergeCreativeStyle(input.genre,input.style) : String(input[field] || "");
      if (operation !== "generate" && !current.trim()) return error("请先填写内容，再扩写或重写");
      const label = field === "summary" ? "小说概要" : field === "style" ? "创作风格" : field==="book_outline"?"全书大纲":"故事资料";
      const goal = field === "summary"
        ? "写成一段清楚的故事概要，交代主要人物、核心冲突、故事发展和吸引读者的悬念；避免提前定死尚未确定的结局。"
        : field === "book_outline" ? "形成独立于章节概述的全书大纲，组织开端、主要冲突、关键转折、人物成长和结局方向。保留已有事实，不直接改写章节或正文。"
        : field === "style" ? "整理为作者可自由编辑的创作风格说明，可用题材、视角、文风、节奏、避免等标签。遵守已有偏好，未确定的部分可留空，不编造剧情或人物事实。全文不超过8000字。"
        : "用作者自定的 # 标题或标签组织主线、人物、世界规则、时间线、伏笔与禁忌。保留已有确定事实与标签，不强迫填写固定字段。";
      const action = operation === "generate"
        ? "根据已有作品资料生成"
        : operation === "expand"
          ? "保留原有事实与约束，在其基础上补充细节并扩写"
          : "根据修改要求重写，保留原有关键事实与约束";
      const selected=["story_bible","book_outline"].includes(field)&&operation!=="generate"?String(input.fieldSelection||"").slice(0,12000):"";
      prompt = `${context}\n已写章节大纲：\n${outline}\n当前${label}：\n${current || "（暂无）"}\n${selected?`只${operation==="expand"?"扩写":"重写"}下面选中的资料片段，保留它原有的标签，只输出替换该片段的文字；资料其他部分不在输出中：\n${selected}`:`请${action}${label}。${goal}`}\n修改要求：${instruction || "无"}\n只输出可直接填入「${label}」的文字，不要解释或 Markdown 代码块围栏。`;
    } else if(kind==="reviewSettings"){
      const memories=chapters.map((c,i)=>`第${i+1}章：${(c as Chapter & {memory?:string}).memory||c.synopsis}`).join("\n").slice(0,16000);
      prompt=`${context}\n当前章节大纲：\n${outline}\n已写事实记忆：\n${memories}\n对照故事资料中的主线、人物与规则和已写章节，列出明确的矛盾及受影响章节，并给出可选修订建议。区分“确定矛盾”和“需要作者确认”；没有证据的地方不要臆造。不要直接改写大纲或正文。附加要求：${instruction}`;
    } else if (kind === "selection" && input.selected && input.selection?.trim()) {
      const operation=String(input.operation||"rewrite");
      const goals:Record<string,string>={style:"只改变语言、视角表达与节奏，保留人物、剧情事实、伏笔和信息边界，不新增事件",expand:"保留原意并补足动作、感官、对话与细节",rewrite:"根据要求重写，保留关键事实",shorten:"精简重复和冗余描写",polish:"改善语句节奏和文风，不改变事实"};
      if(!goals[operation])return error("未知修订方式");
      prompt=`${context}\n本章：${input.selected.title}。概述：${input.selected.synopsis}\n请对以下选中片段进行修订：\n${input.selection}\n任务：${goals[operation]}。补充要求：${instruction||"无"}\n只输出替换片段，不要解释。`;
    } else if (kind === "memory" && input.selected) {
      prompt=`将下列章节正文整理为供后续章节使用的简短事实记忆（人物状态、时间、地点、已揭示信息、未回收伏笔），最多500字，不要编造：\n${String(input.selected.body||"").slice(0,30000)}`;
    } else if (kind === "publicIntro") {
      prompt=`请为小说「${String(input.title||"").slice(0,120)}」撰写150至300字对外简介。创作风格：${String(input.style||"").slice(0,2000)}。仅可参考以下开篇章纲：${chapters.slice(0,3).map(c=>c.title+"："+c.synopsis.slice(0,1200)).join("\n")}\n吸引读者并保留悬念，不透露结局、人物隐藏身份、伏笔答案或未公开关键转折。不补充未提供的事实。只输出简介正文。`;
    } else if (kind === "test") prompt = "只回复：连接成功";
    else return error("未知生成类型");
    if(referenceContext&&outline&&prompt.includes(outline))for(const item of overviewLines){
      if(item.ref&&!referenceContext.refs.some(r=>r.type==="outline"&&r.id===item.ref!.id)){referenceContext.refs.push(item.ref);addedOutlineRefs.push(item.ref);}
    }
    if(prefix)prompt += "\n[本任务已保留但尚未采用的草稿]\n"+prefix+"\n请从草稿末尾自然接写剩余内容。上方内容保持不变，不复述、不另起标题；只返回尚未生成的后续正文。";
    if(json)prompt += '\n章节 title 只写标题本身，不包含“第几章”等章序前缀；章序由系统按插入、追加或排序后的实际位置显示。示例：title 为“午夜警报”，不要写“第十二章 午夜警报”。';
    if(contextualKinds.includes(kind)||kind==="extractChapter"||kind==="organizeSettings"){
      // Drop the oldest optional memories before refusing a required input.
      if(referenceContext){
        for(const ref of [...referenceContext.refs].reverse()){
          if(prompt.length<=budget)break;
          if(!["memory","legacyMemory"].includes(ref.type))continue;
          prompt=prompt.replace(ref.content,"");
          referenceContext.refs=referenceContext.refs.filter(item=>item!==ref);
          referenceContext.included=referenceContext.included.filter(label=>label!==ref.label);
          referenceContext.excluded.push(ref.label+"（为当前任务让出预算）");
        }
        if(prompt.length>budget&&outline&&["body","continue","bodyRewrite","selection","checkDraft"].includes(kind)){
          prompt=prompt.replaceAll(outline,"（远期章节总览已压缩，保留目标与相邻章纲）");
          referenceContext.excluded.push("远期章节总览");
          referenceContext.refs=referenceContext.refs.filter(r=>!addedOutlineRefs.includes(r));
        }
      }
      if(prompt.length>budget) return error("必要上下文超过当前预算，请缩小修改范围、精简资料或在模型设置中提高上下文容量");

    }
    if(referenceContext&&outline&&prompt.includes(outline)){
      const order=referenceContext.refs.find(r=>r.type==="order");
      if(order){const recorded=parseJSON<{revealIds?:string[]}>(order.content,{});
        const overviewIds=overviewLines.map(x=>x.ref?.id).filter((id):id is string=>!!id);
        const ids=chapters.map(c=>c.id).filter((id):id is string=>!!id);
        order.version=await fingerprint(orderContext(ids,referenceChapterId,recorded.revealIds||[],overviewIds));
        order.content=JSON.stringify({...recorded,overviewIds});
      }
    }
    let taskId:string|undefined;
    const safeOffset=(value:unknown)=>Number.isSafeInteger(value)&&Number(value)>=0&&Number(value)<=300000?Number(value):undefined;
    const taskRequest:RequestMeta={projectRevision:projectSnapshot?Number(projectSnapshot.project_revision):undefined,orderRevision:projectSnapshot?Number(projectSnapshot.order_revision):undefined,bodyRevision:input.selected?.body_revision,outlineRevision:input.selected?.outline_revision,instruction,cursor:safeOffset(input.cursor),selectionStart:safeOffset(input.selectionStart),selectionEnd:safeOffset(input.selectionEnd),afterChapterId:String(input.afterChapterId||"").slice(0,100),operation:String(input.operation||"").slice(0,40),field:String(input.field||"").slice(0,40),fieldSelectionStart:safeOffset(input.fieldSelectionStart),fieldSelectionEnd:safeOffset(input.fieldSelectionEnd),count};
    if(input.projectId&&kind!=="test"){
      taskId=input.taskId||crypto.randomUUID();
      const hash=await fingerprint([input.projectId,kind,input.selected?.id||null,prompt,input.model,url,input.temperature,input.resumeTaskId||"",taskRequest]);
      const claim=await claimTask(env.DB!,{id:taskId,projectId:input.projectId,chapterId:input.selected?.id,kind,model:input.model,hosted:useHostedDeepSeek,hash,request:taskRequest,resumeOf:input.resumeTaskId});
      if(!claim.created){
        if(claim.existing?.status==="completed"&&claim.existing.result){
          const result=claim.existing.result;
          return input.stream?new Response(event({taskId})+event({delta:claim.existing.text})+event({done:true,...result}),{headers:sseHeaders}):Response.json(result);
        }
        return Response.json({error:claim.existing?"任务已存在，请在任务中心查看或从断点继续":"任务编号与本次请求不匹配",taskId,status:claim.existing?.status||"conflict"},{status:409});
      }
      task=claim.task;
      if(prefix&&!await task!.append(prefix)){await failTask("RESUME_INTERRUPTED");return error("恢复任务已取消",409);}
    }
    if(input.projectId&&referenceContext)referenceId=await saveReferenceRun(env.DB!,input.projectId,referenceChapterId,kind,referenceContext,input.model,prompt);
    const references=referenceContext?{included:referenceContext.included,excluded:referenceContext.excluded,budget}:undefined;
    await task?.configure({...taskRequest,runId:referenceId,references});
    const metadata={outlineBaselines:kind==="outline"&&input.projectId?chapters.slice(0,100).map(c=>({id:c.id,outlineRevision:c.outline_revision,bodyRevision:c.body_revision})):undefined,usage:undefined as ReturnType<typeof parseUsage>,taskId,runId:referenceId,projectRevision:projectSnapshot?Number(projectSnapshot.project_revision):undefined,orderRevision:projectSnapshot?Number(projectSnapshot.order_revision):undefined,outlineRevision:input.selected?.outline_revision,bodyRevision:input.selected?.body_revision,references};
    if(input.projectId&&input.selected?.id&&kind==="extractChapter"){
      const row=await env.DB!.prepare("SELECT body_revision FROM chapters WHERE id=? AND project_id=?").bind(input.selected.id,input.projectId).first<{body_revision:number}>();
      metadata.bodyRevision=input.selected.body_revision??row?.body_revision;
    }
    async function finish(text:string){
      if(kind==="organizeSettings")return {text,sourceHash:await fingerprint(input.story_bible),...metadata};
      if(kind==="checkDraft"){
        const parsed=parseJSON<{findings?:Record<string,unknown>[]}>(text.slice(text.indexOf("{"),text.lastIndexOf("}")+1),{});
        if(!Array.isArray(parsed.findings))throw new Error("检查未返回有效报告，请重试");
        const refs=referenceContext?.refs||[];
        for(const finding of parsed.findings){
          const ref=refs.find(r=>r.id===finding.referenceId&&r.content.includes(String(finding.evidence||"")));
          if(!finding.quote||!String(input.draft).includes(String(finding.quote))||!ref||!finding.evidence||!ref.content.includes(String(finding.evidence)))throw new Error("检查报告存在无法核实的引用，请重新检查");
          finding.sourceLabel=ref.label;
        }
        const checkId=crypto.randomUUID();
        const run=referenceId?await env.DB!.prepare("SELECT stale FROM reference_runs WHERE id=?").bind(referenceId).first<{stale:number}>():null;
        await env.DB!.prepare("INSERT INTO consistency_checks (id,project_id,chapter_id,run_id,draft_hash,findings,stale,created_at) VALUES (?,?,?,?,?,?,?,?)").bind(checkId,input.projectId,input.selected?.id||null,referenceId||null,await fingerprint(input.draft),JSON.stringify(parsed.findings.slice(0,50)),run?.stale||0,new Date().toISOString()).run();
        return {text:JSON.stringify(parsed),checkId,checkStale:!!run?.stale,...metadata};
      }
      return {...(json?{chapters:parseChapters(text)}:{text}),...metadata};
    }
    if(useHostedDeepSeek){
      if(!env.DB){await failTask("QUOTA_UNAVAILABLE");return error("默认模型额度暂不可用",503);}
      const database=env.DB;
      const day=new Date().toISOString().slice(0,10);
      await database.prepare("INSERT OR IGNORE INTO generation_quota (day,workspace_id,calls) VALUES (?,?,0)").bind(day,"global").run();
      const quota=await database.prepare("UPDATE generation_quota SET calls=calls+1 WHERE day=? AND workspace_id=? AND calls<?").bind(day,"global",DEFAULT_DAILY_CALLS).run();
      if(!quota.meta.changes){await failTask("QUOTA_EXHAUSTED");return Response.json({error:"默认模型今日全站额度已用完，请使用自定义模型",taskId},{status:429});}
      await task?.charged();
    }
    if(task&&!await task.stillRunning())return error("任务已取消",409);
    const controller = new AbortController();if(request.signal.aborted)controller.abort();else request.signal.addEventListener("abort",()=>controller.abort(),{once:true}); const timer = setTimeout(()=>controller.abort(),110000);
    let response:Response;
    try { response = await fetch(url,{method:"POST",redirect:"error",headers:{"Content-Type":"application/json",Authorization:`Bearer ${key}`},body:JSON.stringify({model:input.model,messages:[{role:"system",content:"你是专业中文小说编辑与写作助手。严格遵守用户的输出格式要求。"},{role:"user",content:prompt}],temperature:Math.min(1.5,Math.max(0,Number.isFinite(Number(input.temperature))&&input.temperature!=null?Number(input.temperature):0.8)),max_tokens:["body","bodyRewrite"].includes(kind)?6000:4000,...(useHostedDeepSeek?{thinking:{type:"disabled"}}:{}),...(input.stream?{stream:true}:{})}),signal:controller.signal}); }
    catch(e){clearTimeout(timer);throw e;}
    if (!response.ok){clearTimeout(timer);await failTask(response.status===429?"PROVIDER_RATE_LIMIT":"PROVIDER_HTTP_"+response.status);return Response.json({error:`模型服务返回 ${response.status}。请检查地址、密钥和模型名称。`,taskId},{status:response.status===429?429:502});}
    async function saveFinal(raw:string){
      if(!raw.trim())throw new Error("模型没有返回内容");
      const result=await finish(raw);
      if(task&&!await task.finish(result))throw new Error("任务已取消，已保存的草稿仍可查看");
      return result;
    }
    // Both the stream and JSON fallback persist checkpoints before declaring
    // success. At most the unacknowledged buffered fragment can be lost.
    if(input.stream&&response.headers.get("Content-Type")?.includes("text/event-stream")){
      if(!response.body){clearTimeout(timer);await failTask("NO_STREAM");return error("模型不支持流式输出",502);}
      const reader=response.body.getReader(),decoder=new TextDecoder(),encoder=new TextEncoder();
      let buffer="",pending="",full=prefix,cancelled=false,terminal=false,doneMarker=false,truncated=false,lastCheckpoint=Date.now();
      const stream=new ReadableStream({
        start(out){void (async()=>{
          const emit=(item:unknown)=>out.enqueue(encoder.encode(event(item)));
          async function flush(){
            if(!pending)return;
            const delta=pending;pending="";
            if(task&&!await task.append(delta))throw new Error("任务已取消");
            full+=delta;lastCheckpoint=Date.now();
            if(!cancelled)emit({delta});
          }
          function parseLine(line:string){
            if(!line.startsWith("data:"))return;
            const raw=line.slice(5).trim();if(raw==="[DONE]"){terminal=true;doneMarker=true;return;}
            try{
              const parsed=JSON.parse(raw) as {choices?:Array<{delta?:{content?:string};finish_reason?:string}>;usage?:unknown};const choice=parsed.choices?.[0];metadata.usage=parseUsage(parsed.usage)||metadata.usage;
              if(choice?.delta?.content)pending+=choice.delta.content;
              if(choice?.finish_reason){terminal=true;if(choice.finish_reason!=="stop")truncated=true;}
            }catch{/* Ignore non-content SSE events. */}
          }
          try{
            if(taskId)emit({taskId});
            if(prefix)emit({delta:prefix});
            let pendingRead:Promise<ReadableStreamReadResult<Uint8Array>>|null=null;
            while(!cancelled){
              pendingRead??=reader.read();
              // If upstream stalls after a small fragment, checkpoint it on a
              // timer rather than waiting indefinitely for another token.
              let next:ReadableStreamReadResult<Uint8Array>;
              if(pending){
                let timerId:ReturnType<typeof setTimeout>|undefined;
                const tick=new Promise<null>(resolve=>{timerId=setTimeout(()=>resolve(null),Math.max(10,600-(Date.now()-lastCheckpoint)));});
                const outcome=await Promise.race([pendingRead,tick]).finally(()=>{if(timerId)clearTimeout(timerId);});
                if(outcome===null){await flush();continue;}
                next=outcome;
              }else next=await pendingRead;
              pendingRead=null;
              const {done,value}=next;
              if(done){
                buffer+=decoder.decode();if(buffer)parseLine(buffer);
                await flush();clearTimeout(timer);
                if(cancelled)return;
                if(!terminal||truncated){await failTask(truncated?"OUTPUT_TRUNCATED":"STREAM_INTERRUPTED");emit({error:"模型输出未正常完成，已保存收到的草稿。",taskId});out.close();return;}
                emit({done:true,...await saveFinal(full)});out.close();return;
              }
              buffer+=decoder.decode(value,{stream:true});
              const lines=buffer.split("\n");buffer=lines.pop()||"";
              for(const line of lines){parseLine(line);if(pending.length>=1024||pending&&Date.now()-lastCheckpoint>600)await flush();}
              if(doneMarker){await flush();clearTimeout(timer);try{await reader.cancel();}catch{}
                if(cancelled)return;
                if(truncated){await failTask("OUTPUT_TRUNCATED");emit({error:"模型输出达到上限，已保留草稿。",taskId});out.close();return;}
                emit({done:true,...await saveFinal(full)});out.close();return;
              }
            }
          }catch(e){
            clearTimeout(timer);controller.abort();
            // A final bounded fragment is saved best-effort, never represented
            // as a completed response without a validated finish marker.
            if(pending&&!cancelled){try{await flush();}catch{}}
            await failTask("STREAM_INTERRUPTED");
            if(!cancelled){try{emit({error:e instanceof Error?e.message:"生成中断",taskId});out.close();}catch{}}
          }
        })();},
        async cancel(){cancelled=true;clearTimeout(timer);controller.abort();try{await reader.cancel();}catch{}await failTask("CLIENT_DISCONNECTED");}
      });
      return new Response(stream,{headers:sseHeaders});
    }
    let result:{choices?:Array<{message?:{content?:string};finish_reason?:string}>;error?:{message?:string};usage?:unknown};
    try{result=await response.json() as typeof result;}finally{clearTimeout(timer);}
    metadata.usage=parseUsage(result.usage);
    const choice=result.choices?.[0],content=choice?.message?.content;
    if(!content){await failTask("EMPTY_RESPONSE");return error("模型没有返回内容",502);}
    if(task&&!await task.append(content))return error("任务已取消，已保存的草稿仍可查看",409);
    if(choice?.finish_reason&&choice.finish_reason!=="stop"){await failTask("OUTPUT_TRUNCATED");return error("模型输出未正常完成，已保存收到的草稿",502);}
    const complete=await saveFinal(prefix+content);
    return input.stream?new Response(event({taskId})+event({delta:prefix+content})+event({done:true,...complete}),{headers:sseHeaders}):Response.json(complete);
  } catch(e) {
    await failTask("GENERATION_ERROR");
    console.error("generation",e instanceof Error?e.name:"Error");
    return error(e instanceof Error ? e.message : "生成失败，请稍后重试",502);
  }
}

export async function POST(request:Request){const denied=await requireAdmin(request);return denied||privateResponse(await handlePOST(request));}
