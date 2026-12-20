import { describe, expect, it } from 'vitest'
import { canTransitionSample, isSampleIntent, samplePrefillHref } from '@/lib/sample-order'
describe('sample order',()=>{
  it('status flow',()=>{expect(canTransitionSample('pending','sampling')).toBe(true);expect(canTransitionSample('confirmed','void')).toBe(false);expect(canTransitionSample('shipped','confirmed')).toBe(true)})
  it('ai intent and prefill',()=>{expect(isSampleIntent('我要下个打样单')).toBe(true);expect(samplePrefillHref({customerName:'Tiffany',gameName:'POP',quantity:2})).toContain('/sample-orders/new?')})
})
