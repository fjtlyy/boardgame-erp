import { buildDielineDocument } from './build-document'
import type { DielineCalibrationProfile } from './calibration'
import { dielineDocToPdf } from './pdf-v2'
import type { DielineProject } from './projects'
import { createStoredZip, sheetToDxf, sheetToSvg } from './svg-dxf'
import {
  DEFAULT_LAYER_OPTIONS,
  DIELINE_CATALOG,
  type DielineLayerOptions,
} from './types'

export type DielineProjectExportFile = {
  componentId: string
  path: string
  fileName: string
  content: string | Uint8Array
}

export type DielineProjectExportResult = {
  blob: Blob
  fileName: string
  componentCount: number
  fileCount: number
  manifest: DielineProjectExportManifest
  componentFiles: DielineProjectExportFile[]
}

export type DielineProjectExportManifest = {
  schemaVersion: 1
  exportedAt: string
  project: {
    id: string
    name: string
    notes: string
    order?: DielineProject['order']
  }
  calibration?: DielineCalibrationProfile
  components: Array<{
    index: number
    id: string
    name: string
    gameName: string
    templateId: string
    templateNameZh: string
    templateNameEn: string
    materialId?: string
    materialName?: string
    quantity: number
    notes: string
    params: Record<string, number | string | boolean>
    document: {
      titleZh: string
      titleEn: string
      finishedSizeLabel: string
      flatSizeLabel: string
      netAreaM2: number
      sheetCount: number
      sheets: Array<{
        partCode: string
        partName: string
        widthMm: number
        heightMm: number
      }>
      warnings: string[]
      meta: Array<{ label: string; value: string }>
    }
    files: string[]
  }>
}

function safeSegment(value: string, fallback: string): string {
  const cleaned = value
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '')
  return (cleaned || fallback).slice(0, 80)
}

function componentFolder(
  index: number,
  gameName: string,
  componentName: string,
  templateId: string,
): string {
  const prefix = String(index + 1).padStart(2, '0')
  const parts = [gameName, componentName, templateId]
    .map((part) => safeSegment(part, ''))
    .filter(Boolean)
  return `${prefix}-${parts.join('-')}`
}

