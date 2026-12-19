import Link from 'next/link'
import { notFound } from 'next/navigation'

import {
  EXPORT_SUPPLY_CONTRACT_BRAND,
  EXPORT_SUPPLY_CONTRACT_CLAUSES,
  EXPORT_SUPPLY_CONTRACT_INTRO,
  EXPORT_SUPPLY_CONTRACT_TITLE,
} from '@/lib/export-supply-contract-boilerplate'
import { formatCardQuantity } from '@/lib/contract-card-quantity'
import { requireAdmin } from '@/server/auth'
import { formatContractMoney, getSubContractPrintModel } from '@/server/subcontract-export'

import { PrintButton } from './PrintButton'

export const dynamic = 'force-dynamic'

export default async function SubContractPrintPage({ params }: { params: Promise<{ id: string }> }) {
  // 子合同打印与导出同级，仅管理员
  await requireAdmin()
  const { id } = await params
  const model = await getSubContractPrintModel(id)
  if (!model) notFound()

  const totalAmount =
    model.amount ??
    (model.lines.some((l) => l.lineTotalIncTax != null)
      ? model.lines.reduce((s, l) => s + (l.lineTotalIncTax ?? 0), 0)
      : null)

  return (
    <main className="contract-print mx-auto max-w-[210mm] px-6 py-8 text-[13px] leading-relaxed text-black print:max-w-none print:p-0 print:text-[12px]">
      <PrintButton />
      <div className="print:hidden mb-4 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
        <Link href={`/orders/${model.orderId}`} className="hover:underline">
          返回订单
        </Link>
        <span>·</span>
        <span>打印时选择「另存为 PDF」即可导出。</span>
        <span>·</span>
        <a href={`/api/sub-contracts/${model.id}/export?format=docx`} className="hover:underline">
          导出 Word
        </a>
        <span>·</span>
        <a href={`/api/sub-contracts/${model.id}/export?format=xlsx`} className="hover:underline">
          导出 Excel
        </a>
      </div>

      <table className="contract-print-sheet w-full border-collapse">
        <thead>
          <tr>
            <td className="p-0 pb-5 align-top">
              <div
                className="flex flex-col gap-3 border-b-2 pb-3 sm:flex-row sm:items-center sm:justify-between"
                style={{ borderColor: EXPORT_SUPPLY_CONTRACT_BRAND.primaryCss }}
              >
                <div className="flex items-center gap-3">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={EXPORT_SUPPLY_CONTRACT_BRAND.logoPublicPath}
                    alt={EXPORT_SUPPLY_CONTRACT_BRAND.nameCn}
                    className="h-11 w-11 shrink-0 object-contain print:h-10 print:w-10"
                  />
                  <div>
                    <div
                      className="text-[16px] font-bold tracking-wide print:text-[14px]"
                      style={{ color: EXPORT_SUPPLY_CONTRACT_BRAND.primaryCss }}
                    >
                      {EXPORT_SUPPLY_CONTRACT_BRAND.nameCn}
                    </div>
                    <div
                      className="text-[10.5px] print:text-[9.5px]"
                      style={{ color: EXPORT_SUPPLY_CONTRACT_BRAND.mutedCss }}
                    >
                      {EXPORT_SUPPLY_CONTRACT_BRAND.nameEn}
                    </div>
                  </div>
                </div>
                <div className="text-left sm:text-right">
                  <div
                    className="text-[10px] font-semibold tracking-[0.14em]"
                    style={{ color: EXPORT_SUPPLY_CONTRACT_BRAND.primaryCss }}
                  >
                    {EXPORT_SUPPLY_CONTRACT_BRAND.docTypeEn}
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] text-neutral-700">
                    合同编号：{model.code}
                  </div>
                  <div className="font-mono text-[10.5px] text-neutral-500">
                    关联订单：{model.orderCode}
                  </div>
                </div>
              </div>
            </td>
          </tr>
        </thead>

        <tbody>
          <tr>
            <td className="p-0 align-top">
              <header className="mb-5">
        <h1 className="text-center text-[22px] font-bold tracking-wide print:text-[20px]">
          {EXPORT_SUPPLY_CONTRACT_TITLE}
        </h1>
        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:justify-between sm:items-start text-[13px]">
          <div className="space-y-1.5">
            <p>
              <span className="font-semibold">需方：</span>
              {model.demandSide.name}
            </p>
            <p>
              <span className="font-semibold">供方：</span>
              {model.supplySide.name}
            </p>
          </div>
          <div className="space-y-1.5 text-left sm:text-right">
            <p>
              <span className="font-semibold">合同编号：</span>
              <span className="font-mono">{model.code}</span>
            </p>
            <p>
              <span className="font-semibold">签订时间：</span>
              {model.signedAt}
            </p>
          </div>
        </div>
      </header>

      <p className="mb-5 text-justify indent-8">{EXPORT_SUPPLY_CONTRACT_INTRO}</p>

      <section className="mb-5">
        <h2 className="mb-2 font-semibold">一、产品明细</h2>
        <div className="overflow-x-auto border border-black print:border-black">
          <table className="w-full border-collapse text-[12px] print:text-[11px]">
            <thead>
              <tr className="border-b border-black bg-neutral-100 print:bg-transparent">
                <th className="border border-black px-1.5 py-1.5 text-left font-semibold align-top w-[20%]">
                  产品名称、规格
                </th>
                <th className="border border-black px-1 py-1.5 text-center font-semibold align-top w-[14%]">
                  图片
                </th>
                <th className="border border-black px-1.5 py-1.5 text-left font-semibold align-top w-[10%]">
                  产品名称
                </th>
                <th className="border border-black px-1 py-1.5 text-right font-semibold align-top w-[7%]">
                  数量
                </th>
                <th className="border border-black px-1 py-1.5 text-center font-semibold align-top w-[5%]">
                  单位
                </th>
                <th className="border border-black px-1 py-1.5 text-right font-semibold align-top w-[9%]">
                  卡牌数量（张/套）
                </th>
                <th className="border border-black px-1 py-1.5 text-right font-semibold align-top w-[10%]">
                  卡牌总数量（张）
                </th>
                <th className="border border-black px-1 py-1.5 text-right font-semibold align-top w-[12%]">
                  单价（含税）
                </th>
                <th className="border border-black px-1 py-1.5 text-right font-semibold align-top w-[13%]">
                  总金额
                </th>
              </tr>
            </thead>
            <tbody>
              {model.lines.map((ln) => (
                <tr key={ln.componentId} className="border-b border-black">
                  <td className="border border-black px-1.5 py-1.5 align-top whitespace-pre-wrap break-words">
                    {ln.specText}
                  </td>
                  <td className="border border-black px-1 py-1 align-middle text-center">
                    {ln.imageUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={ln.imageUrl}
                        alt=""
                        className="mx-auto h-24 w-24 object-contain"
                      />
                    ) : (
                      <span className="text-muted-foreground">{ln.imageNote ?? '无图片'}</span>
                    )}
                  </td>
                  <td className="border border-black px-1.5 py-1.5 align-top">{ln.productLabel}</td>
                  <td className="border border-black px-1 py-1.5 text-right tabular-nums align-top">
                    {ln.allocatedSets}
                  </td>
                  <td className="border border-black px-1 py-1.5 text-center align-top">套</td>
                  <td className="border border-black px-1 py-1.5 text-right tabular-nums align-top">
                    {formatCardQuantity(ln.cardsPerSet)}
                  </td>
                  <td className="border border-black px-1 py-1.5 text-right tabular-nums align-top">
                    {formatCardQuantity(ln.cardTotal)}
                  </td>
                  <td className="border border-black px-1 py-1.5 text-right tabular-nums align-top">
                    {formatContractMoney(model.currency, ln.unitPriceIncTax)}
                  </td>
                  <td className="border border-black px-1 py-1.5 text-right tabular-nums align-top">
                    {formatContractMoney(model.currency, ln.lineTotalIncTax)}
                  </td>
                </tr>
              ))}
              <tr className="font-semibold">
                <td className="border border-black px-1.5 py-1.5" colSpan={8}>
                  合计
                </td>
                <td className="border border-black px-1 py-1.5 text-right tabular-nums">
                  {formatContractMoney(model.currency, totalAmount)}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section className="mb-6 space-y-2 text-justify">
        {EXPORT_SUPPLY_CONTRACT_CLAUSES.map((c, i) => (
          <p key={i}>{c}</p>
        ))}
      </section>

      {model.notes?.trim() && (
        <section className="mb-5">
          <h2 className="mb-1 font-semibold">补充备注</h2>
          <p className="whitespace-pre-wrap border border-dashed border-neutral-400 rounded-md p-3 print:border-black">
            {model.notes}
          </p>
        </section>
      )}

      <section className="mb-8 text-[12px] text-muted-foreground print:text-gray-700 border-t border-neutral-200 pt-3 print:border-black">
        <p>
          <span className="font-medium text-foreground">关联主订单：</span>
          <span className="font-mono">{model.orderCode}</span> {model.orderTitle} · 子合同状态 {model.status}
        </p>
        {model.expectedDelivery && (
          <p className="mt-1">
            <span className="font-medium text-foreground">预计交付：</span>
            {model.expectedDelivery}
          </p>
        )}
      </section>

      <section className="contract-print-avoid-break border-t border-black pt-4 print:pt-3">
        <p className="mb-3 text-center text-[12px] text-muted-foreground print:hidden">签章栏（打印后手写或盖章）</p>
        <div className="grid grid-cols-1 gap-8 sm:grid-cols-2 sm:gap-12">
          <div className="space-y-2 text-[13px]">
            <p className="font-semibold">
              需方：{model.demandSide.name}
              <span className="font-normal text-muted-foreground">（{model.demandSide.code}）</span>
            </p>
            <p>地址：{model.demandSide.address || '________________'}</p>
            <p>联系人：{model.demandSide.contactPerson || '________________'}</p>
            <p>电话：{model.demandSide.phone || '________________'}</p>
            <p>传真：{model.demandSide.fax || '________________'}</p>
            <p className="pt-6">签字盖章：________________</p>
            <p>日期：{model.signedAt}</p>
          </div>
          <div className="space-y-2 text-[13px]">
            <p className="font-semibold">
              供方：{model.supplySide.name}
              <span className="font-normal text-muted-foreground">（{model.supplySide.code}）</span>
            </p>
            <p>地址：{model.supplySide.address || '________________'}</p>
            <p>联系人：{model.supplySide.contactPerson || '________________'}</p>
            <p>电话：{model.supplySide.phone || '________________'}</p>
            <p>传真：{model.supplySide.fax || '________________'}</p>
            <p className="pt-6">签字盖章：________________</p>
            <p>日期：{model.signedAt}</p>
          </div>
        </div>
      </section>
            </td>
          </tr>
        </tbody>

        <tfoot>
          <tr>
            <td className="p-0 pt-6 align-bottom">
              <div className="border-t border-slate-300 pt-2.5">
                <div
                  className="flex flex-col gap-1 text-[10.5px] sm:flex-row sm:items-center sm:justify-between print:text-[9.5px]"
                  style={{ color: EXPORT_SUPPLY_CONTRACT_BRAND.mutedCss }}
                >
                  <div>
                    官网：{EXPORT_SUPPLY_CONTRACT_BRAND.web} &nbsp;|&nbsp; 邮箱：
                    {EXPORT_SUPPLY_CONTRACT_BRAND.email} &nbsp;|&nbsp; 电话：
                    {EXPORT_SUPPLY_CONTRACT_BRAND.phone}
                  </div>
                  <div
                    className="font-medium"
                    style={{ color: EXPORT_SUPPLY_CONTRACT_BRAND.primaryCss }}
                  >
                    {EXPORT_SUPPLY_CONTRACT_BRAND.nameCn}
                  </div>
                </div>
                <div className="mt-1 text-[10px] text-neutral-500 print:text-[9px]">
                  {EXPORT_SUPPLY_CONTRACT_BRAND.footerNotice}
                </div>
              </div>
            </td>
          </tr>
        </tfoot>
      </table>
    </main>
  )
}
