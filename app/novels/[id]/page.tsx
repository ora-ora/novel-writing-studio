import {BookDetail} from "../../ReadingLibrary";
export default async function NovelPage({params}:{params:Promise<{id:string}>}){const {id}=await params;return <BookDetail id={id}/>;}
