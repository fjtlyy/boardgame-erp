import type { CustomsHeader, CustomsLine, CustomsTotals } from '@/lib/customs-declaration'
import { formatCardQuantity } from '@/lib/contract-card-quantity'
import { toCnUpperMoney } from '@/lib/money-cn'

/**
 * 六份出口单证打印版式（同一套批次数据）：
 * 报关单（横版）/ INVOICE / CONTRACT / 代理报关委托书 / PACKING LIST / 代理出口委托书。
 * 版式贴近业务样品，但不含任何平台水印、验证码或二维码元素。
 * PDF 由浏览器打印另存，项目无 PDF 生成依赖。
 */

export type DocKind = 'customs' | 'invoice' | 'contract' | 'entrustment' | 'packing' | 'agency'

export const DOC_KINDS: DocKind[] = [
  'customs',
  'invoice',
  'contract',
  'entrustment',
  'packing',
  'agency',
]

type Props = {
  header: CustomsHeader
  lines: CustomsLine[]
  totals: CustomsTotals
}

const dash = (v: string | number | null | undefined) =>
  v === null || v === undefined || v === '' ? '—' : String(v)
const money = (cents: number | null) =>
  cents === null ? '—' : (cents / 100).toFixed(2)
const num = (v: number | null, digits = 2) => (v === null ? '—' : v.toFixed(digits))
const desc = (l: CustomsLine) =>
  [l.brand, l.itemName, l.englishName].filter(Boolean).join(' ')
const descNoBrand = (l: CustomsLine) =>
  [l.itemName, l.englishName].filter(Boolean).join(' ')

const th = 'border border-black px-2 py-1 text-left font-normal bg-neutral-100'
const td = 'border border-black px-2 py-1 align-top'
const tdR = 'border border-black px-2 py-1 align-top text-right'

function SellerAgentBlock({ header, buyerLabel }: Props & { buyerLabel: string }) {
  return (
    <div className="space-y-1 text-sm">
      <p>
        卖方：{dash(header.sellerName)}
        <br />
        {dash(header.sellerAddress)}
      </p>
      <p>
        {buyerLabel}：{dash(header.overseasConsignee)}
        <br />
        {dash(header.consigneeAddress)}
      </p>
      <p>
        出口代理人：{dash(header.agentName)}
        {header.agentNameEn ? <><br />{header.agentNameEn}</> : null}
        <br />
        {dash(header.agentAddress)}
        {header.agentAddressEn ? <><br />{header.agentAddressEn}</> : null}
      </p>
    </div>
  )
}

function FeesLine({ header }: Props) {
  return (
    <p className="text-right text-sm">
      {dash(header.incoterm)} {dash(header.destinationCountry)}
      <br />
      {header.currency}
      <br />
      运费：{money(header.freightCents)}
      <br />
      保费：{money(header.insuranceCents)}
      {header.miscCents ? <><br />杂费：{money(header.miscCents)}</> : null}
    </p>
  )
}

