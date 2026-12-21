/** 版本批注纯逻辑：手动框选与自动差异合并同一清单，标注来源。 */
export type AnnotationRect = { x: number; y: number; w: number; h: number }
export type AnnotationSource = 'manual' | 'ai'
export type FileAnnotation = {
  id: string; orderFileId: string; version: number; page: number
  rect: AnnotationRect | null; source: AnnotationSource; diffKind: string | null
  body: string; status: 'open' | 'resolved'; archivedAt: string | null
  createdByName: string | null; createdAt: string; resolvedAt: string | null
}
export type DiffChecklistItem = {
  key: string; source: AnnotationSource; label: string; detail: string
  page: number; rect: AnnotationRect | null; status: 'open' | 'resolved' | 'info'
  annotationId?: string; version?: number; archived?: boolean
}
const clamp01 = (n: number) => Math.min(1, Math.max(0, n))
export function normalizeRect(r: Partial<AnnotationRect> | null | undefined): AnnotationRect | null {
  if (!r || ![r.x, r.y, r.w, r.h].every((v) => typeof v === 'number' && Number.isFinite(v))) return null
  const x = clamp01(r.x!), y = clamp01(r.y!)
  const w = Math.min(clamp01(Math.abs(r.w!)), 1 - x), h = Math.min(clamp01(Math.abs(r.h!)), 1 - y)
  if (w < 0.002 || h < 0.002) return null
  return { x, y, w, h }
}
export function validateAnnotationInput(input: { page?: unknown; rect?: unknown; body?: unknown }) {
  const body = typeof input.body === 'string' ? input.body.trim().slice(0, 2000) : ''
  if (!body) return { ok: false as const, error: '请填写批注说明（哪里修改了）' }
  const page = Number(input.page ?? 1)
  if (!Number.isInteger(page) || page < 1 || page > 9999) return { ok: false as const, error: '页码不合法' }
  const rect = normalizeRect(input.rect as Partial<AnnotationRect>)
  if (!rect) return { ok: false as const, error: '请先在稿件上框选或点选修改位置' }
  return { ok: true as const, value: { page, rect, body } }
}
/** 自动差异（来源 AI/程序）+ 手动批注（含上一版未解决，下一版对照）合并清单 */
export function mergeDiffChecklist(
  diff: Array<{ kind: string; label: string; detail: string; page?: number; rect?: AnnotationRect | null }> | null,
  annotations: FileAnnotation[],
  currentVersion: number,
): DiffChecklistItem[] {
  const auto: DiffChecklistItem[] = (diff ?? []).map((d, i) => ({
    key: `ai-${i}`, source: 'ai', label: d.label, detail: d.detail,
    page: d.page ?? 1, rect: d.rect ?? null, status: 'info',
  }))
  const manual: DiffChecklistItem[] = annotations.map((a) => ({
    key: `manual-${a.id}`, source: a.source,
    label: a.version === currentVersion ? `手动批注 v${a.version}` : `上一版手动批注 v${a.version}（对照是否已解决）`,
    detail: a.body, page: a.page, rect: a.rect, status: a.status,
    annotationId: a.id, version: a.version, archived: Boolean(a.archivedAt),
  }))
  // 未解决手动批注优先，其次自动差异，已解决/留档靠后
  const rank = (i: DiffChecklistItem) => i.source === 'manual' && i.status === 'open' ? 0 : i.source === 'ai' ? 1 : 2
  return [...manual, ...auto].sort((a, b) => rank(a) - rank(b))
}
export const SOURCE_LABELS: Record<AnnotationSource, string> = { manual: '手动', ai: 'AI识别' }
