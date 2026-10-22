import {ChapterReader} from "../../../../ReadingLibrary";
export default async function ChapterPage({params}:{params:Promise<{id:string;chapterId:string}>}){const {id,chapterId}=await params;return <ChapterReader id={id} chapterId={chapterId}/>;}
