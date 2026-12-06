import { defineAccessory } from '../accessory-types'

export const boxConfig = defineAccessory({
  code: 'box',
  name: '盒子',
  icon: 'Package',
  description: '彩盒、天地盖、抽屉盒、铁盒等成品包装盒',
  supplierCategory: 'printing',
  sections: [
    {
      id: 'basic',
      title: '基础信息',
      fields: [
        { kind: 'text', id: 'alias', label: '配件别名', placeholder: '例：外彩盒', required: true, span: 6 },
        { kind: 'number', id: 'quantity', label: '数量', required: true, min: 1, integer: true, unit: '个', span: 3 },
        {
          kind: 'datalist',
          id: 'boxType',
          label: '盒型',
          dictKey: 'box.boxType',
          placeholder: '插盒 tuck / 天地盖 tray-lid / 抽屉 drawer / 磁吸 magnetic / 木盒 wood / 铁盒 tin … 或手填',
          span: 3,
        },
        { kind: 'text', id: 'outerSizeMm', label: '外尺寸 (L×W×H mm)', placeholder: '300x300x80', required: true, span: 6 },
        { kind: 'text', id: 'innerSizeMm', label: '内尺寸 (L×W×H mm)', placeholder: '298x298x78', span: 6 },
      ],
    },
    {
      id: 'material',
      title: '材质',
      showIf: {
        all: [
          { field: 'boxType', op: 'truthy' },
          { not: { field: 'boxType', op: 'eq', value: 'tin' } },
        ],
      },
      fields: [
        { kind: 'datalist', id: 'outerPaper', label: '外纸', dictKey: 'box.outerPaper', placeholder: '157g铜版纸', required: true, span: 6 },
        { kind: 'datalist', id: 'innerCardboard', label: '芯纸/灰板', dictKey: 'box.innerCardboard', placeholder: '1200g灰板', required: true, span: 6 },
        { kind: 'datalist', id: 'finish', label: '表面工艺', dictKey: 'box.finish', placeholder: '哑膜+局部UV', span: 12 },
      ],
    },
    {
      id: 'tin',
      title: '铁盒规格',
      showIf: { field: 'boxType', op: 'eq', value: 'tin' },
      fields: [
        { kind: 'number', id: 'tinThicknessMm', label: '铁皮厚度', step: 0.01, unit: 'mm', required: true, span: 4 },
        {
          kind: 'select',
          id: 'tinPrintMethod',
          label: '印刷方式',
          required: true,
          span: 4,
          options: [
            { value: 'lithograph', label: '铁皮预印' },
            { value: 'sticker', label: '不干胶贴标' },
          ],
        },
        { kind: 'boolean', id: 'tinEmbossed', label: '是否压凹凸', span: 4 },
      ],
    },
    {
      id: 'insert',
      title: '内衬/分隔',
      fields: [
        { kind: 'boolean', id: 'hasInsert', label: '是否含内衬', defaultValue: false, span: 4 },
        {
          kind: 'select',
          id: 'insertType',
          label: '内衬类型',
          showIf: { field: 'hasInsert', op: 'eq', value: true },
          required: true,
          span: 4,
          options: [
            { value: 'paper', label: '纸卡分隔' },
            { value: 'eva', label: 'EVA' },
            { value: 'pvc', label: '吸塑 (PVC)' },
            { value: 'pet', label: '吸塑 (PET)' },
            { value: 'foam', label: '海绵' },
            { value: 'wood', label: '木质分隔' },
          ],
        },
        {
          kind: 'textarea',
          id: 'insertNote',
          label: '内衬槽位说明',
          rows: 2,
          maxLength: 500,
          showIf: { field: 'hasInsert', op: 'eq', value: true },
          span: 12,
        },
      ],
    },
    {
      id: 'remark',
      title: '备注',
      fields: [{ kind: 'textarea', id: 'remark', label: '备注', rows: 3, maxLength: 500, span: 12 }],
    },
  ],
})

export type BoxValues = import('../accessory-types').ValuesOf<typeof boxConfig>
