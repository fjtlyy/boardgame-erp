import { defineAccessory } from '../accessory-types'

export const cardConfig = defineAccessory({
  code: 'card',
  name: '卡牌',
  icon: 'Layers',
  description: '桌游中的纸质卡牌（主牌、角色牌、辅助牌等）',
  supplierCategory: 'printing',
  sections: [
    {
      id: 'basic',
      title: '基础信息',
      fields: [
        { kind: 'text', id: 'alias', label: '配件别名', placeholder: '例：主牌组', required: true, span: 6 },
        { kind: 'number', id: 'quantity', label: '数量', required: true, min: 1, integer: true, unit: '张/套', span: 3 },
        {
          kind: 'select',
          id: 'shape',
          label: '形状',
          required: true,
          span: 3,
          options: [
            { value: 'rect', label: '矩形' },
            { value: 'square', label: '正方形' },
            { value: 'round', label: '圆形' },
            { value: 'custom', label: '异形' },
          ],
        },
        { kind: 'text', id: 'sizeMm', label: '尺寸 (mm)', placeholder: '63 x 88', required: true, span: 6 },
        {
          kind: 'text',
          id: 'customShapeNote',
          label: '异形说明',
          placeholder: '请描述刀模/轮廓要求',
          showIf: { field: 'shape', op: 'eq', value: 'custom' },
          required: true,
          span: 6,
        },
      ],
    },
    {
      id: 'material',
      title: '材质与印刷',
      fields: [
        { kind: 'datalist', id: 'paperType', label: '纸张类型', dictKey: 'card.paperType', placeholder: '300g黑芯纸', required: true, span: 6 },
        { kind: 'number', id: 'paperWeight', label: '克重', step: 1, unit: 'gsm', span: 3 },
        { kind: 'number', id: 'thicknessMm', label: '厚度', step: 0.01, unit: 'mm', span: 3 },
        {
          kind: 'select',
          id: 'colorMode',
          label: '印刷色',
          required: true,
          span: 4,
          options: [
            { value: '4c-1c', label: '4c+1c (单面彩印)' },
            { value: '4c-4c', label: '4c+4c (双面彩印)' },
            { value: '4c-0c', label: '4c+0c (背面空白)' },
            { value: '1c-1c', label: '1c+1c (黑白)' },
          ],
        },
        {
          kind: 'select',
          id: 'cardBackMode',
          label: '卡牌背面',
          required: true,
          span: 4,
          options: [
            { value: 'same', label: '同一背面（通用牌背）' },
            { value: 'different', label: '不同背面' },
          ],
        },
        { kind: 'number', id: 'spotColorCount', label: '专色数（每面）', min: 0, integer: true, span: 4 },
        { kind: 'datalist', id: 'finish', label: '表面工艺', dictKey: 'card.finish', placeholder: '光膜/哑膜/UV/烫金', span: 4 },
      ],
    },
    {
      id: 'process',
      title: '后道工艺',
      fields: [
        { kind: 'boolean', id: 'roundedCorner', label: '圆角', defaultValue: true, span: 4 },
        {
          kind: 'number',
          id: 'cornerRadiusMm',
          label: '圆角半径',
          step: 0.5,
          unit: 'mm',
          defaultValue: 3.5,
          showIf: { field: 'roundedCorner', op: 'eq', value: true },
          required: true,
          span: 4,
        },
      ],
    },
    {
      id: 'pack',
      title: '独立包装',
      fields: [
        { kind: 'boolean', id: 'independentPack', label: '是否独立包装', defaultValue: false, span: 4 },
        {
          kind: 'select',
          id: 'packType',
          label: '包装方式',
          showIf: { field: 'independentPack', op: 'eq', value: true },
          required: true,
          span: 4,
          options: [
            { value: 'shrink', label: '热缩膜' },
            { value: 'opp', label: 'OPP袋' },
            { value: 'tuckBox', label: '插盒' },
            { value: 'tinBox', label: '铁盒' },
          ],
        },
        {
          kind: 'number',
          id: 'cardsPerPack',
          label: '每包数量',
          min: 1,
          integer: true,
          unit: '张',
          showIf: { field: 'independentPack', op: 'eq', value: true },
          required: true,
          span: 4,
        },
      ],
    },
    {
      id: 'remark',
      title: '备注',
      fields: [
        { kind: 'textarea', id: 'remark', label: '工艺/质量备注', rows: 3, maxLength: 500, span: 12 },
      ],
    },
  ],
})

export type CardValues = import('../accessory-types').ValuesOf<typeof cardConfig>
