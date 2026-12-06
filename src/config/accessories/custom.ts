import { defineAccessory } from '../accessory-types'

/** 用户手填种类的通用配件；详细规格走 extensions 树 */
export const customConfig = defineAccessory({
  code: 'custom',
  name: '自定义配件',
  icon: 'Boxes',
  description: '下拉中无匹配时手填种类；数量必填，其余用扩展属性描述',
  supplierCategory: 'other',
  sections: [
    {
      id: 'basic',
      title: '基础信息',
      fields: [
        {
          kind: 'datalist',
          id: 'kindLabel',
          label: '配件种类',
          dictKey: 'accessory.kind_label',
          placeholder: '例：基础卡牌（可选历史值或手填）',
          required: true,
          span: 12,
        },
        {
          kind: 'number',
          id: 'quantity',
          label: '数量',
          required: true,
          min: 1,
          integer: true,
          unit: '件',
          span: 12,
        },
      ],
    },
  ],
})

export type CustomValues = import('../accessory-types').ValuesOf<typeof customConfig>
