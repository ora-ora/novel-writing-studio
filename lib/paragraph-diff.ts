// Preserve line endings and every character. The author chooses whole changed
// blocks; identical paragraphs always pass through untouched.
export type TextHunk={before:string;after:string;changed:boolean};
const lines=(text:string)=>text.match(/[^\n]*\n|[^\n]+$/g)||[];
export function paragraphDiff(before:string,after:string):TextHunk[]{
 if(before===after)return [{before,after,changed:false}];
 const a=lines(before),b=lines(after),hunks:TextHunk[]=[];
 function add(x:string,y:string,changed:boolean){
  const previous=hunks.at(-1);
  if(previous?.changed===changed){previous.before+=x;previous.after+=y;}
  else hunks.push({before:x,after:y,changed});
 }
 // Cap quadratic work for very long chapters. Retain exact common prefix and
 // suffix, and make the middle one explicit selectable block.
 if(a.length*b.length>160000){
  let start=0,end=0;while(start<a.length&&start<b.length&&a[start]===b[start])start++;
  while(end<a.length-start&&end<b.length-start&&a[a.length-1-end]===b[b.length-1-end])end++;
  if(start)add(a.slice(0,start).join(""),b.slice(0,start).join(""),false);
  add(a.slice(start,a.length-end).join(""),b.slice(start,b.length-end).join(""),true);
  if(end)add(a.slice(a.length-end).join(""),b.slice(b.length-end).join(""),false);
  return hunks;
 }
 const width=b.length+1,dp=new Uint16Array((a.length+1)*width);
 for(let i=a.length-1;i>=0;i--)for(let j=b.length-1;j>=0;j--)dp[i*width+j]=a[i]===b[j]?1+dp[(i+1)*width+j+1]:Math.max(dp[(i+1)*width+j],dp[i*width+j+1]);
 let i=0,j=0;
 while(i<a.length||j<b.length){
  if(i<a.length&&j<b.length&&a[i]===b[j]){add(a[i++],b[j++],false);}
  else if(i<a.length&&(j===b.length||dp[(i+1)*width+j]>=dp[i*width+j+1]))add(a[i++],"",true);
  else add("",b[j++],true);
 }
 return hunks;
}
export function applyParagraphChoices(hunks:TextHunk[],selected:Iterable<number>){
 const choices=new Set(selected);return hunks.map((h,i)=>h.changed&&!choices.has(i)?h.before:h.after).join("");
}
