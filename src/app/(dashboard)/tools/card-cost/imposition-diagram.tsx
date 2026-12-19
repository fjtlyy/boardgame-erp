'use client'

import { useState } from 'react'

import type { ImpositionScheme } from '@/lib/card-imposition.types'

type Props = {
  scheme: ImpositionScheme
  cardWidthMm: number
  cardHeightMm: number
  rotate90?: boolean
}

const COLOR_CARD = '#3b82f6'
const COLOR_CARD_ALT = '#2563eb'
const COLOR_BLANK = '#e5e7eb'
const COLOR_BLANK_STROKE = '#9ca3af'

export function ImpositionDiagram({ scheme, cardWidthMm, cardHeightMm, rotate90 }: Props) {
  const [stepIdx, setStepIdx] = useState(0)
  const safeIdx = Math.min(stepIdx, Math.max(0, scheme.steps.length - 1))
  const step = scheme.steps[safeIdx]
  if (!step) return null

  const cols = step.cols
  const rows = step.rows
  const cardsOnPlate = step.cardsOnPlate
  const setsPerImpression = Math.max(1, step.setsPerImpression)
  const usedSlots = Math.min(cols * rows, cardsOnPlate * setsPerImpression)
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

  const paperW = scheme.reelWidthMm ?? scheme.paperWidthMm
  const paperL = scheme.cutLengthMm ?? scheme.paperLengthMm
  const isRotated = rotate90 ?? scheme.rotate90
  const colCardDim = isRotated ? cardWidthMm : cardHeightMm
  const rowCardDim = isRotated ? cardHeightMm : cardWidthMm

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium">拼版示意图</p>
        {scheme.steps.length > 1 && (
          <div className="flex flex-wrap gap-1.5">
            {scheme.steps.map((st, idx) => (
              <button
                key={st.plateIndex}
                type="button"
                onClick={() => setStepIdx(idx)}
                className={`rounded border px-2 py-0.5 text-xs ${
                  safeIdx === idx
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-border bg-background text-muted-foreground hover:text-foreground'
                }`}
              >
                第 {st.plateIndex} 版
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="overflow-x-auto">
        <svg
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          className="rounded border bg-white"
          role="img"
          aria-label="拼版示意图"
        >
          {/* 裁切长 / 走纸向（对应列数 cols）标注 — 顶部 */}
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
            {paperL}mm（裁切长/走纸向）
          </text>

          {/* 门幅向（对应行数 rows）标注 — 左侧 */}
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
            {paperW}mm（门幅向）
          </text>

          {/* 网格 */}
          {Array.from({ length: rows }).map((_, r) =>
            Array.from({ length: cols }).map((_, c) => {
              const idx = r * cols + c
              const isCard = idx < usedSlots
              const setGroup = isCard ? Math.floor(idx / Math.max(1, cardsOnPlate)) % 2 : 0
              const fill = !isCard
                ? COLOR_BLANK
                : setsPerImpression > 1 && setGroup === 1
                  ? COLOR_CARD_ALT
                  : COLOR_CARD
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
                    fill={fill}
                    stroke={isCard ? '#1d4ed8' : COLOR_BLANK_STROKE}
                    strokeWidth={1}
                  />
                  {r === 0 && c === 0 && (
                    <g transform={`translate(${x + 5}, ${y + 5})`}>
                      {isRotated ? (
                        <>
                          <line
                            x1={6}
                            y1={0}
                            x2={6}
                            y2={18}
                            stroke="#f5f3ff"
                            strokeWidth={1.5}
                            markerStart="url(#arrowStart)"
                            markerEnd="url(#arrowEnd)"
                          />
                          <text x={11} y={13} className="fill-violet-100 text-[9px]">
                            丝
                          </text>
                        </>
                      ) : (
                        <>
                          <line
                            x1={0}
                            y1={6}
                            x2={18}
                            y2={6}
                            stroke="#f5f3ff"
                            strokeWidth={1.5}
                            markerStart="url(#arrowStart)"
                            markerEnd="url(#arrowEnd)"
                          />
                          <text x={4} y={17} className="fill-violet-100 text-[9px]">
                            丝
                          </text>
                        </>
                      )}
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
              <path d="M0,2 L4,0 L4,4 z" fill="#f5f3ff" />
            </marker>
            <marker
              id="arrowEnd"
              markerWidth="4"
              markerHeight="4"
              refX="4"
              refY="2"
              orient="auto"
            >
              <path d="M0,0 L4,2 L0,4 z" fill="#f5f3ff" />
            </marker>
          </defs>

          {/* 咬口 — 走纸前缘（左侧） */}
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
            正牌{setsPerImpression > 1 ? `（1出${setsPerImpression}）` : ''}
          </text>
          <rect
            x={padL + 104}
            y={height - 28}
            width={14}
            height={14}
            fill={COLOR_BLANK}
            stroke={COLOR_BLANK_STROKE}
            rx={2}
          />
          <text x={padL + 124} y={height - 16} className="fill-gray-700 text-[10px]">
            白卡补位
          </text>

          <text x={padL + gridW - 4} y={padT + gridH - 4} textAnchor="end" className="fill-gray-100 text-[9px]">
            {colCardDim}×{cols} — {rowCardDim}×{rows}
          </text>
        </svg>
      </div>
      <p className="text-xs text-muted-foreground">
        第 {step.plateIndex} 版（共 {scheme.steps.length} 版）：实卡 {usedSlots} 张
        {setsPerImpression > 1 ? `（${cardsOnPlate}×${setsPerImpression}）` : ''}，白卡 {blankCards} 张
      </p>
    </div>
  )
}
