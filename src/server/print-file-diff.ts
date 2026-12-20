import 'server-only'
import { createHash } from 'node:crypto'
import { getDocumentProxy } from 'unpdf'
import { diffPrintMeta, type DiffItem, type PrintFileMeta } from '@/lib/print-file-diff'
export type { DiffItem }
const cap=(a:string[],n=200)=>[...new Set(a)].slice(0,n)
export async function extractPrintMeta(buffer:Uint8Array,fileName:string):Promise<PrintFileMeta|null>{
  if(!/\.pdf$/i.test(fileName)&&!buffer.subarray(0,5).toString().startsWith('%PDF'))return null
  const raw=Buffer.from(buffer).toString('latin1')
  const spot=cap([...raw.matchAll(/\/Separation\s*\/([^\s/<>\[\]()]+)/g)].map(m=>decodeURIComponent(m[1].replace(/#([0-9A-Fa-f]{2})/g,'%$1'))))
  const fonts=cap([...raw.matchAll(/\/BaseFont\s*\/([^\s/<>\[\]()]+)/g)].map(m=>m[1]))
  const colors=cap([...raw.matchAll(/([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+k\b/g)].map(m=>`CMYK ${m.slice(1,5).join('/')}`))
  const images=cap([...raw.matchAll(/\/Subtype\s*\/Image[\s\S]{0,200}?\/Width\s+(\d+)[\s\S]{0,200}?\/Height\s+(\d+)/g)]
    .map(m=>createHash('sha256').update(m[0]).digest('hex').slice(0,12)+` ${m[1]}x${m[2]}`))
  let pageCount:number|null=null;const boxes:string[]=[];const texts:string[]=[]
  try{
    const pdf=await getDocumentProxy(buffer.slice())
    pageCount=pdf.numPages
    for(let i=1;i<=Math.min(pdf.numPages,50);i++){
      const page=await pdf.getPage(i)
      const vp=page.getViewport({scale:1})
      boxes.push(`${Math.round(vp.width)}x${Math.round(vp.height)}pt`)
      const tc=await page.getTextContent()
      for(const it of tc.items as Array<{str?:string}>)if(it.str?.trim())texts.push(it.str.trim())
    }
  }catch{/* 解析失败仍返回原始扫描结果 */}
  return{pageCount,pageBoxes:cap(boxes),texts:cap(texts,500),spotColors:spot,fonts,imageHashes:images,colorValues:colors}
}
export async function buildDiff(before:Uint8Array|null,beforeName:string,after:Uint8Array,afterName:string):Promise<DiffItem[]>{
  const a=await extractPrintMeta(after,afterName)
  if(!a)return[{kind:'unsupported',label:'非 PDF 印刷稿',detail:'程序差异仅支持 PDF；请人工核对并填写更新说明'}]
  const b=before?await extractPrintMeta(before,beforeName):null
  return diffPrintMeta(b,a)
}
export async function aiSummarizeDiff(items:DiffItem[],fetchImpl:typeof fetch=fetch):Promise<string|null>{
  const base=process.env.LLM_API_BASE_URL?.trim(),model=process.env.LLM_MODEL?.trim()
  if(!base||!model)return null
  try{
    const res=await fetchImpl(`${base.replace(/\/+$/,'')}/chat/completions`,{method:'POST',
      headers:{'Content-Type':'application/json',...(process.env.LLM_API_KEY?{Authorization:`Bearer ${process.env.LLM_API_KEY}`}:{})},
      body:JSON.stringify({model,messages:[
        {role:'system',content:'你是印刷稿变更摘要助手。只根据差异清单写要点，不得编造清单外内容，不得断言条码/颜色已核对。每条以“AI推测：”开头，最多5条。'},
        {role:'user',content:JSON.stringify(items)}],temperature:0.2})})
    if(!res.ok)return null
    const j=await res.json() as {choices?:Array<{message?:{content?:string}}>}
    return j.choices?.[0]?.message?.content?.trim().slice(0,2000)||null
  }catch{return null}
}
