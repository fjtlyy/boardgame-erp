'use client'

import type { ImpositionScheme } from '@/lib/card-imposition.types'

type Props = {
  scheme: ImpositionScheme
  cardWidthMm: number
  cardHeightMm: number
  rotate90?: boolean
}

const COLOR_CARD = '#3b82f6'
const COLOR_BLANK = '#e5e7eb'
const COLOR_BLANK_STROKE = '#9ca3af'

export function ImpositionDiagram({ scheme, cardWidthMm, cardHeightMm, rotate90 }: Props) {
  const step = scheme.steps[0]
  if (!step) return null

  const cols = step.cols
  const rows = step.rows
  const cardsOnPlate = step.cardsOnPlate
  const blankCards = step.blankCards

  const cellW = 32
  const cellH = 40
  const padL = 56
  const padT = 36
  const padR = 24
  const padB = 72
  const gridW = cols * cellW
  const gridH = rows * cellH
  const width = padL + gridW + padR
  const height = padT + gridH + padB

  const paperW = scheme.paperWidthMm
  const paperL = scheme.paperLengthMm

  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">拼版示意图</p>
      <div className="overflow-x-auto">
        <svg
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          className="rounded border bg-white"
          role="img"
          aria-label="拼版示意图"
        >
          {/* 门幅（宽）标注 — 顶部 */}
          <line
            x1={padL}
            y1={14}
            x2={padL + gridW}
            y2={14}
            stroke="#374151"
            strokeWidth={1}
          />
          <line x1={padL} y1={10} x2={padL} y2={18} stroke="#374151" strokeWidth={1} />
          <line
            x1={padL + gridW}
            y1={10}
            x2={padL + gridW}
            y2={18}
            stroke="#374151"
            strokeWidth={1}
          />
          <text
            x={padL + gridW / 2}
            y={12}
            textAnchor="middle"
            className="fill-gray-700 text-[11px] font-medium"
          >
            {paperW}mm
          </text>

          {/* 走纸（长）标注 — 左侧 */}
          <line
            x1={20}
            y1={padT}
            x2={20}
            y2={padT + gridH}
            stroke="#374151"
            strokeWidth={1}
          />
          <line x1={16} y1={padT} x2={24} y2={padT} stroke="#374151" strokeWidth={1} />
          <line
            x1={16}
            y1={padT + gridH}
            x2={24}
            y2={padT + gridH}
            stroke="#374151"
            strokeWidth={1}
          />
          <text
            x={12}
            y={padT + gridH / 2}
            textAnchor="middle"
            transform={`rotate(-90, 12, ${padT + gridH / 2})`}
            className="fill-gray-700 text-[11px] font-medium"
          >
            {paperL}mm
          </text>

          {/* 网格 */}
          {Array.from({ length: rows }).map((_, r) =>
            Array.from({ length: cols }).map((_, c) => {
              const idx = r * cols + c
              const isCard = idx < cardsOnPlate
              const x = padL + c * cellW
              const y = padT + r * cellH
              return (
                <g key={`${r}-${c}`}>
                  <rect
                    x={x + 1}
                    y={y + 1}
                    width={cellW - 2}
                    height={cellH - 2}
                    rx={2}
                    fill={isCard ? COLOR_CARD : COLOR_BLANK}
                    stroke={isCard ? '#2563eb' : COLOR_BLANK_STROKE}
                    strokeWidth={1}
                  />
                  {r === 0 && c === 0 && (
                    <g transform={`translate(${x + 4}, ${y + 6})`}>
                      <line
                        x1={0}
                        y1={6}
                        x2={rotate90 ? 6 : 18}
                        y2={6}
                        stroke="#7c3aed"
                        strokeWidth={1.5}
                        markerStart="url(#arrowStart)"
                        markerEnd="url(#arrowEnd)"
                      />
                      <text x={rotate90 ? 8 : 20} y={10} className="fill-violet-700 text-[9px]">
                        丝
                      </text>
                    </g>
                  )}
                </g>
              )
            }),
          )}

          <defs>
            <marker
              id="arrowStart"
              markerWidth="4"
              markerHeight="4"
              refX="0"
              refY="2"
              orient="auto"
            >
              <path d="M0,2 L4,0 L4,4 z" fill="#7c3aed" />
            </marker>
            <marker
              id="arrowEnd"
              markerWidth="4"
              markerHeight="4"
              refX="4"
              refY="2"
              orient="auto"
            >
              <path d="M0,0 L4,2 L0,4 z" fill="#7c3aed" />
            </marker>
          </defs>

          {/* 咬口 — 走纸长边（左侧） */}
          <line
            x1={padL}
            y1={padT + gridH * 0.35}
            x2={padL}
            y2={padT + gridH * 0.65}
            stroke="#6b7280"
            strokeWidth={2}
          />
          <text
            x={padL - 8}
            y={padT + gridH / 2}
            textAnchor="middle"
            transform={`rotate(-90, ${padL - 8}, ${padT + gridH / 2})`}
            className="fill-gray-600 text-[11px]"
          >
            咬口
          </text>

          {/* 图例 */}
          <rect x={padL} y={height - 28} width={14} height={14} fill={COLOR_CARD} rx={2} />
          <text x={padL + 20} y={height - 16} className="fill-gray-700 text-[10px]">
            正牌
          </text>
          <rect
            x={padL + 72}
            y={height - 28}
            width={14}
            height={14}
            fill={COLOR_BLANK}
            stroke={COLOR_BLANK_STROKE}
            rx={2}
          />
          <text x={padL + 92} y={height - 16} className="fill-gray-700 text-[10px]">
            白卡补位
          </text>

          <text x={padL + gridW - 4} y={padT + gridH - 4} textAnchor="end" className="fill-gray-500 text-[9px]">
            {cardHeightMm}×{cols} — {cardWidthMm}×{rows}
          </text>
        </svg>
      </div>
      {scheme.steps.length > 1 && (
        <p className="text-xs text-muted-foreground">
          示意图为第 1 版（实卡 {cardsOnPlate}，白卡 {blankCards}），共 {scheme.steps.length} 版
        </p>
      )}
    </div>
  )
}