export async function exportDielineProjectPack(
  project: DielineProject,
  options: {
    layers?: DielineLayerOptions
    materialNames?: Record<string, string>
    exportedAt?: string
    calibrationProfile?: DielineCalibrationProfile
  } = {},
): Promise<DielineProjectExportResult> {
  if (project.components.length === 0) {
    throw new Error('项目还没有部件，请先加入至少一个部件')
  }

  const layers = options.layers ?? DEFAULT_LAYER_OPTIONS
  const exportedAt = options.exportedAt ?? new Date().toISOString()
  const files: Array<{ name: string; content: string | Uint8Array }> = []
  const componentExportFiles: DielineProjectExportFile[] = []
  const manifestComponents: DielineProjectExportManifest['components'] = []
  const errors: string[] = []

  for (const [index, component] of project.components.entries()) {
    try {
      const doc = buildDielineDocument(component.templateId, component.params)
      const catalog = DIELINE_CATALOG.find((item) => item.id === component.templateId)
      const folder = componentFolder(
        index,
        component.gameName,
        component.name,
        component.templateId,
      )
      const componentFiles: string[] = []

      const addFile = (name: string, content: string | Uint8Array) => {
        const path = `${folder}/${name}`
        files.push({ name: path, content })
        componentFiles.push(path)
        componentExportFiles.push({
          componentId: component.id,
          path,
          fileName: name.split('/').pop() ?? name,
          content,
        })
      }

      const annotatedPdf = dielineDocToPdf(doc, { mode: 'annotated', layers })
      const productionPdf = dielineDocToPdf(doc, { mode: 'production', layers })
      addFile(
        `${doc.fileBase}-annotated.pdf`,
        new Uint8Array(await annotatedPdf.arrayBuffer()),
      )
      addFile(
        `${doc.fileBase}-production.pdf`,
        new Uint8Array(await productionPdf.arrayBuffer()),
      )

      doc.sheets.forEach((sheet, sheetIndex) => {
        const sheetPrefix = `${doc.fileBase}-${String(sheetIndex + 1).padStart(2, '0')}-${sheet.partCode.toLowerCase()}`
        addFile(`svg/${sheetPrefix}.svg`, sheetToSvg(doc, sheetIndex, layers))
        addFile(`dxf/${sheetPrefix}.dxf`, sheetToDxf(doc, sheetIndex, layers))
      })

      const materialName = component.materialId
        ? options.materialNames?.[component.materialId]
        : undefined
      const componentManifest = {
        index: index + 1,
        id: component.id,
        name: component.name,
        gameName: component.gameName,
        templateId: component.templateId,
        templateNameZh: catalog?.nameZh ?? doc.titleZh,
        templateNameEn: catalog?.nameEn ?? doc.titleEn,
        materialId: component.materialId,
        materialName,
        quantity: component.quantity,
        notes: component.notes,
        params: component.params,
        document: {
          titleZh: doc.titleZh,
          titleEn: doc.titleEn,
          finishedSizeLabel: doc.finishedSizeLabel,
          flatSizeLabel: doc.flatSizeLabel,
          netAreaM2: doc.netAreaM2,
          sheetCount: doc.sheets.length,
          sheets: doc.sheets.map((sheet) => ({
            partCode: sheet.partCode,
            partName: sheet.partName,
            widthMm: sheet.widthMm,
            heightMm: sheet.heightMm,
          })),
          warnings: doc.warnings,
          meta: doc.meta,
        },
        files: componentFiles,
      }
      addFile('component.json', JSON.stringify(componentManifest, null, 2))
      manifestComponents.push(componentManifest)
    } catch (error) {
      errors.push(
        `${index + 1}. ${component.name}（${component.templateId}）：${
          error instanceof Error ? error.message : '生成失败'
        }`,
      )
    }
  }

  if (errors.length > 0) {
    throw new Error(`整项目导出已取消，以下部件生成失败：\n${errors.join('\n')}`)
  }

  const manifest: DielineProjectExportManifest = {
    schemaVersion: 1,
    exportedAt,
    project: {
      id: project.id,
      name: project.name,
      notes: project.notes,
      order: project.order,
    },
    calibration: options.calibrationProfile,
    components: manifestComponents,
  }

  const readme = [
    'HaoChi Die-Line Studio - Whole Project Export Pack',
    '',
    `Project: ${project.name}`,
    project.notes ? `Project notes: ${project.notes}` : '',
    project.order
      ? `Linked order: ${project.order.code} / ${project.order.customerName} / ${project.order.title}`
      : '',
    `Exported at: ${exportedAt}`,
    `Components: ${manifestComponents.length}`,
    options.calibrationProfile
      ? `Calibration: ${options.calibrationProfile.name} (${options.calibrationProfile.status})${options.calibrationProfile.factoryName ? ` - ${options.calibrationProfile.factoryName}` : ''}`
      : 'Calibration: not recorded',
    '',
    'Contents',
    '- 00-project-manifest.json: complete project/component manifest',
    '- Each numbered folder is one game component. Components are never pooled.',
    '- *-annotated.pdf: annotated 1:1 PDF for checking',
    '- *-production.pdf: production 1:1 PDF with spot-color layers',
    '- svg/: one SVG per physical sheet/part',
    '- dxf/: one DXF per physical sheet/part',
    '- component.json: template, parameters, material, quantity, notes and sheet summary',
    '',
    'Components',
    ...manifestComponents.map(
      (component) =>
        `${component.index}. ${component.gameName ? `${component.gameName} / ` : ''}${component.name} - ${component.templateNameZh} (${component.templateId}) - qty ${component.quantity}${component.materialName ? ` - ${component.materialName}` : ''}`,
    ),
    '',
    'Important',
    '- Print PDFs at 100% / Actual Size and verify the 100 mm calibration ruler.',
    '- Parameters marked for factory/print-shop confirmation in component notes must be confirmed before production.',
    '- This pack is generated from saved parameters; it is not a factory approval record.',
    '',
  ]
    .filter((line, index, lines) => line || lines[index - 1])
    .join('\n')

  const allFiles = [
    { name: '00-README.txt', content: readme },
    {
      name: '00-project-manifest.json',
      content: JSON.stringify(manifest, null, 2),
    },
    {
      name: '00-project.json',
      content: JSON.stringify(project, null, 2),
    },
    ...files,
  ]

  return {
    blob: createStoredZip(allFiles, { preservePaths: true }),
    fileName: `${safeSegment(project.name, 'haochi-dieline-project')}-dieline-pack.zip`,
    componentCount: manifestComponents.length,
    fileCount: allFiles.length,
    manifest,
    componentFiles: componentExportFiles,
  }
}
