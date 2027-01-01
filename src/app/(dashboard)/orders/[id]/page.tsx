import { notFound } from 'next/navigation'
import Link from 'next/link'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { AccessorySpecsInline } from '@/components/spec/AccessorySpecsInline'
import {
  ORDER_STATUS_LABELS,
  orderStatusBadgeVariant,
  type OrderStatus,
} from '@/lib/order-status-workflow'
import { cardBackModeSpecText } from '@/lib/card-back-mode'
import { getCurrentUser } from '@/server/auth'
import { getOrder } from '@/server/orders'
import {
  getOrderFileSettings,
  listOrderFiles,
  listPrintExemptions,
  missingComponentLabelsForOrder,
  type OrderFileRow,
} from '@/server/order-files'
import { listSuppliers } from '@/server/suppliers'
import { scopeOptionsFromBom } from '@/lib/order-file-scope'

import { OrderActions, SplitOrderButton, type ComponentRef } from './OrderActions'
import { MergeOrderButton } from './MergeOrderDialog'
import { OrderFilesPanel } from './OrderFilesPanel'
import { OrderStatusPanel } from './OrderStatusPanel'
import { OrderMetroProgress } from './OrderMetroProgress'
import { subcontractStatusLabel } from '@/lib/subcontract-status'
import { deriveOrderMetroStations } from '@/lib/order-metro-progress'
import { ShipmentInvoiceActions } from './ShipmentInvoiceActions'
import { SubContractRowActions } from './SubContractRowActions'
import { SubContractsPackExport } from './SubContractsPackExport'
import { OrderPaperOrdersPanel } from './OrderPaperOrdersPanel'
import { listPaperOrders } from '@/server/paper-orders'
import { resolveComponentKind } from '@/lib/component-kind'
import { formatComponentPieces } from '@/lib/subcontract-allocation'
import { estimateProductGroupWeight, productGroupKeyOf } from '@/lib/unit-weight'
import {
  componentOuterSizeMm,
  estimateUnitVolume,
  volumeSourceLabel,
} from '@/lib/unit-volume'
import {
  listOrderProductInspections,
  listOrderProductVolumeSettings,
  listProductActualUnitWeightInfo,
  listProductSamplePhotos,
} from '@/server/order-product-detail'
import {
  formatDeviationPct,
  productSpecFingerprint,
  weightDeviationPct,
} from '@/lib/product-inspection'
import { InspectionEditor } from './InspectionEditor'
import { VolumeSettingEditor } from './VolumeSettingEditor'

export const dynamic = 'force-dynamic'

