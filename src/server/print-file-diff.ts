import 'server-only'
import { createHash } from 'node:crypto'
import { getDocumentProxy } from 'unpdf'
import { diffPrintMeta, type DiffItem, type PrintFileMeta } from '@/lib/print-file-diff'
import { isAiFileName, isPdfCompatibleHead } from '@/lib/order-files'
export type { DiffItem }
const cap=(a:string[],n=200)=>[...new Set(a)].slice(0,n)
export async function extractPrintMeta(buffer:Uint8Array,_fileName:string):Promise<PrintFileMeta|null>{
  // .ai PDF 兼容版文件头为 %PDF-，与 PDF 走同一套检测；非兼容版返回 null 由上层明示未检测
  if(!isPdfCompatibleHead(buffer.subarray(0,5)))return null
  const raw=Buffer.from(buffer).toString('latin1')
  const spot=cap([...raw.matchAll(/\/Separation\s*\/([^\s/<>\[\]()]+)/g)].map(m=>decodeURIComponent(m[1].replace(/#([0-9A-Fa-f]{2})/g,'%$1'))))
  const fonts=cap([...raw.matchAll(/\/BaseFont\s*\/([^\s/<>\[\]()]+)/g)].map(m=>m[1]))
  const colors=cap([...raw.matchAll(/([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+k\b/g)].map(m=>`CMYK ${m.slice(1,5).join('/')}`))
  const images=cap([...raw.matchAll(/\/Subtype\s*\/Image[\s\S]{0,200}?\/Width\s+(\d+)[\s\S]{0,200}?\/Height\s+(\d+)/g)]
    .map(m=>createHash('sha256').update(m[0]).digest('hex').slice(0,12)+` ${m[1]}x${m[2]}`))
  const layers=cap([...raw.matchAll(/\/Type\s*\/OCG[\s\S]{0,300}?\/Name\s*(?:\(([^)]*)\)|<([0-9A-Fa-f]+)>)/g)].map(m=>{
    if(m[1])return m[1].replace(/\\([()\\])/g,'$1')
    const hex=m[2];let out='';for(let i=0;i+3<hex.length;i+=4)out+=String.fromCharCode(parseInt(hex.slice(i,i+4),16));return out.replace(/^\uFEFF/,'')
  }).filter(Boolean))
  let pageCount:number|null=null;const boxes:string[]=[];const texts:string[]=[]
  const textItems:Array<{str:string;page:number;rect:{x:number;y:number;w:number;h:number}}>=[]
  try{
    const pdf=await getDocumentProxy(buffer.slice())
    pageCount=pdf.numPages
    for(let i=1;i<=Math.min(pdf.numPages,50);i++){
      const page=await pdf.getPage(i)
      const vp=page.getViewport({scale:1})
      boxes.push(`${Math.round(vp.width)}x${Math.round(vp.height)}pt`)
      const tc=await page.getTextContent()
      for(const it of tc.items as Array<{str?:string;transform?:number[];width?:number;height?:number}>)if(it.str?.trim()){
        texts.push(it.str.trim())
        const tr=it.transform;if(tr&&vp.width>0&&vp.height>0&&textItems.length<500){
          const w=Math.max(it.width??0,Math.abs(tr[0])*it.str.length*0.5),h=Math.max(it.height??Math.abs(tr[3]),6)
          textItems.push({str:it.str.trim(),page:i,rect:{x:Math.min(1,Math.max(0,tr[4]/vp.width)),y:Math.min(1,Math.max(0,1-(tr[5]+h)/vp.height)),w:Math.min(1,w/vp.width),h:Math.min(1,h/vp.height)}})
        }
      }
    }
  }catch{/* 解析失败仍返回原始扫描结果 */}
  return{pageCount,pageBoxes:cap(boxes),texts:cap(texts,500),spotColors:spot,fonts,imageHashes:images,colorValues:colors,layers,textItems}
}
export async function buildDiff(before:Uint8Array|null,beforeName:string,after:Uint8Array,afterName:string):Promise<DiffItem[]>{
  const a=await extractPrintMeta(after,afterName)
  if(!a)return isAiFileName(afterName)
    ?[{kind:'unsupported_ai',label:'AI 非 PDF 兼容版，未做内容差异检测',detail:'此 .ai 保存时未勾选「创建 PDF 兼容文件」，页数/尺寸/文字/专色/字体/图片/CMYK 均未检测，未检测不等于无更改；请另存 PDF 兼容版（或导出 PDF）重新上传，或人工核对并填写更新说明'}]
    :[{kind:'unsupported',label:'非 PDF 印刷稿，未做内容差异检测',detail:'程序差异仅支持 PDF 与 PDF 兼容版 AI；未检测不等于无更改，请人工核对并填写更新说明'}]
  const b=before?await extractPrintMeta(before,beforeName):null
  if(before&&!b)return[{kind:'unsupported_before',label:'上一版非 PDF 兼容版，无法比对',detail:'上一确认版不是 PDF/PDF 兼容版 AI，本版内容已提取但无可比对基线，未比对不等于无更改；请人工核对并填写更新说明'}]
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