export function CustomsDoc({ header, lines, totals }: Props) {
  const code = (name: string | null, uscc: string | null, customs: string | null) =>
    `${dash(name)}${uscc ? `（${uscc}）` : ''}${customs ? `（${customs}）` : ''}`
  return (
    <section className="doc-landscape space-y-2 text-xs">
      <h1 className="text-center text-lg font-semibold">中华人民共和国出口货物报关单</h1>
      <p className="text-right">订单号：{dash(header.contractNo)}</p>
      <table className="w-full border-collapse">
        <tbody>
          <tr>
            <th className={th}>境内发货人</th>
            <td className={td} colSpan={3}>
              {code(header.agentName ?? header.domesticShipper, header.agentUscc ?? header.domesticShipperCode, header.agentCustomsCode)}
            </td>
            <th className={th}>出境关别</th>
            <td className={td}>{dash(header.exitCustoms)}</td>
            <th className={th}>出口日期</th>
            <td className={td}>{dash(header.documentDate)}</td>
            <th className={th}>申报日期</th>
            <td className={td}>{dash(header.documentDate)}</td>
          </tr>
          <tr>
            <th className={th}>境外收货人</th>
            <td className={td} colSpan={3}>{dash(header.overseasConsignee)}</td>
            <th className={th}>运输方式</th>
            <td className={td}>{dash(header.transportMode)}</td>
            <th className={th}>运输工具名称及航次号</th>
            <td className={td}>{dash(header.transportTool)}</td>
            <th className={th}>提运单号</th>
            <td className={td}>{dash(header.billNo)}</td>
          </tr>
          <tr>
            <th className={th}>生产销售单位</th>
            <td className={td} colSpan={3}>
              {code(header.sellerName, header.sellerUscc, header.sellerCustomsCode)}
            </td>
            <th className={th}>监管方式</th>
            <td className={td}>{dash(header.tradeMode)}</td>
            <th className={th}>征免性质</th>
            <td className={td}>{dash(header.exemptionNature)}</td>
            <th className={th}>许可证号</th>
            <td className={td}>{dash(header.licenseNo)}</td>
          </tr>
          <tr>
            <th className={th}>合同协议号</th>
            <td className={td}>{dash(header.contractNo)}</td>
            <th className={th}>贸易国（地区）</th>
            <td className={td}>{dash(header.tradeCountry)}</td>
            <th className={th}>运抵国（地区）</th>
            <td className={td}>{dash(header.destinationCountry)}</td>
            <th className={th}>指运港</th>
            <td className={td}>{dash(header.destinationPort)}</td>
            <th className={th}>离境口岸</th>
            <td className={td}>{dash(header.departurePort)}</td>
          </tr>
          <tr>
            <th className={th}>随附单证及编号</th>
            <td className={td} colSpan={3}>
              {dash(header.attachedDocuments)}
              {header.invoiceNo ? ` 发票号：${header.invoiceNo}` : ''}
              {header.packingNo ? ` 装箱单号：${header.packingNo}` : ''}
            </td>
            <th className={th}>件数</th>
            <td className={tdR}>{dash(totals.totalCartons)}</td>
            <th className={th}>毛重（千克）</th>
            <td className={tdR}>{num(totals.totalGrossKg)}</td>
            <th className={th}>净重（千克）</th>
            <td className={tdR}>{num(totals.totalNetKg)}</td>
          </tr>
          <tr>
            <th className={th}>成交方式</th>
            <td className={td}>{dash(header.incoterm)}</td>
            <th className={th}>运费</th>
            <td className={tdR}>{header.currency}{money(header.freightCents)}</td>
            <th className={th}>保费</th>
            <td className={tdR}>{header.currency}{money(header.insuranceCents)}</td>
            <th className={th}>杂费</th>
            <td className={tdR}>{header.currency}{money(header.miscCents)}</td>
            <th className={th}>包装种类</th>
            <td className={td}>
              运输包装种类：{dash(header.packagingType)}
              {header.otherPackaging ? `；其他包装种类：${header.otherPackaging}` : ''}
            </td>
          </tr>
          <tr>
            <th className={th}>标记唛码及备注</th>
            <td className={td} colSpan={9}>{dash(header.marks)}</td>
          </tr>
        </tbody>
      </table>

      <table className="w-full border-collapse">
        <thead>
          <tr>
            {['项号', '商品编号', '商品名称、规格型号', '数量及单位', '单价', '总价', '币制', '原产国（地区）', '最终目的国（地区）', '境内货源地/产地', '征免'].map((h) => (
              <th key={h} className={th}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={i}>
              <td className={td}>{i + 1}</td>
              <td className={td}>{dash(l.hsCode)}</td>
              <td className={td}>
                {l.itemName}
                {l.declarationElements ? `|${l.declarationElements}` : l.spec ? `|${l.spec}` : ''}
              </td>
              <td className={td}>
                {l.legalQuantity !== null ? <>{l.legalQuantity}{dash(l.legalUnit)}<br /></> : null}
                {l.totalNetKg !== null ? <>{num(l.totalNetKg)}千克<br /></> : null}
                {l.quantity}{l.unit}
              </td>
              <td className={tdR}>{l.unitPrice === null ? '—' : l.unitPrice}</td>
              <td className={tdR}>{money(l.totalAmountCents)}</td>
              <td className={td}>{header.currency}</td>
              <td className={td}>{dash(l.originCountry)}</td>
              <td className={td}>{dash(l.finalDestination)}</td>
              <td className={td}>{dash(l.domesticSourcePlace)}</td>
              <td className={td}>{dash(l.exemption)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <p>
        特殊关系确认：{header.specialRelationship ? '是' : '否'}　
        价格影响确认：{header.priceImpact ? '是' : '否'}　
        支付特许权使用费确认：{header.royaltyPayment ? '是' : '否'}
      </p>
      <div className="flex justify-between">
        <p>
          报关联系人：{dash(header.customsContactName)}
          {header.customsContactPhone ? `；${header.customsContactPhone}` : ''}
        </p>
        <p>兹申明对以上内容承担如实申报、依法纳税之法律责任</p>
        <p>申报单位（签章）：{dash(header.agentName)}</p>
      </div>
    </section>
  )
}

export function InvoiceDoc(props: Props) {
  const { header, lines, totals } = props
  return (
    <section className="space-y-4">
      <h1 className="text-center text-xl font-semibold">INVOICE</h1>
      <div className="flex justify-between text-sm">
        <span>INVOICE NO: {dash(header.invoiceNo)}</span>
        <span>DATE: {dash(header.documentDate)}</span>
      </div>
      <SellerAgentBlock {...props} buyerLabel="SHIP TO" />
      <FeesLine {...props} />
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr>
            {['ITEM 项号', 'DESCRIPTION 产品及型号', 'QUANTITY 数量', 'UNIT PRICE 单价', 'AMOUNT 总价'].map((h) => (
              <th key={h} className={th}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={i}>
              <td className={td}>{i + 1}</td>
              <td className={td}>{descNoBrand(l)}</td>
              <td className={tdR}>{l.quantity} {l.unit}</td>
              <td className={tdR}>{l.unitPrice === null ? '—' : l.unitPrice}</td>
              <td className={tdR}>{money(l.totalAmountCents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-right font-medium">
        TOTAL AMOUNT: {header.currency} {money(totals.totalAmountCents)}
      </p>
      <p className="pt-10 text-right text-sm">出口代理人：{dash(header.agentName)}</p>
    </section>
  )
}

export function ContractDoc(props: Props) {
  const { header, lines, totals } = props
  const upper =
    totals.totalAmountCents === null ? '—' : toCnUpperMoney(totals.totalAmountCents / 100)
  return (
    <section className="space-y-4 text-sm">
      <h1 className="text-center text-xl font-semibold">CONTRACT</h1>
      <div className="flex justify-between">
        <span>合同编号：{dash(header.contractNo)}</span>
        <span>合同签订时间：{dash(header.contractDate)}</span>
      </div>
      <div className="space-y-1">
        <p>卖方：{dash(header.sellerName)}<br />地址：{dash(header.sellerAddress)}<br />电话：{dash(header.sellerPhone)}</p>
        <p>买方：{dash(header.overseasConsignee)}<br />地址：{dash(header.consigneeAddress)}<br />电话：{dash(header.buyerPhone)}</p>
        <p>
          出口代理人：{dash(header.agentName)}
          {header.agentNameEn ? <><br />{header.agentNameEn}</> : null}
          <br />地址：{dash(header.agentAddress)}
          {header.agentAddressEn ? <><br />{header.agentAddressEn}</> : null}
          <br />电话：{dash(header.agentPhone)}
        </p>
      </div>
      <p>此合同是由买卖双方共同制定的，双方同意该合同规定的条款和条件进行买卖下列商品：</p>
      <FeesLine {...props} />
      <table className="w-full border-collapse">
        <thead>
          <tr>
            {['设备内容及型号', '数量', '卡牌数量（张/套）', '卡牌总数量（张）', '单价', `总价(${header.currency})`].map((h) => (
              <th key={h} className={th}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={i}>
              <td className={td}>{desc(l)}</td>
              <td className={tdR}>{l.quantity}{l.unit}</td>
              <td className={tdR}>{formatCardQuantity(l.cardsPerSet)}</td>
              <td className={tdR}>{formatCardQuantity(l.cardTotal)}</td>
              <td className={tdR}>{l.unitPrice === null ? '—' : l.unitPrice}</td>
              <td className={tdR}>{money(l.totalAmountCents)}</td>
            </tr>
          ))}
          <tr>
            <td className={td} colSpan={5}>合计</td>
            <td className={tdR}>{header.currency}{money(totals.totalAmountCents)}</td>
          </tr>
        </tbody>
      </table>
      <p>
        合同总金额：{dash(header.incoterm)} {dash(header.destinationCountry)} {header.currency} {upper}
      </p>
      <div className="grid grid-cols-2 gap-2">
        <p>1、结汇方式：{dash(header.paymentTerms)}</p>
        <p>2、目的地：{dash(header.destinationCountry)}</p>
        <p>3、运输方法：{dash(header.transportMethod)}</p>
        <p>4、到达日期：{header.arrivalDate ? `不迟于${header.arrivalDate}` : '—'}</p>
      </div>
      <div className="space-y-2">
        <p>5、卖家按照本合同的约定，向买家独立承担产品质量、包装、交货或售后服务等货物贸易所致的法律责任及相关产品违约损失。任何由于货物贸易所致的法律责任及后果，买家只能向卖方追偿。各方确认出口代理人作为外贸综合服务企业，接受买家委托提供外贸综合服务，代理卖家办理相关出口手续，未介入、参与买卖家的贸易、货物运输过程。</p>
        <p>6、协议终止：货物的品质规格以买方国家检疫检验机构检验合格为准，并有权依据检验证书向卖方索赔。</p>
        <p>7、仲裁：因执行本合同所发生的或者与本合同有关的一切争执，由签约双方友好协商解决，如双方经协商后仍不能解决时，将提交深圳仲裁委员会仲裁。</p>
        <p>8、合同生效：本合同用中文写成，各方各执一份，各方签字、盖章之日起生效。若买方在卖方签字之日起计三日内仍不签回给卖方，本合同作废。</p>
      </div>
      <div className="grid grid-cols-3 gap-4 pt-8">
        <p>买 方：（签字及盖章）<br /><br />——————————<br />日期：</p>
        <p>卖 方：（签字及盖章）<br /><br />——————————<br />日期：</p>
        <p>出口代理人：（签字及盖章）<br /><br />——————————<br />日期：</p>
      </div>
    </section>
  )
}

export function EntrustmentDoc({ header, lines }: Props) {
  const check = (label: string) => (
    <span className="mr-3 whitespace-nowrap">□ {label}</span>
  )
  return (
    <section className="space-y-4 text-sm">
      <h1 className="text-center text-xl font-semibold">代理报关委托书</h1>
      <p className="text-center text-neutral-600">（委托报关协议）</p>
      <table className="w-full border-collapse">
        <tbody>
          <tr>
            <th className={th}>委托方</th>
            <td className={td}>{dash(header.sellerName)}</td>
            <th className={th}>统一社会信用代码</th>
            <td className={td}>{dash(header.sellerUscc)}</td>
          </tr>
          <tr>
            <th className={th}>被委托方</th>
            <td className={td}>{dash(header.agentName)}</td>
            <th className={th}>报关企业编码</th>
            <td className={td}>{dash(header.agentCustomsCode)}</td>
          </tr>
          <tr>
            <th className={th}>合同号</th>
            <td className={td}>{dash(header.contractNo)}</td>
            <th className={th}>发票号</th>
            <td className={td}>{dash(header.invoiceNo)}</td>
          </tr>
          <tr>
            <th className={th}>装箱单号</th>
            <td className={td}>{dash(header.packingNo)}</td>
            <th className={th}>提单号</th>
            <td className={td}>{dash(header.billNo)}</td>
          </tr>
          <tr>
            <th className={th}>贸易方式</th>
            <td className={td}>{dash(header.tradeMode)}</td>
            <th className={th}>原产地/货源地</th>
            <td className={td}>{dash(lines[0]?.domesticSourcePlace)}</td>
          </tr>
          <tr>
            <th className={th}>进出口日期</th>
            <td className={td}>{dash(header.documentDate)}</td>
            <th className={th}>其他要求</th>
            <td className={td}>{dash(header.remark)}</td>
          </tr>
        </tbody>
      </table>
      <div>
        <p className="mb-1">委托事项（请勾选）：</p>
        <p className="leading-7">
          {check('代理申报')}
          {check('代理查验')}
          {check('代理缴税')}
          {check('垫缴税款')}
          {check('办理海关证明联')}
          {check('审批手册')}
          {check('核销手册')}
          {check('申办减免税手续')}
          {check('其他')}
        </p>
        <p className="mt-1">详见《委托报关协议》。</p>
      </div>
      <div>
        <p className="mb-1">收到单证情况（请勾选）：</p>
        <p className="leading-7">
          {check('合同')}
          {check('发票')}
          {check('装箱清单')}
          {check('提（运）单')}
          {check('加工贸易手册')}
          {check('许可证件')}
          {check('其他')}
        </p>
      </div>
      <p>
        我单位保证遵守《海关法》和国家有关法规，保证所提供的情况真实、完整、单货相符，
        无侵犯他人知识产权的行为。否则，愿承担相关法律责任。
      </p>
      <p>本委托书有效期自签字之日起至　　　　年　　月　　日止。</p>
      <div className="grid grid-cols-2 gap-4 pt-6">
        <p>委托方（盖章）：<br /><br />　　　　　年　　月　　日</p>
        <p>被委托方（盖章）：<br /><br />　　　　　年　　月　　日</p>
        <p>委托方业务签章：</p>
        <p>
          被委托方业务签章：
          <br />经办报关员签字：{dash(header.customsContactName)}
          <br />联系电话：{dash(header.customsContactPhone)}
        </p>
      </div>
      <p className="text-xs text-neutral-600">
        背面所列通用条款是本协议不可分割的一部分，对本协议的签署构成了对背面通用条款的同意。
        （白联：海关留存、蓝联：被委托方留存、红联：委托方留存）
      </p>
    </section>
  )
}

export function PackingDoc(props: Props) {
  const { header, lines, totals } = props
  return (
    <section className="space-y-4">
      <h1 className="text-center text-xl font-semibold">PACKING LIST</h1>
      <div className="flex justify-between text-sm">
        <span>PACKINGLIST NO: {dash(header.packingNo)}</span>
        <span>DATE: {dash(header.documentDate)}</span>
      </div>
      <SellerAgentBlock {...props} buyerLabel="SHIP TO" />
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr>
            {['ITEM 项号', 'DESCRIPTION 产品及型号', 'QUANTITY 数量', 'PKS 件数', 'NET WEIGHT 净重(KG)', 'GROSS WEIGHT 毛重(KG)'].map((h) => (
              <th key={h} className={th}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={i}>
              <td className={td}>{i + 1}</td>
              <td className={td}>{descNoBrand(l)}</td>
              <td className={tdR}>{l.quantity} {l.unit}</td>
              <td className={tdR}>{dash(l.cartonCount)}</td>
              <td className={tdR}>{num(l.totalNetKg)}KG</td>
              <td className={tdR}>{num(l.totalGrossKg)}KG</td>
            </tr>
          ))}
          <tr>
            <td className={td} colSpan={3}>
              运输包装种类：{dash(header.packagingType)}
              <br />其他包装种类：{dash(header.otherPackaging)}
              <br />目的地：{dash(header.destinationCountry)}
            </td>
            <td className={tdR}>合计：{dash(totals.totalCartons)}</td>
            <td className={tdR}>{num(totals.totalNetKg)}KG</td>
            <td className={tdR}>{num(totals.totalGrossKg)}KG</td>
          </tr>
        </tbody>
      </table>
      <p className="text-right text-sm">体积：{num(totals.totalVolumeCbm, 4)}CBM</p>
      <p className="pt-10 text-right text-sm">出口代理人：{dash(header.agentName)}</p>
    </section>
  )
}

export function AgencyDoc({ header, lines, totals }: Props) {
  return (
    <section className="space-y-4 text-sm">
      <h1 className="text-center text-xl font-semibold">代理出口委托书</h1>
      <div className="space-y-1">
        <p>甲方（委托方）：{dash(header.sellerName)}<br />地址：{dash(header.sellerAddress)}</p>
        <p>乙方（受托方）：{dash(header.agentName)}<br />地址：{dash(header.agentAddress)}</p>
      </div>
      <p>
        经双方友好协商，就甲方直接与海外买家达成货物交易并委托乙方代理出口的有关事项达成如下协议：
      </p>
      <p className="font-medium">第一条 出口商品：</p>
      <p>甲方委托乙方代理出口以下货物：</p>
      <table className="w-full border-collapse">
        <thead>
          <tr>
            {['序号', '品名', '规格&型号', '净重(KG)', '毛重(KG)', '单价', '币种', '件数', '合计'].map((h) => (
              <th key={h} className={th}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={i}>
              <td className={td}>{i + 1}</td>
              <td className={td}>{l.itemName}</td>
              <td className={td}>{dash(l.englishName ?? l.spec)}</td>
              <td className={tdR}>{num(l.totalNetKg)}</td>
              <td className={tdR}>{num(l.totalGrossKg)}</td>
              <td className={tdR}>{l.unitPrice === null ? '—' : l.unitPrice}</td>
              <td className={td}>{header.currency}</td>
              <td className={tdR}>{dash(l.cartonCount)}</td>
              <td className={tdR}>{money(l.totalAmountCents)}</td>
            </tr>
          ))}
          <tr>
            <td className={td} colSpan={3}>总计</td>
            <td className={tdR}>{num(totals.totalNetKg)}</td>
            <td className={tdR}>{num(totals.totalGrossKg)}</td>
            <td className={td} />
            <td className={td}>{header.currency}</td>
            <td className={tdR}>{dash(totals.totalCartons)}</td>
            <td className={tdR}>{money(totals.totalAmountCents)}</td>
          </tr>
        </tbody>
      </table>
      <div className="space-y-2">
        <p className="font-medium">第二条 交货要求：</p>
        <p>1、甲方负责按质按量提供出口商品。</p>
        <p>2、甲方必须在交货前向乙方提供货物的准确信息，以便乙方制作相关出口单证。</p>
        <p className="font-medium">第三条 费用及结算：</p>
        <p>甲方按照甲乙双方协议向乙方支付代理费用。乙方在出口过程中垫付的所有费用（如有）均由甲方承担。</p>
        <p className="font-medium">第四条 双方权利和义务：</p>
        <p>（一）乙方权利和义务：乙方应以“优质服务”为宗旨，认真履行本协议。</p>
        <p>1、乙方需及时向甲方通报出口货物相关情况，及时解决问题。</p>
        <p>2、海外买家无故不履行部分或全部合同，甲方负责向海外买家催促履约或采取其他必要措施，由此产生的一切费用及后果由甲方承担。</p>
        <p>3、为配合做好货物向海关申报的需要，甲方同意乙方可自行开箱查核上述货物的装箱情况。</p>
        <p>（二）甲方的权利和义务：</p>
        <p>1、甲方必须在合同规定的交货期限前备妥乙方代理出口的商品。甲方提供的商品必须符合该产品的品质标准及知识产权等有关法律规定，承担相应的法律责任。如果由于甲方逾期交货或所交货物产品质量问题，或因知识产权纠纷而引起第三方索赔，则由甲方承担全部责任，甲方必须无条件接受索赔结果并支付赔偿金。</p>
        <p>2、甲方在交货的同时必须提供真实、完整、准确的出口货物详细资料，并保证遵守《中华人民共和国海关法》及国家相关进出口贸易的法律法规，甲方需承担由于资料错误或单货不符等货物申报问题而引起的一切后果。</p>
        <p>3、因甲方委托乙方代理出口导致乙方损失的，应由甲方向乙方赔偿一切损失。</p>
        <p className="font-medium">第五条 争议的解决：</p>
        <p>双方在执行本协议过程中如遇争议，应协商解决，如协商无效，凡因本协议引起的或与本协议有关的任何争议，均应提交深圳国际仲裁院仲裁。本协议的签署、履行以及争议解决均适用中华人民共和国的法律。</p>
        <p className="font-medium">第六条 其他事项：</p>
        <p>1、本委托书经双方盖章后，自签署页文末所载日期起生效，一式两份，双方各执一份。</p>
        <p>2、本委托书作为甲方与乙方之间签署的有关外贸代理出口服务的相关协议的重要组成部分，未尽事宜依双方之间签署的相关协议约定为准。</p>
      </div>
      <div className="grid grid-cols-2 gap-4 pt-8">
        <p>甲方：（盖章）</p>
        <p>乙方：（盖章）<br /><br />{dash(header.documentDate)}</p>
      </div>
    </section>
  )
}

export function DocumentByKind({ kind, ...props }: Props & { kind: DocKind }) {
  switch (kind) {
    case 'customs':
      return <CustomsDoc {...props} />
    case 'invoice':
      return <InvoiceDoc {...props} />
    case 'contract':
      return <ContractDoc {...props} />
    case 'entrustment':
      return <EntrustmentDoc {...props} />
    case 'packing':
      return <PackingDoc {...props} />
    case 'agency':
      return <AgencyDoc {...props} />
  }
}