export default async function OrderDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const [order, suppliers, user] = await Promise.all([getOrder(id), listSuppliers(), getCurrentUser()])
  if (!order) notFound()

  // 订单文件（0032 未迁移时降级为空列表 + 提示，不拖垮订单页）
  let orderFiles: OrderFileRow[] = []
  let filesMigrated = true
  try {
    orderFiles = await listOrderFiles(id)
  } catch {
    filesMigrated = false
  }
  const fileSettings = await getOrderFileSettings()
  let orderPaperOrders: Awaited<ReturnType<typeof listPaperOrders>> = []
  try {
    // 订单详情保留已取消工单作废留痕（面板已标注），不随列表默认隐藏
    orderPaperOrders = await listPaperOrders({ orderId: id, showAll: true })
  } catch {
    orderPaperOrders = []
  }
  const cardComponentCount = order.components.items.filter(
    (it) => resolveComponentKind({ type: it.type, kindCode: it.kindCode, alias: it.alias, values: it.values }).kindCode === 'card',
  ).length
  const missingFiles = filesMigrated ? await missingComponentLabelsForOrder(id, order.status) : []
  const printExemptions = filesMigrated ? await listPrintExemptions(id) : []

  // 订单行投影：部件 → 商品库 product_id（整商品外发按 ID 认领身份）
  const productIdByComponent = new Map<string, string | null>()
  for (const line of order.productLines) {
    for (const cid of line.componentIds) productIdByComponent.set(cid, line.productId)
  }
  const componentRefs: Record<string, ComponentRef> = {}
  for (const it of order.components.items) {
    const perSetQty =
      typeof it.values?.quantity === 'number'
        ? (it.values.quantity as number)
        : typeof it.quantity === 'number'
          ? it.quantity
          : null
    componentRefs[it.id] = {
      type: it.type,
      kindCode: resolveComponentKind({ type: it.type, kindCode: it.kindCode, alias: it.alias, values: it.values }).kindCode,
      alias: it.alias ?? (typeof it.values?.alias === 'string' ? (it.values.alias as string) : null),
      sku: typeof it.values?.sku === 'string' ? it.values.sku : null,
      productGroup: it.productGroup ?? null,
      productName: it.productName ?? null,
      productId: productIdByComponent.get(it.id) ?? null,
      perSetQty: Number.isFinite(perSetQty) ? perSetQty : null,
      productSets: typeof it.productSets === 'number' ? it.productSets : null,
      cardBackLabel: it.type === 'card' ? cardBackModeSpecText(it.values ?? {}) : null,
    }
  }

  // 商品明细（批1）：原「配件规格明细」+「商品/配件分配明细」合并为一张卡。
  // 按 productGroup 分组（无分组散件自成一组，与订单行投影同一键约定），
  // 分配列取 allocations，规格展开保留 AccessorySpecsInline，组下加
  // 单套预估重量（按组估，同名两组不串重）与单套预估体积（默认只按盒外
  // 尺寸，可指定配件体积相加/手输，指定存订单商品级，迁移 0076）。
  const allocationByComponent = new Map(order.allocations.map((a) => [a.componentId, a]))
  const lineByGroup = new Map(order.productLines.map((l) => [l.productGroup, l]))
  type ProductGroup = {
    key: string
    name: string | null
    isSolo: boolean
    items: typeof order.components.items
  }
  const groupMap = new Map<string, ProductGroup>()
  for (const it of order.components.items) {
    const key = productGroupKeyOf(it)
    let bucket = groupMap.get(key)
    if (!bucket) {
      bucket = { key, name: it.productName ?? null, isSolo: !it.productGroup?.trim(), items: [] }
      groupMap.set(key, bucket)
    }
    if (!bucket.name && it.productName) bucket.name = it.productName
    bucket.items.push(it)
  }
  const productGroups = Array.from(groupMap.values())
  const volumeSettings = await listOrderProductVolumeSettings(id)
  const inspectionData = await listOrderProductInspections(id)
  const productLinesForActual = order.productLines.map((l) => ({
    productGroup: l.productGroup,
    productId: l.productId,
    productName: l.productName,
    specFingerprint: productSpecFingerprint(
      order.components.items.filter((it) => productGroupKeyOf(it) === l.productGroup),
    ),
  }))
  const actualWeightInfo = await listProductActualUnitWeightInfo({
    customerId: order.customerId,
    lines: productLinesForActual,
  })
  const productSamplePhotos = await listProductSamplePhotos({
    customerId: order.customerId,
    lines: productLinesForActual,
  })

  // 顶部地铁流程图：状态机主线 + 子订单/订纸/文稿/发货关联数据推导
  const artworkFiles = orderFiles.filter((f) => f.category === 'artwork')
  const metroStations = deriveOrderMetroStations({
    status: order.status,
    totalAmount: order.totalAmount,
    totalSets: order.totalSets,
    shippedSets: order.shippedSets,
    expectedShipDate: order.expectedShipDate,
    today: new Date().toISOString().slice(0, 10),
    subContracts: order.subContracts.map((sc) => ({ status: sc.status, amount: sc.amount })),
    unallocatedCount: order.allocations.filter((a) => a.unallocatedQuantity > 0).length,
    cardComponentCount,
    paperOrders: orderPaperOrders.map((po) => ({ status: po.status, isStale: po.isStale })),
    artwork: {
      confirmed: artworkFiles.filter((f) => f.versionStatus === 'confirmed').length,
      draftPending: artworkFiles.filter((f) => f.versionStatus === 'draft').length,
      missingLabels: missingFiles,
    },
    shipments: order.shipments.map((sh) => ({ status: sh.status })),
  })

  return (
    <main className="mx-auto w-full min-w-0 max-w-6xl space-y-4 px-3 py-4 sm:space-y-6 sm:px-4 sm:py-6 md:px-8">
      <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between md:gap-4">
        <div className="min-w-0 w-full md:w-auto">
          <p className="mb-1 flex flex-wrap items-center text-xs text-muted-foreground">
            <Link href="/orders" className="hover:text-foreground hover:underline">
              订单
            </Link>
            <span className="mx-1.5 text-border">/</span>
            <span className="font-mono whitespace-nowrap">{order.code}</span>
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="min-w-0 break-words text-xl font-semibold tracking-tight sm:text-2xl">{order.title}</h1>
            <Badge variant={orderStatusBadgeVariant(order.status as OrderStatus)}>
              {ORDER_STATUS_LABELS[order.status as OrderStatus]}
            </Badge>
          </div>
          <p className="mt-1 break-words text-sm text-muted-foreground">
            <span className="font-mono text-xs break-all">{order.customerCode}</span>
            <span className="mx-1">·</span>
            {order.customerName}
            {order.poNumber && (
              <>
                <span className="mx-2">·</span>
                PO: {order.poNumber}
              </>
            )}
            {order.expectedShipDate && (
              <>
                <span className="mx-2">·</span>
                预计出货 {order.expectedShipDate}
              </>
            )}
          </p>
        </div>
        <div className="grid w-full grid-cols-2 gap-2 [&>button]:w-full [&>div]:col-span-2 sm:flex sm:flex-wrap sm:items-center md:w-auto md:shrink-0 sm:[&>button]:w-auto sm:[&>div]:col-span-1">
          {order.status === 'draft' && (
            <Button variant="outline" size="sm" asChild>
              <Link href={`/orders/${order.id}/edit`}>编辑订单</Link>
            </Button>
          )}
          <Button variant="outline" size="sm" asChild>
            <Link href={`/orders/new?copyFrom=${order.id}`}>复制为新订单</Link>
          </Button>
          <Button variant="outline" size="sm" asChild>
            <Link href={`/sample-orders/new?orderId=${order.id}&customerName=${encodeURIComponent(order.customerName)}&gameName=${encodeURIComponent(order.title)}`}>新建打样单</Link>
          </Button>
          {user?.role === 'admin' && order.status !== 'merged' && (
            <MergeOrderButton orderId={order.id} orderCode={order.code} />
          )}
          <OrderActions
            orderId={order.id}
            orderStatus={order.status as OrderStatus}
            allocations={order.allocations}
            componentRefs={componentRefs}
            suppliers={suppliers}
          />
        </div>
      </div>

      <OrderMetroProgress stations={metroStations} />

      <SummaryCards order={order} />

      {order.mergedInto && (
        <div className="border rounded-md p-3 text-sm bg-muted/40">
          本订单已合并到{' '}
          <Link className="font-medium underline" href={`/orders/${order.mergedInto.id}`}>
            {order.mergedInto.code}
          </Link>
          ，游戏、金额与文稿都在保留单里；本单保留作追溯，不再默认显示在订单列表。
        </div>
      )}
      <OrderStatusPanel orderId={order.id} status={order.status as OrderStatus} />

      <Card id="components" className="scroll-mt-20">
        <CardHeader>
          <CardTitle className="text-base">商品明细</CardTitle>
          <CardDescription>
            按商品分组；点配件行「规格」展开业务规格（含扩展属性与图片缩略图）。每商品下为单套预估重量与单套预估体积；验货后点每商品下「验货录入」录实测重量、上传实际照片并指定样品照片（合同优先用指定照）。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {productGroups.length === 0 ? (
            <div className="text-sm text-muted-foreground py-6 text-center border border-dashed rounded">
              暂无配件
            </div>
          ) : (
            productGroups.map((g) => {
              const line = lineByGroup.get(g.key)
              const sets = line?.sets ?? null
              const weight = estimateProductGroupWeight(order.components.items, g.key)
              const inspection = inspectionData.inspections[g.key] ?? null
              const actualInfo = actualWeightInfo[g.key] ?? null
              // 本单验货实测优先，其次商品库实测，预估退为参考
              const actualG = inspection?.actualUnitWeightG ?? actualInfo?.grams ?? null
              const groupComponentIds = new Set(g.items.map((it) => it.id))
              const inspectionPhotos = orderFiles
                .filter(
                  (f) =>
                    f.category === 'sample_photo' &&
                    f.mimeType.startsWith('image/') &&
                    ((f.componentId !== null && groupComponentIds.has(f.componentId)) ||
                      f.productGroup === g.key),
                )
                .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
                .map((f) => ({
                  id: f.id,
                  fileName: f.fileName,
                  version: f.version,
                  isCurrent: f.isCurrent,
                  createdAt: f.createdAt,
                  uploadedByName: f.uploadedByName,
                }))
              const setting = volumeSettings.settings[g.key] ?? null
              const volume = estimateUnitVolume(g.items, setting)
              const productLabel = g.isSolo
                ? (g.items[0]?.alias ?? '散件')
                : (g.name ?? '未命名商品')
              return (
                <div key={g.key} className="border rounded-md p-3">
                  <div className="flex flex-wrap items-center gap-2 mb-2">
                    <Badge variant={g.isSolo ? 'outline' : 'default'} className="font-medium">
                      {g.isSolo ? '散件' : (g.name ?? '未命名商品')}
                    </Badge>
                    <span className="text-xs text-muted-foreground">
                      {g.items.length} 个配件
                      {!g.isSolo && sets !== null && (
                        <>
                          <span className="mx-1">·</span>
                          {sets.toLocaleString()} 套
                        </>
                      )}
                      {line?.setsConflict && (
                        <span className="ml-2 text-amber-600 dark:text-amber-400">
                          组内套数不一致，按最大值显示，请核对
                        </span>
                      )}
                    </span>
                  </div>
                  <p className="mb-1 text-[11px] text-muted-foreground sm:hidden">
                    表格可左右滑动查看全部列 →
                  </p>
                  <Table className="min-w-[640px]">
                    <TableHeader>
                      <TableRow>
                        <TableHead>配件</TableHead>
                        <TableHead>类型</TableHead>
                        <TableHead className="text-right">BOM 数量</TableHead>
                        <TableHead className="text-right">已分配</TableHead>
                        <TableHead className="text-right">未分配</TableHead>
                        <TableHead className="text-right">已发货</TableHead>
                        <TableHead className="text-right">未发货</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {g.items.map((it) => {
                        const a = allocationByComponent.get(it.id)
                        const ref = componentRefs[it.id]
                        const qty = (n: number) =>
                          formatComponentPieces(ref?.kindCode ?? it.type, n, ref?.perSetQty)
                        const alias =
                          it.alias ??
                          (typeof it.values?.alias === 'string'
                            ? (it.values.alias as string)
                            : '（未命名）')
                        return (
                          <TableRow key={it.id} className="align-top">
                            <TableCell className="font-medium">
                              <div>{alias}</div>
                              {ref?.sku && (
                                <div className="text-[11px] font-mono text-muted-foreground mt-0.5">
                                  {ref.sku}
                                </div>
                              )}
                              <details className="mt-1">
                                <summary className="cursor-pointer text-xs font-normal text-primary hover:underline">
                                  规格
                                </summary>
                                <div className="mt-2 w-[min(70vw,420px)] whitespace-normal font-normal">
                                  <div className="text-xs text-muted-foreground mb-2">
                                    <span className="font-mono">{it.type}</span>
                                    {ref?.sku && (
                                      <>
                                        <span className="mx-2">·</span>
                                        SKU <span className="font-mono">{ref.sku}</span>
                                      </>
                                    )}
                                    {typeof it.productSets === 'number' && (
                                      <>
                                        <span className="mx-2">·</span>
                                        套数 <strong>{it.productSets.toLocaleString()}</strong>
                                      </>
                                    )}
                                    {ref?.perSetQty !== null && ref?.perSetQty !== undefined && (
                                      <>
                                        <span className="mx-2">·</span>
                                        单套用量 <strong>{ref.perSetQty.toLocaleString()}</strong>
                                      </>
                                    )}
                                  </div>
                                  <AccessorySpecsInline
                                    accessoryCode={it.type}
                                    values={(it.values ?? {}) as Record<string, unknown>}
                                  />
                                </div>
                              </details>
                            </TableCell>
                            <TableCell>
                              <Badge variant="outline">{it.type}</Badge>
                            </TableCell>
                            <TableCell className="text-right">
                              {a ? qty(a.bomQuantity) : '—'}
                            </TableCell>
                            <TableCell className="text-right">
                              {a ? qty(a.allocatedQuantity) : '—'}
                            </TableCell>
                            <TableCell
                              className={`text-right ${a && a.unallocatedQuantity > 0 ? 'text-amber-600 dark:text-amber-400' : ''}`}
                            >
                              {a ? qty(a.unallocatedQuantity) : '—'}
                            </TableCell>
                            <TableCell className="text-right">
                              {a ? qty(a.shippedQuantity) : '—'}
                            </TableCell>
                            <TableCell
                              className={`text-right ${a && a.unshippedQuantity > 0 ? 'text-amber-600 dark:text-amber-400' : ''}`}
                            >
                              {a ? qty(a.unshippedQuantity) : '—'}
                            </TableCell>
                          </TableRow>
                        )
                      })}
                    </TableBody>
                  </Table>

                  <div className="mt-3 space-y-2 border-t border-dashed pt-3 text-sm">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                      <span className="text-muted-foreground">{actualG !== null ? '单套重量（实测优先）' : '单套预估重量'}</span>
                      <span className="text-right">
                        {actualG !== null && (
                          <span className="block font-semibold">
                            实测 {actualG.toLocaleString()} g/套
                            <span className="block text-xs font-normal text-muted-foreground">
                              {inspection
                                ? `本单验货实测${inspection.deviationPct !== null ? `（${formatDeviationPct(inspection.deviationPct)}）` : ''}，${inspection.inspectedByName ?? '未知'} · ${inspection.inspectedAt.slice(0, 10)} 录入，优先于预估`
                                : actualInfo
                                  ? `商品库实测${actualInfo.sourceOrderCode ? `（来自订单 ${actualInfo.sourceOrderCode}` : '（商品库实称'}${actualInfo.measuredAt ? `，${actualInfo.measuredAt.slice(0, 10)}` : ''}${actualInfo.sourceOrderCode ? '）' : '）'}，优先于预估${weight.totalG !== null && weightDeviationPct(actualG, weight.totalG) !== null ? `（${formatDeviationPct(weightDeviationPct(actualG, weight.totalG))}）` : ''}`
                                  : '商品库实称，优先于估算'}
                            </span>
                            {((actualInfo?.stale && !inspection) ||
                              (inspection &&
                                inspection.specFingerprint !==
                                  productSpecFingerprint(g.items))) && (
                              <span className="block text-xs font-normal text-amber-600 dark:text-amber-400">
                                规格已变，实测可能过期，请重新验货称重核对
                              </span>
                            )}
                          </span>
                        )}
                        {weight.totalG !== null ? (
                          <span
                            className={
                              weight.missing.length > 0
                                ? 'font-semibold text-amber-600 dark:text-amber-400'
                                : actualG !== null
                                  ? 'text-muted-foreground'
                                  : 'font-semibold'
                            }
                          >
                            约 {weight.totalG.toLocaleString()} g/套
                            {weight.missing.length > 0 && '（不完整）'}
                            <span className="block text-xs font-normal text-muted-foreground">
                              估算 ±10%
                              {weight.usedDefault && '，含默认材质/默认单重，请核对'}
                              {weight.missing.length > 0 &&
                                `；未计入：${weight.missing.join('；')}`}
                            </span>
                          </span>
                        ) : (
                          <span className="font-semibold text-amber-600 dark:text-amber-400">
                            未估出
                            <span className="block text-xs font-normal">
                              {weight.missing.join('；') || '缺规格，请补录'}
                            </span>
                          </span>
                        )}
                      </span>
                    </div>
                    {weight.lines.length > 0 && (
                      <details>
                        <summary className="cursor-pointer text-xs text-primary hover:underline">
                          重量分项依据
                        </summary>
                        <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground">
                          {weight.lines.map((l, i) => (
                            <li key={`${l.label}-${i}`}>
                              {l.label}：{l.basis} ≈ {l.grams.toLocaleString()} g
                              {l.usedDefault && '（含默认值）'}
                            </li>
                          ))}
                          {weight.missing.map((m) => (
                            <li key={m} className="text-amber-600 dark:text-amber-400">
                              {m}
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}

                    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                      <span className="text-muted-foreground">单套预估体积</span>
                      <span className="text-right">
                        {volume.volumeCm3 !== null ? (
                          <span className="font-semibold">
                            {volume.volumeCm3.toLocaleString()} cm³（
                            {volume.liters?.toFixed(2)} L）/套
                            <span className="block text-xs font-normal text-muted-foreground">
                              {volume.lines
                                .map(
                                  (l) =>
                                    `${l.label} ${l.sizeText}${l.perSetQty > 1 ? ` × ${l.perSetQty}` : ''}`,
                                )
                                .join('；')}
                              ；{volumeSourceLabel(volume.source)}
                            </span>
                          </span>
                        ) : (
                          <span className="font-semibold text-amber-600 dark:text-amber-400">
                            —
                            <span className="block text-xs font-normal">
                              {volume.missing.join('；') || '未估出，不猜'}
                            </span>
                          </span>
                        )}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <VolumeSettingEditor
                        key={`${g.key}-${JSON.stringify(setting)}`}
                        orderId={order.id}
                        productGroup={g.key}
                        productLabel={productLabel}
                        components={g.items.map((it) => {
                          const size = componentOuterSizeMm(it)
                          return {
                            id: it.id,
                            label:
                              it.alias ??
                              (typeof it.values?.alias === 'string'
                                ? (it.values.alias as string)
                                : '（未命名）'),
                            sizeText: size ? `${size.l}×${size.w}×${size.h}mm` : null,
                          }
                        })}
                        current={setting}
                        migrated={volumeSettings.migrated}
                      />
                      {setting && (
                        <span className="text-xs text-muted-foreground">
                          当前为{setting.mode === 'manual' ? '手输尺寸' : '指定配件'}口径，可改或恢复自动
                        </span>
                      )}
                    </div>
                    <InspectionEditor
                      key={`${g.key}-insp`}
                      orderId={order.id}
                      productGroup={g.key}
                      productLabel={productLabel}
                      estimatedG={weight.totalG}
                      inspection={inspection}
                      history={inspectionData.history[g.key] ?? []}
                      photos={inspectionPhotos}
                      orderDesignation={inspectionData.designations[g.key] ?? null}
                      productDesignation={productSamplePhotos[g.key] ?? null}
                      migrated={inspectionData.migrated}
                      terminalReason={
                        order.status === 'merged'
                          ? `本订单已合并${order.mergedInto ? `到保留单 ${order.mergedInto.code}` : ''}，请到保留单验货录入`
                          : order.status === 'cancelled'
                            ? '本订单已取消，不能验货录入'
                            : null
                      }
                    />
                  </div>
                </div>
              )
            })
          )}
        </CardContent>
      </Card>

      <OrderPaperOrdersPanel orderId={order.id} paperOrders={orderPaperOrders} cardCount={cardComponentCount} />

      <div className="grid min-w-0 gap-4 md:grid-cols-2 md:gap-6">
        <Card id="subcontracts" className="scroll-mt-20">
          <CardHeader>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <CardTitle className="text-base">子合同 ({order.subContracts.length})</CardTitle>
                <CardDescription>按「供应商 × 工艺」拆分</CardDescription>
              </div>
              <SplitOrderButton
                prominent
                orderId={order.id}
                orderStatus={order.status}
                allocations={order.allocations}
                componentRefs={componentRefs}
                suppliers={suppliers}
              />
            </div>
          </CardHeader>
          <CardContent>
            {order.subContracts.length === 0 ? (
              <div className="text-sm text-muted-foreground py-6 text-center border border-dashed rounded">
                暂无拆单
              </div>
            ) : (
              <>
              {user?.role === 'admin' && (
                <SubContractsPackExport
                  orderId={order.id}
                  subs={order.subContracts.map((sc) => ({ id: sc.id, code: sc.code }))}
                />
              )}
              <ul className="space-y-3">
                {order.subContracts.map((sc) => (
                  <li key={sc.id} className="border rounded-md p-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <span className="font-mono text-xs">{sc.code}</span>
                        <Badge variant="secondary">{subcontractStatusLabel(sc.status)}</Badge>
                        <span className="text-sm font-medium truncate">{sc.supplierName}</span>
                      </div>
                      <SubContractRowActions
                        orderId={order.id}
                        sub={sc}
                        allocations={order.allocations}
                        componentRefs={componentRefs}
                        suppliers={suppliers}
                      />
                    </div>
                    <ul className="mt-2 space-y-0.5 text-xs text-muted-foreground">
                      {sc.items.map((it) => {
                        const ref = componentRefs[it.componentId]
                        return (
                          <li key={it.componentId}>
                            ·{' '}
                            {ref?.productName && (
                              <span className="text-foreground">[{ref.productName}] </span>
                            )}
                            {ref?.alias ?? it.componentId.slice(0, 8)}{' '}
                            <span className="text-foreground">{formatComponentPieces(ref?.kindCode ?? ref?.type ?? '', it.allocatedQuantity, ref?.perSetQty)}</span>
                          </li>
                        )
                      })}
                    </ul>
                  </li>
                ))}
              </ul>
              </>
            )}
          </CardContent>
        </Card>

        <Card id="shipments" className="scroll-mt-20">
          <CardHeader>
            <CardTitle className="text-base">发货批次 ({order.shipments.length})</CardTitle>
            <CardDescription>同一订单可对应多个目的地</CardDescription>
          </CardHeader>
          <CardContent>
            {order.shipments.length === 0 ? (
              <div className="text-sm text-muted-foreground py-6 text-center border border-dashed rounded">
                暂无发货批次
              </div>
            ) : (
              <ul className="space-y-3">
                {order.shipments.map((s) => (
                  <li key={s.id} className="border rounded-md p-3">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="outline">批次 {s.batchNo}</Badge>
                        <span className="font-mono text-xs">{s.code}</span>
                        <Badge variant="secondary">{s.status}</Badge>
                      </div>
                      <div className="flex flex-wrap items-center justify-end gap-2">
                        <Button size="sm" variant="secondary" asChild>
                          <Link href={`/shipments/${s.id}/invoice`}>开票（网页）</Link>
                        </Button>
                        <Button size="sm" variant="secondary" asChild>
                          <Link href={`/shipments/${s.id}/customs`}>出口单证（六单证）</Link>
                        </Button>
                        <ShipmentInvoiceActions shipmentId={s.id} />
                        {s.trackingNo && (
                          <span className="text-xs text-muted-foreground">
                            {s.carrier ?? ''} {s.trackingNo}
                          </span>
                        )}
                      </div>
                    </div>
                    <p className="text-xs text-muted-foreground mt-1">
                      {[
                        (s.shipAddress as Record<string, unknown>).recipient,
                        (s.shipAddress as Record<string, unknown>).city,
                        (s.shipAddress as Record<string, unknown>).country,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                    <ul className="mt-2 space-y-0.5 text-xs text-muted-foreground">
                      {(() => {
                        type G = { key: string; name: string; isSolo: boolean; items: typeof s.items }
                        const m = new Map<string, G>()
                        for (const it of s.items) {
                          const ref = componentRefs[it.componentId]
                          const g = (ref?.productGroup ?? '').trim()
                          const isSolo = !g
                          const key = g || `__solo__:${it.componentId}`
                          const name =
                            (ref?.productName ?? '').trim() ||
                            (ref?.alias ?? '').trim() ||
                            it.componentId.slice(0, 8)
                          const cur = m.get(key) ?? { key, name, isSolo, items: [] }
                          cur.items.push(it)
                          m.set(key, cur)
                        }
                        const groups = Array.from(m.values())

                        return groups.flatMap((g) => {
                          if (!g.isSolo && g.items.length >= 2) {
                            // 商品：只显示商品套数（取该组内所有配件可发套数的最小值）
                            const setCounts: number[] = []
                            for (const it of g.items) {
                              const ref = componentRefs[it.componentId]
                              const per =
                                ref?.perSetQty && Number.isFinite(ref.perSetQty) && ref.perSetQty > 0
                                  ? ref.perSetQty
                                  : null
                              if (!per) {
                                setCounts.push(0)
                              } else {
                                setCounts.push(Math.floor(it.quantity / per))
                              }
                            }
                            const sets = Math.min(...setCounts)
                            return [
                              <li key={g.key}>
                                · <span className="text-foreground">[{g.name}]</span>{' '}
                                <span className="text-foreground">×{sets.toLocaleString()} 套</span>
                              </li>,
                            ]
                          }

                          // 散件：显示配件套数（每套张数）/或退化为件数
                          return g.items.map((it) => {
                            const ref = componentRefs[it.componentId]
                            const per =
                              ref?.perSetQty && Number.isFinite(ref.perSetQty) && ref.perSetQty > 0
                                ? ref.perSetQty
                                : null
                            const sets = per ? Math.floor(it.quantity / per) : null
                            return (
                              <li key={it.componentId}>
                                · {ref?.alias ?? it.componentId.slice(0, 8)}{' '}
                                {sets !== null ? (
                                  <span className="text-foreground">
                                    ×{sets.toLocaleString()}套
                                    <span className="text-muted-foreground">（每套{per}张）</span>
                                  </span>
                                ) : (
                                  <span className="text-foreground">×{it.quantity.toLocaleString()}</span>
                                )}
                              </li>
                            )
                          })
                        })
                      })()}
                    </ul>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      <div id="files" className="scroll-mt-20">
      <OrderFilesPanel
        orderId={order.id}
        initialFiles={orderFiles}
        initialExemptions={printExemptions}
        isAdmin={user?.role === 'admin'}
        missing={missingFiles}
        requiredCategories={fileSettings.requiredCategories}
        settingsPersisted={fileSettings.persisted && filesMigrated}
        scopeOptions={scopeOptionsFromBom(order.components.items)}
      />
      </div>
    </main>
  )
}

function SummaryCards({ order }: { order: Awaited<ReturnType<typeof getOrder>> }) {
  if (!order) return null
  return (
    <div className="grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-4">
      <SummaryCard label="配件种类" value={String(order.itemCount)} />
      <SummaryCard label="总套数" value={`${order.totalSets.toLocaleString()} 套`} />
      <SummaryCard
        label="拆单进度"
        value={
          order.subContractCount > 0
            ? `${order.subContractsDelivered} / ${order.subContractCount}`
            : '0 / 0'
        }
      />
      <SummaryCard
        label="发货进度（套）"
        value={`${order.shippedSets.toLocaleString()} / ${order.totalSets.toLocaleString()} 套`}
        sub={
          order.totalSets
            ? `${Math.min(100, Math.floor((order.shippedSets / order.totalSets) * 100))}%`
            : undefined
        }
      />
    </div>
  )
}

function SummaryCard({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <Card>
      <CardContent className="px-4 py-3 sm:px-6 sm:py-4">
        <div className="text-xs text-muted-foreground">{label}</div>
        <div className="mt-1 break-words text-xl font-semibold tracking-tight sm:text-2xl">{value}</div>
        {sub && <div className="text-xs text-muted-foreground mt-1">{sub}</div>}
      </CardContent>
    </Card>
  )
}
