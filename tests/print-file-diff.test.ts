vi.mock('server-only',()=>({}))
import { describe, expect, it, vi } from 'vitest'
import { diffPrintMeta, retentionEligible, type PrintFileMeta } from '@/lib/print-file-diff'
import { extractPrintMeta, aiSummarizeDiff, buildDiff } from '@/server/print-file-diff'
const base: PrintFileMeta = { pageCount:1,pageBoxes:['595x842pt'],texts:['Hello','Made in China'],spotColors:['PANTONE 185 C'],fonts:['ABCDEE+Arial'],imageHashes:['abc 100x100'],colorValues:['CMYK 0/1/0.8/0'] }
describe('印刷稿差异',()=>{
  it('检出文字/专色/颜色/页数变化',()=>{
    const items=diffPrintMeta(base,{...base,pageCount:2,texts:['Hello','Made in PRC','6901234567890'],spotColors:['PANTONE 186 C'],colorValues:['CMYK 0/0.9/0.8/0']})
    const labels=items.map(i=>i.label).join(',')
    expect(labels).toContain('页数');expect(labels).toContain('文字');expect(labels).toContain('专色');expect(labels).toContain('颜色')
    expect(items.flatMap(i=>i.detail).join()).toContain('6901234567890')
  })
  it('无差异明确标注第二档未检',()=>{
    expect(diffPrintMeta(base,base)[0].detail).toContain('第二档')
  })
  it('锁定/确认/当前版不清理',()=>{
    expect(retentionEligible({versionStatus:'draft',isCurrent:false,locked:true,ageDays:999})).toBe(false)
    expect(retentionEligible({versionStatus:'confirmed',isCurrent:false,locked:false,ageDays:999})).toBe(false)
    expect(retentionEligible({versionStatus:'void',isCurrent:false,locked:false,ageDays:999})).toBe(true)
  })
  it('合成 PDF 提取专色字体颜色',async()=>{
    const pdf=Buffer.from('%PDF-1.4\n1 0 obj<</Type/Page/MediaBox[0 0 595 842]/Resources<</ColorSpace<</CS1[/Separation/PANTONE#20185#20C/DeviceCMYK]>>/Font<</F1<</BaseFont/ABCDEE+Arial>>>>>>/Contents 2 0 R>>endobj\n2 0 obj<</Length 20>>stream\n0 1 0.8 0 k\nendstream endobj\n%%EOF')
    const meta=await extractPrintMeta(pdf,'a.pdf')
    expect(meta?.spotColors.join()).toContain('PANTONE')
    expect(meta?.fonts.join()).toContain('Arial')
    expect(meta?.colorValues.join()).toContain('CMYK')
  })
  it('合成 .ai：PDF 兼容版走 PDF 检测，非兼容版明确未检测',async()=>{
    const aiV1=Buffer.from('%PDF-1.6\n1 0 obj<</Type/Page/MediaBox[0 0 595 842]/Resources<</ColorSpace<</CS1[/Separation/PANTONE#20185#20C/DeviceCMYK]>>/Font<</F1<</BaseFont/ABCDEE+Arial>>>>>>/Contents 2 0 R>>endobj\n2 0 obj<</Length 20>>stream\n0 1 0.8 0 k\nendstream endobj\n%%EOF')
    const aiV2=Buffer.from(aiV1.toString().replace('185','186').replace('0 1 0.8 0','0 0.9 0.8 0'))
    const meta=await extractPrintMeta(aiV1,'盒子.ai')
    expect(meta?.spotColors.join()).toContain('PANTONE');expect(meta?.fonts.join()).toContain('Arial');expect(meta?.colorValues.join()).toContain('CMYK')
    const items=await buildDiff(aiV1,'盒子.ai',aiV2,'盒子.ai')
    expect(items.map(i=>i.label).join()).toContain('专色');expect(items.map(i=>i.label).join()).toContain('颜色')
    const ps=Buffer.from('%!PS-Adobe-3.0\n%%Creator: Adobe Illustrator')
    expect(await extractPrintMeta(ps,'盒子.ai')).toBeNull()
    const un=await buildDiff(aiV1,'盒子.ai',ps,'盒子.ai')
    expect(un[0].kind).toBe('unsupported_ai');expect(un[0].detail).toContain('未检测不等于无更改')
    const beforeBad=await buildDiff(ps,'盒子.ai',aiV2,'盒子.ai')
    expect(beforeBad[0].kind).toBe('unsupported_before');expect(beforeBad[0].detail).toContain('不等于无更改')
  })
  it('AI mock 摘要且无配置降级',async()=>{
    const old={...process.env};delete process.env.LLM_API_BASE_URL;delete process.env.LLM_MODEL
    expect(await aiSummarizeDiff([{kind:'text',label:'文字新增',detail:'x'}])).toBeNull()
    process.env.LLM_API_BASE_URL='https://example.invalid/v1';process.env.LLM_MODEL='mock'
    const fetchMock=vi.fn(async()=>new Response(JSON.stringify({choices:[{message:{content:'AI推测：文字有新增'}}]}),{status:200}))
    expect(await aiSummarizeDiff([{kind:'text',label:'文字新增',detail:'x'}],fetchMock as never)).toContain('AI推测')
    Object.assign(process.env,old)
  })
})
