import 'server-only'
import { createHash } from 'node:crypto'
import { getDocumentProxy } from 'unpdf'
import { diffPrintMeta, type DiffItem, type PrintFileMeta } from '@/lib/print-file-diff'
import { isAiFileName, isPdfCompatibleHead } from '@/lib/order-files'
import { sanitizeDbText } from '@/lib/text-sanitize'
export type { DiffItem }
const cap=(a:string[],n=200)=>[...new Set(a.map(x=>sanitizeDbText(x).trim()).filter(Boolean))].slice(0,n)
// PDF 字符串解码：字面串/十六进制串都先还原字节，带 BOM 的按 UTF-16 解，
// 否则按 latin1 保留。旧实现字面串不解 UTF-16，图层名变成 þÿ..\0 乱码带 NUL 入库被拒。
function decodePdfStringBytes(bytes:number[]):string{
  if(bytes[0]===0xFE&&bytes[1]===0xFF){let out='';for(let i=2;i+1<bytes.length;i+=2)out+=String.fromCharCode((bytes[i]<<8)|bytes[i+1]);return sanitizeDbText(out)}
  if(bytes[0]===0xFF&&bytes[1]===0xFE){let out='';for(let i=2;i+1<bytes.length;i+=2)out+=String.fromCharCode(bytes[i]|(bytes[i+1]<<8));return sanitizeDbText(out)}
  return sanitizeDbText(String.fromCharCode(...bytes))
}
function decodePdfLiteral(raw:string):string{
  const bytes:number[]=[]
  for(let i=0;i<raw.length;i++){
    const c=raw[i]
    if(c==='\\'&&i+1<raw.length){
      const n=raw[i+1]
      if(n>='0'&&n<='7'){let oct=n;i++;while(i+1<raw.length&&raw[i+1]>='0'&&raw[i+1]<='7'&&oct.length<3){oct+=raw[++i]}bytes.push(parseInt(oct,8)&0xFF);continue}
      const esc:Record<string,number>={n:10,r:13,t:9,b:8,f:12,'(':40,')':41,'\\':92}
      if(n in esc){bytes.push(esc[n]);i++;continue}
      if(n==='\n'||n==='\r'){i++;continue}
      bytes.push(n.charCodeAt(0)&0xFF);i++;continue
    }
    bytes.push(c.charCodeAt(0)&0xFF)
  }
  return decodePdfStringBytes(bytes)
}
function decodePdfHex(hex:string):string{
  const h=hex.length%2?hex+'0':hex;const bytes:number[]=[]
  for(let i=0;i+1<h.length;i+=2)bytes.push(parseInt(h.slice(i,i+2),16))
  return decodePdfStringBytes(bytes)
}
function decodeSpotName(name:string):string{
  try{return sanitizeDbText(decodeURIComponent(name.replace(/#([0-9A-Fa-f]{2})/g,'%$1')))}catch{return sanitizeDbText(name)}
}
export async function extractPrintMeta(buffer:Uint8Array):Promise<PrintFileMeta|null>{
  // .ai PDF 兼容版文件头为 %PDF-，与 PDF 走同一套检测；非兼容版返回 null 由上层明示未检测
  if(!isPdfCompatibleHead(buffer.subarray(0,5)))return null
  const raw=Buffer.from(buffer).toString('latin1')
  const spot=cap([...raw.matchAll(/\/Separation\s*\/([^\s/<>\[\]()]+)/g)].map(m=>decodeSpotName(m[1])))
  const fonts=cap([...raw.matchAll(/\/BaseFont\s*\/([^\s/<>\[\]()]+)/g)].map(m=>m[1]))
  const colors=cap([...raw.matchAll(/([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+k\b/g)].map(m=>`CMYK ${m.slice(1,5).join('/')}`))
  const images=cap([...raw.matchAll(/\/Subtype\s*\/Image[\s\S]{0,200}?\/Width\s+(\d+)[\s\S]{0,200}?\/Height\s+(\d+)/g)]
    .map(m=>createHash('sha256').update(m[0]).digest('hex').slice(0,12)+` ${m[1]}x${m[2]}`))
  const layers=cap([...raw.matchAll(/\/Type\s*\/OCG[\s\S]{0,300}?\/Name\s*(?:\(((?:\\.|[^\\()])*)\)|<([0-9A-Fa-f\s]+)>)/g)].map(m=>
    m[1]!=null?decodePdfLiteral(m[1]):decodePdfHex(m[2].replace(/\s/g,''))))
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
      for(const it of tc.items as Array<{str?:string;transform?:number[];width?:number;height?:number}>){const cleanStr=it.str?sanitizeDbText(it.str).trim():''
      if(cleanStr){
        texts.push(cleanStr)
        const tr=it.transform;if(tr&&vp.width>0&&vp.height>0&&textItems.length<500){
          const w=Math.max(it.width??0,Math.abs(tr[0])*cleanStr.length*0.5),h=Math.max(it.height??Math.abs(tr[3]),6)
          textItems.push({str:cleanStr,page:i,rect:{x:Math.min(1,Math.max(0,tr[4]/vp.width)),y:Math.min(1,Math.max(0,1-(tr[5]+h)/vp.height)),w:Math.min(1,w/vp.width),h:Math.min(1,h/vp.height)}})
        }
      }}
    }
  }catch{/* 解析失败仍返回原始扫描结果 */}
  return{pageCount,pageBoxes:cap(boxes),texts:cap(texts,500),spotColors:spot,fonts,imageHashes:images,colorValues:colors,layers,textItems}
}
export async function buildDiff(before:Uint8Array|null,beforeName:string,after:Uint8Array,afterName:string):Promise<DiffItem[]>{
  const a=await extractPrintMeta(after)
  if(!a)return isAiFileName(afterName)
    ?[{kind:'unsupported_ai',label:'AI 非 PDF 兼容版，未做内容差异检测',detail:'此 .ai 保存时未勾选「创建 PDF 兼容文件」，页数/尺寸/文字/专色/字体/图片/CMYK 均未检测，未检测不等于无更改；请另存 PDF 兼容版（或导出 PDF）重新上传，或人工核对并填写更新说明'}]
    :[{kind:'unsupported',label:'非 PDF 印刷稿，未做内容差异检测',detail:'程序差异仅支持 PDF 与 PDF 兼容版 AI；未检测不等于无更改，请人工核对并填写更新说明'}]
  const b=before?await extractPrintMeta(before):null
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
        {role:'user',content:JSON.stringify(items.map(i=>({...i,label:sanitizeDbText(i.label),detail:sanitizeDbText(i.detail)})))}],temperature:0.2})})
    if(!res.ok)return null
    const j=await res.json() as {choices?:Array<{message?:{content?:string}}>}
    return sanitizeDbText(j.choices?.[0]?.message?.content??'').trim().slice(0,2000)||null
  }catch{return null}
}
