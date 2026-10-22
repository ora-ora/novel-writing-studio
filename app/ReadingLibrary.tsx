"use client";
import {CSSProperties,useEffect,useRef,useState} from "react";
import {BookOpen,ChevronLeft,ChevronRight,Search,Settings2,List,ArrowUpRight} from "lucide-react";
import {Dialog,DialogContent,DialogHeader,DialogTitle} from "@/components/ui/dialog";
type Book={id:string;title:string;author:string;intro:string;tags:string;status:string;revision:number;updated_at:string;has_cover:number;chapter_count:number;words:number};
type Chapter={id:string;title:string;position:number;revision:number;words:number};
type Progress={chapterId:string;progress:number;title:string};
type ReaderData={book:Book;chapter:Chapter&{body:string;number:number};previous:{id:string;title:string}|null;next:{id:string;title:string}|null};
const url=(id:string,chapterId?:string)=>"/novels/"+encodeURIComponent(id)+(chapterId?"/chapters/"+encodeURIComponent(chapterId):"");
const words=(n:number)=>n>=10000?(n/10000).toFixed(1)+" 万":n.toLocaleString("zh-CN");
const date=(value:string)=>new Date(value).toLocaleDateString("zh-CN",{timeZone:"Asia/Shanghai"});
const tags=(value:string)=>value.split(",").filter(Boolean);
async function library<T,>(params:Record<string,string>,signal?:AbortSignal):Promise<T>{
 const response=await fetch("/api/library?"+new URLSearchParams(params),{cache:"no-store",signal});const data=await response.json() as T&{error?:string};
 if(!response.ok)throw new Error(data.error||"暂时无法读取，请稍后重试");return data;
}
function Header({back=false}:{back?:boolean}){
 return <header className="public-header"><a className="public-brand" href="/"><span className="public-brand-mark"><BookOpen size={21}/></span>纸间<span>小说书城</span></a><nav>{back&&<a href="/">全部小说</a>}<a className="public-manage-link" href="/manage">管理 <ArrowUpRight size={15}/></a></nav></header>;
}
function Cover({book,large=false}:{book:Pick<Book,"id"|"title"|"author"|"has_cover"|"revision">;large?:boolean}){
 const hue=[...book.id].reduce((n,c)=>n+c.charCodeAt(0),0)%75+135;
 const [failed,setFailed]=useState(false);
 return <div className={"public-cover "+(large?"cover-large":"")} style={{"--cover-hue":hue} as CSSProperties}>{book.has_cover&&!failed?<img src={"/api/library?"+new URLSearchParams({view:"cover",id:book.id,v:String(book.revision)})} alt={book.title+"封面"} loading="lazy" onError={()=>setFailed(true)}/>:<><span className="cover-edition">纸间 · 原创故事</span><strong>{book.title}</strong><span className="cover-author">{book.author} 著</span><span className="cover-line"/></>}</div>;
}
function Badges({book}:{book:Book}){return <div className="public-badges"><span className={book.status==="completed"?"badge-complete":""}>{book.status==="completed"?"已完结":"连载中"}</span>{tags(book.tags).map(tag=><span key={tag}>{tag}</span>)}</div>;}
function ErrorState({error,retry}:{error:string;retry?:()=>void}){return <div className="public-empty" role="alert"><BookOpen size={32}/><h2>暂时无法打开</h2><p>{error}</p><div>{retry&&<button className="public-button" onClick={retry}>重新读取</button>}<a href="/">返回书城</a></div></div>;}
function Skeleton(){return <div className="public-loading" role="status" aria-label="正在加载小说">{Array.from({length:6},(_,i)=><div key={i}><i/><span/><span/></div>)}</div>;}
export default function ReadingLibrary(){
 const [query,setQuery]=useState(""),[search,setSearch]=useState(""),[tag,setTag]=useState(""),[status,setStatus]=useState(""),[page,setPage]=useState(1),[retry,setRetry]=useState(0);
 const [data,setData]=useState<{books:Book[];total:number;tags:string[];size:number}|null>(null),[error,setError]=useState(""),[loading,setLoading]=useState(true);
 useEffect(()=>{
  const controller=new AbortController();setLoading(true);setError("");
  library<{books:Book[];total:number;tags:string[];size:number}>({q:search,tag,status,page:String(page)},controller.signal).then(setData).catch(e=>{if(!controller.signal.aborted)setError(e.message);}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
  return()=>controller.abort();
 },[search,tag,status,page,retry]);
 return <div className="public-shell"><Header/><main className="bookstore-main">
  <section className="bookstore-heading"><div><span className="public-kicker">公开书库</span><h1>故事，翻开就开始。</h1><p>寻找下一本想读的小说，跟随故事继续往前。</p></div><span className="bookstore-count">{data?.total??"—"} <small>部已发布小说</small></span></section>
  <div className="bookstore-tools"><form className="public-search" onSubmit={e=>{e.preventDefault();setSearch(query.trim());setPage(1);}}><Search size={18}/><input aria-label="搜索书名或作者" placeholder="搜索书名或作者" value={query} onChange={e=>setQuery(e.target.value)} maxLength={120}/><button type="submit">搜索</button></form><select aria-label="筛选题材标签" value={tag} onChange={e=>{setTag(e.target.value);setPage(1);}}><option value="">全部标签</option>{data?.tags.map(t=><option value={t} key={t}>{t}</option>)}</select><select aria-label="筛选连载状态" value={status} onChange={e=>{setStatus(e.target.value);setPage(1);}}><option value="">全部状态</option><option value="ongoing">连载中</option><option value="completed">已完结</option></select></div>
  <div className="bookstore-section-label"><h2>{search||tag||status?"筛选结果":"全部小说"}</h2><span>按最近发布更新排序</span></div>
  {loading?<Skeleton/>:error?<ErrorState error={error} retry={()=>setRetry(n=>n+1)}/>:data?.books.length?<><div className="public-book-grid">{data.books.map(book=><article className="public-book-card" key={book.id}><a href={url(book.id)} className="book-card-link"><Cover book={book}/><div className="book-card-info"><Badges book={book}/><h3>{book.title}</h3><p className="book-author">{book.author}</p><p className="book-card-intro">{book.intro}</p><div className="book-card-stats"><span>{book.chapter_count} 章 · {words(book.words)}字</span><time dateTime={book.updated_at}>{date(book.updated_at)} 更新</time></div></div></a></article>)}</div><nav className="public-pagination" aria-label="小说列表分页"><button disabled={page<=1} onClick={()=>{setPage(n=>n-1);window.scrollTo({top:0});}}><ChevronLeft size={16}/> 上一页</button><span>第 {page} / {Math.max(1,Math.ceil(data.total/data.size))} 页</span><button disabled={page*data.size>=data.total} onClick={()=>{setPage(n=>n+1);window.scrollTo({top:0});}}>下一页 <ChevronRight size={16}/></button></nav></>:<div className="public-empty"><BookOpen size={38}/><h2>{search||tag||status?"没有找到相符的小说":"这里的故事，还在写。"}</h2><p>{search||tag||status?"换个关键词，或清除筛选再看看。":"作者发布小说后，会在这里与你相遇。"}</p>{(search||tag||status)&&<button className="public-button" onClick={()=>{setQuery("");setSearch("");setTag("");setStatus("");setPage(1);}}>清除筛选</button>}</div>}
 </main><footer className="public-footer">纸间 · 把故事留给下一页</footer></div>;
}
export function BookDetail({id}:{id:string}){
 const [data,setData]=useState<{book:Book;chapters:Chapter[]}|null>(null),[error,setError]=useState(""),[retry,setRetry]=useState(0),[progress,setProgress]=useState<Progress|null>(null),[query,setQuery]=useState(""),[reverse,setReverse]=useState(false);
 useEffect(()=>{const c=new AbortController();setError("");setData(null);library<{book:Book;chapters:Chapter[]}>({view:"book",id},c.signal).then(setData).catch(e=>{if(!c.signal.aborted)setError(e.message);});try{setProgress(JSON.parse(localStorage.getItem("public-reading:"+id)||"null"));}catch{}return()=>c.abort();},[id,retry]);
 const resume=progress&&data?.chapters.some(c=>c.id===progress.chapterId)?progress:null;
 const chapters=data?.chapters.map((c,index)=>({...c,number:index+1})).filter(c=>(c.title+" "+c.number).includes(query.trim()))||[];
 if(reverse)chapters.reverse();
 return <div className="public-shell"><Header back/><main className="book-detail-main">{error?<ErrorState error={error} retry={()=>setRetry(n=>n+1)}/>:!data?<Skeleton/>:<><section className="book-detail-hero"><Cover book={data.book} large/><div className="book-detail-copy"><span className="public-kicker">纸间书库</span><h1>{data.book.title}</h1><p className="book-author">{data.book.author} 著</p><Badges book={data.book}/><p className="book-detail-stats">{data.chapters.length} 章 · {words(data.book.words)}字 · {date(data.book.updated_at)} 更新</p><p className="book-detail-intro">{data.book.intro}</p><div className="book-reading-actions">{resume?<a className="public-button" href={url(id,resume.chapterId)}>继续阅读</a>:data.chapters[0]&&<a className="public-button" href={url(id,data.chapters[0].id)}>开始阅读 <ChevronRight size={17}/></a>}{resume&&data.chapters[0]&&<a href={url(id,data.chapters[0].id)}>从第一章开始</a>}{data.chapters.at(-1)&&<a href={url(id,data.chapters.at(-1)!.id)}>最新章节</a>}</div>{resume&&<small className="reading-progress-hint">上次读到：{resume.title} · 阅读位置保存在当前浏览器</small>}</div></section>
 <section className="public-directory"><div className="public-directory-head"><h2>章节目录 <small>{data.chapters.length} 章</small></h2><div><input aria-label="搜索章节" placeholder="搜索章节" value={query} onChange={e=>setQuery(e.target.value)}/><button onClick={()=>setReverse(!reverse)}>{reverse?"切换正序":"切换倒序"}</button></div></div><div className="public-chapter-grid">{chapters.map(chapter=><a key={chapter.id} href={url(id,chapter.id)}><span>{String(chapter.number).padStart(2,"0")}</span><strong>{chapter.title}</strong><small>{words(chapter.words)}字</small></a>)}</div>{!chapters.length&&<p className="public-directory-empty">没有找到相符章节。</p>}</section></>}</main><footer className="public-footer"><a href="/">返回全部小说</a></footer></div>;
}
export function ChapterReader({id,chapterId}:{id:string;chapterId:string}){
 const [data,setData]=useState<ReaderData|null>(null),[error,setError]=useState(""),[retry,setRetry]=useState(0),[settings,setSettings]=useState(false),[directory,setDirectory]=useState(false),[catalog,setCatalog]=useState<Chapter[]>([]),[catalogError,setCatalogError]=useState("");
 const [font,setFont]=useState(19),[line,setLine]=useState(2),[theme,setTheme]=useState("paper");const article=useRef<HTMLElement>(null);
 useEffect(()=>{try{const stored=JSON.parse(localStorage.getItem("public-reader-settings")||"{}");if(stored.font)setFont(Math.max(16,Math.min(28,Number(stored.font))));if(stored.line)setLine(Math.max(1.6,Math.min(2.6,Number(stored.line))));if(["paper","light","dark"].includes(stored.theme))setTheme(stored.theme);}catch{}},[]);
 useEffect(()=>{try{localStorage.setItem("public-reader-settings",JSON.stringify({font,line,theme}));}catch{}},[font,line,theme]);
 useEffect(()=>{
  const controller=new AbortController();setData(null);setError("");
  void (async()=>{
   try{
    let cached:ReaderData|null=null;try{cached=JSON.parse(sessionStorage.getItem("public-prefetch:"+id+":"+chapterId)||"null");}catch{}
    if(cached){
     const fresh=await library<{bookRevision:number;chapterRevision:number}>({view:"availability",id,chapterId},controller.signal);
     if(cached.book.revision!==fresh.bookRevision||cached.chapter.revision!==fresh.chapterRevision)cached=null;
    }
    const result=cached||await library<ReaderData>({view:"chapter",id,chapterId},controller.signal);
    if(!controller.signal.aborted)setData(result);
   }catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:"读取失败");}
  })();return()=>controller.abort();
 },[id,chapterId,retry]);
 useEffect(()=>{
  if(!data)return;let timer:ReturnType<typeof setTimeout>;
  const frame=requestAnimationFrame(()=>{try{const saved=JSON.parse(localStorage.getItem("public-reading:"+id)||"null") as Progress|null;if(saved?.chapterId===chapterId&&article.current)window.scrollTo({top:article.current.offsetTop+Math.max(0,Math.min(1,saved.progress))*Math.max(1,article.current.offsetHeight-window.innerHeight+100)});}catch{}});
  function save(){if(!article.current)return;const progress=Math.max(0,Math.min(1,(window.scrollY-article.current.offsetTop)/Math.max(1,article.current.offsetHeight-window.innerHeight+100)));try{localStorage.setItem("public-reading:"+id,JSON.stringify({chapterId,progress,title:data!.chapter.title}));}catch{}}
  const scroll=()=>{clearTimeout(timer);timer=setTimeout(save,160);};
  window.addEventListener("scroll",scroll,{passive:true});window.addEventListener("pagehide",save);
  return()=>{cancelAnimationFrame(frame);clearTimeout(timer);save();window.removeEventListener("scroll",scroll);window.removeEventListener("pagehide",save);};
 },[data,id,chapterId,font,line]);
 useEffect(()=>{
  if(!data?.next)return;const controller=new AbortController();
  library<ReaderData>({view:"chapter",id,chapterId:data.next.id},controller.signal).then(next=>{try{sessionStorage.setItem("public-prefetch:"+id+":"+next.chapter.id,JSON.stringify(next));}catch{}}).catch(()=>{});
  return()=>controller.abort();
 },[data,id]);
 async function openDirectory(){setDirectory(true);if(catalog.length)return;setCatalogError("");try{const result=await library<{chapters:Chapter[]}>({view:"book",id});setCatalog(result.chapters);}catch(e){setCatalogError(e instanceof Error?e.message:"读取失败");}}
 return <div className={"public-shell public-reader-shell theme-"+theme}><Header back/><main className="public-reader-main">{error?<ErrorState error={error} retry={()=>setRetry(n=>n+1)}/>:!data?<div className="public-reader-loading" role="status">正在翻开这一章…</div>:<><div className="reader-breadcrumb"><a href={url(id)}>{data.book.title}</a><span>/</span><span>第 {data.chapter.number} 章</span><button onClick={()=>setSettings(!settings)} aria-expanded={settings}><Settings2 size={17}/> 阅读设置</button></div>
 {settings&&<section className="public-reader-settings"><label>字号 <input type="range" min={16} max={28} value={font} onChange={e=>setFont(Number(e.target.value))}/><span>{font}</span></label><label>行距 <input type="range" min={1.6} max={2.6} step={0.1} value={line} onChange={e=>setLine(Number(e.target.value))}/><span>{line.toFixed(1)}</span></label><div>{[["paper","纸色"],["light","明亮"],["dark","夜间"]].map(([key,label])=><button key={key} aria-pressed={theme===key} onClick={()=>setTheme(key)}>{label}</button>)}</div></section>}
 <article ref={article} className="public-reader-article" style={{fontSize:font,lineHeight:line}}><header><span>第 {data.chapter.number} 章</span><h1>{data.chapter.title}</h1><p>{data.book.author} · {words(data.chapter.body.length)}字</p></header><div className="public-reader-prose">{data.chapter.body.split(/\n+/).filter(p=>p.trim()).map((paragraph,index)=><p key={index}>{paragraph}</p>)}</div></article>
 <div className="reader-chapter-end">{data.next?<><p>这一章读完了，故事还在继续。</p><a className="public-button" href={url(id,data.next.id)}>下一章：{data.next.title} <ChevronRight size={17}/></a></>:<><BookOpen size={26}/><p>{data.book.status==="completed"?"全书完，感谢阅读。":"已读至最新章节，等待故事继续。"}</p><a href={url(id)}>返回作品目录</a></>}</div>
 <nav className="public-reader-bottom" aria-label="阅读章节切换">{data.previous?<a href={url(id,data.previous.id)}><ChevronLeft size={18}/>上一章</a>:<span aria-disabled="true"><ChevronLeft size={18}/>上一章</span>}<button onClick={()=>void openDirectory()}><List size={19}/>目录</button>{data.next?<a href={url(id,data.next.id)}>下一章<ChevronRight size={18}/></a>:<span aria-disabled="true">已到最新<ChevronRight size={18}/></span>}</nav></>}</main>
 <Dialog open={directory} onOpenChange={setDirectory}><DialogContent className="settings-dialog public-directory-dialog"><DialogHeader><DialogTitle>{data?.book.title||"章节目录"}</DialogTitle></DialogHeader>{catalogError?<p role="alert">{catalogError}<button onClick={()=>void openDirectory()}>重试</button></p>:!catalog.length?<p role="status">正在读取目录…</p>:<div className="public-chapter-grid">{catalog.map((chapter,index)=><a key={chapter.id} href={url(id,chapter.id)} aria-current={chapter.id===chapterId?"page":undefined}><span>{index+1}</span><strong>{chapter.title}</strong></a>)}</div>}</DialogContent></Dialog></div>;
}
