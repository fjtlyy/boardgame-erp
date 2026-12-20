import { describe,it,expect } from 'vitest'
import { diffSampleData, sampleRevisionKindFor } from '@/lib/sample-order-chain'
import { canTransitionSample } from '@/lib/sample-order'
const base={customerName:'客户甲',gameName:'游戏A',quantity:2,feeCents:10000,currency:'USD',dueDate:'2027-01-15',status:'sampling',
  artworkFileId:'f1',specText:'卡 55×55',components:[{alias:'卡牌',values:{size:'55×55',printMethod:'四色',material:'300g铜版'}},
  {alias:'盒子',values:{boxStyle:'天地盒',boxSize:'100×100×100',surface:'哑膜'}}]}
describe('sample order chain',()=>{
  it('diffs card size box style print fee due status per field',()=>{
    const next={...base,quantity:3,feeCents:12000,dueDate:'2027-01-20',status:'shipped',specText:'卡 63×88',
      components:[{alias:'卡牌',values:{size:'63×88',printMethod:'四色+专色',material:'300g铜版'}},
      {alias:'盒子',values:{boxStyle:'两头插',boxSize:'50×100×30',surface:'亮膜'}}]}
    const labels=diffSampleData(base,next).map(c=>c.label)
    expect(labels).toContain('卡牌·尺寸'); expect(labels).toContain('卡牌·印刷方式')
    expect(labels).toContain('盒子·盒子样式'); expect(labels).toContain('盒子·表面处理')
    expect(labels).toContain('数量'); expect(labels).toContain('费用(分)'); expect(labels).toContain('交期'); expect(labels).toContain('状态')
    const card=diffSampleData(base,next).find(c=>c.label==='卡牌·尺寸')
    expect(card).toMatchObject({before:'55×55',after:'63×88'})
  })
  it('no change no diff; file-only change is file_changed',()=>{
    expect(diffSampleData(base,base)).toEqual([])
    const ch=diffSampleData(base,{...base,artworkFileId:'f2'})
    expect(sampleRevisionKindFor(ch)).toBe('file_changed')
  })
  it('confirmed can return to sampling for further chain',()=>{
    expect(canTransitionSample('confirmed','sampling')).toBe(true)
    expect(canTransitionSample('confirmed','void')).toBe(false)
  })
})
