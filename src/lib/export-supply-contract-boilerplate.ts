/** 《出口产品供需合同》固定条款与导语（子合同打印 / DOCX 共用） */

import { HAOCHI_COMPANY } from '@/lib/dieline-pdf'

export const EXPORT_SUPPLY_CONTRACT_TITLE = '出口产品供需合同'

export const EXPORT_SUPPLY_CONTRACT_DEMAND_SIDE_NAME = '宁波皓驰进出口贸易有限公司'
export const EXPORT_SUPPLY_CONTRACT_DEMAND_SIDE_CONTACT = '毛女士'

export const EXPORT_SUPPLY_CONTRACT_BRAND = {
  nameCn: EXPORT_SUPPLY_CONTRACT_DEMAND_SIDE_NAME,
  nameEn: HAOCHI_COMPANY.company,
  shortBrand: HAOCHI_COMPANY.brand,
  email: HAOCHI_COMPANY.email,
  phone: HAOCHI_COMPANY.phone,
  web: HAOCHI_COMPANY.web,
  logoPublicPath: '/haochi-logo.png',
  logoFileName: 'haochi-logo.png',
  primaryHex: '232C57',
  primaryCss: '#232C57',
  mutedHex: '5A657D',
  mutedCss: '#5A657D',
  subtleHex: '7A869A',
  borderHex: 'CBD5E1',
  docTypeEn: 'EXPORT SUPPLY CONTRACT',
  footerNotice: '本合同一式两份，供需双方签字盖章后生效 · 商业机密，妥善保管',
} as const

export const EXPORT_SUPPLY_CONTRACT_INTRO =
  '供、需双方本着平等互利、协商一致的原则，同意签订本合同，共同信守下列条款。'

export const EXPORT_SUPPLY_CONTRACT_CLAUSES: readonly string[] = [
  '二、产品质量标准：按出口产品标准生产制作。',
  '三、产品价格条款：本合同价格为固定价。如遇原材料价格或生产条件发生重大变化，由双方协商调整。',
  '四、包装方式及标准：供方按需方提供的尺寸免费提供出口包装材料。',
  '五、交货方式：1. 交货时间：工厂交货期为 21 天（可与主订单「预计交付」对照）；供方负责贴车唛等出厂准备。2. 运输：需方安排车辆；供方负责装车。',
  '六、验收标准：产品完工后由双方验收，验收合格后方可发货。',
  '七、付款期限及结算方式：发票开具后 30 日内付清全款。',
  '八、其他约定事项：1. 延期交货：经沟通可给予 1 周宽限；否则每逾期一周按订单金额 5% 扣款；因质量问题导致客户拒收、退货的损失由供方承担。2. 违约责任：违约方承担相应的法律及经济责任。3. 争议解决：协商不成可申请调解，或向需方所在地人民法院提起诉讼。',
]
