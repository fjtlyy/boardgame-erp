/**
 * 配件配置 - 类型系统
 *
 * 设计目标：
 *   1) 单一事实源：每个配件的字段、校验、级联规则都在配置里声明。
 *   2) 强类型推导：通过 defineAccessory 工厂 + 字面量类型，可推导出该配件 values 的精确 TS 类型。
 *   3) 序列化友好：showIf 优先用声明式对象，函数形式仅作为兜底。
 *   4) JSONB 友好：所有 values 必须可 JSON 序列化（无 Date / Map / Symbol）。
 */

// ─── 条件（级联显隐）───────────────────────────────────────────────────────────
export type ConditionPrimitive = string | number | boolean | null

export type DeclarativeCondition =
  | { field: string; op: 'eq' | 'neq'; value: ConditionPrimitive }
  | { field: string; op: 'in' | 'nin'; value: ReadonlyArray<ConditionPrimitive> }
  | { field: string; op: 'truthy' | 'falsy' }
  | { field: string; op: 'gt' | 'gte' | 'lt' | 'lte'; value: number }
  | { all: ReadonlyArray<DeclarativeCondition> }
  | { any: ReadonlyArray<DeclarativeCondition> }
  | { not: DeclarativeCondition }

export type FunctionCondition = (values: Record<string, unknown>) => boolean

export type Condition = DeclarativeCondition | FunctionCondition

// ─── 字段定义 ─────────────────────────────────────────────────────────────────
type BaseField<TValue> = {
  /** 字段在 values 对象里的 key */
  id: string
  /** UI 显示名 */
  label: string
  /** 字段说明 */
  description?: string
  /** 占位符 */
  placeholder?: string
  /** 是否必填（在显示时生效；隐藏时永远不必填）*/
  required?: boolean
  /** 显隐条件（满足时显示；不写默认始终显示） */
  showIf?: Condition
  /** 默认值 */
  defaultValue?: TValue
  /** 占位宽度（在 12 列网格中的占比，默认 12 = 整行）*/
  span?: 3 | 4 | 6 | 8 | 12
}

export type TextField = BaseField<string> & {
  kind: 'text'
  minLength?: number
  maxLength?: number
  /** 序列化的正则（字符串）；构建 schema 时会 new RegExp */
  pattern?: string
  patternMessage?: string
}

export type TextareaField = BaseField<string> & {
  kind: 'textarea'
  rows?: number
  maxLength?: number
}

export type NumberField = BaseField<number> & {
  kind: 'number'
  min?: number
  max?: number
  step?: number
  /** 显示在输入框尾部的单位文字（仅 UI 用，不入 values） */
  unit?: string
  /** 是否允许整数以外（默认允许小数）*/
  integer?: boolean
}

export type SelectOption<V extends string = string> = {
  value: V
  label: string
  description?: string
}

export type SelectField<V extends string = string> = BaseField<V> & {
  kind: 'select'
  options: ReadonlyArray<SelectOption<V>>
  /** 是否多选（多选时 value 是 V[]） */
  multiple?: boolean
}

export type DatalistField = BaseField<string> & {
  kind: 'datalist'
  /** 字典 key，对应 dictionary 表中的 group 字段；新值会自动写入 */
  dictKey: string
  /** 是否允许自由输入；默认 true（自学习场景）*/
  allowFreeInput?: boolean
  maxLength?: number
}

export type BooleanField = BaseField<boolean> & {
  kind: 'boolean'
}

export type Field =
  | TextField
  | TextareaField
  | NumberField
  | SelectField<string>
  | DatalistField
  | BooleanField

// ─── 分组 ─────────────────────────────────────────────────────────────────────
export type Section = {
  id: string
  title: string
  description?: string
  showIf?: Condition
  fields: ReadonlyArray<Field>
}

// ─── 配件定义 ─────────────────────────────────────────────────────────────────
export type AccessoryDef = {
  /** 唯一 code（小写英文，对应 components.items[].type）*/
  code: string
  /** 显示名（中文）*/
  name: string
  /** lucide-react 图标名（可选）*/
  icon?: string
  description?: string
  /** 默认参与拆单的供应商类目（用于推荐分配）*/
  supplierCategory?: 'printing' | 'plastic' | 'wood' | 'metal' | 'paper' | 'other'
  sections: ReadonlyArray<Section>
}

/**
 * 工厂函数：保留字面量类型，供后续 ValuesOf<T> 推导精确 values 类型。
 */
export function defineAccessory<const T extends AccessoryDef>(def: T): T {
  return def
}

// ─── 类型推导：从 AccessoryDef 推出 values 类型 ──────────────────────────────
type FieldValueOf<F> = F extends { kind: 'text' | 'textarea' | 'datalist' }
  ? string
  : F extends { kind: 'number' }
    ? number
    : F extends { kind: 'boolean' }
      ? boolean
      : F extends { kind: 'select'; options: ReadonlyArray<{ value: infer V }>; multiple: true }
        ? V[]
        : F extends { kind: 'select'; options: ReadonlyArray<{ value: infer V }> }
          ? V
          : never

type FieldsIn<S> = S extends { fields: ReadonlyArray<infer F> } ? F : never
type SectionsIn<A> = A extends { sections: ReadonlyArray<infer S> } ? S : never
type AllFields<A> = FieldsIn<SectionsIn<A>>

/** 一个配件实例的 values 类型；所有字段标记为可选（运行时 schema 处理必填）*/
export type ValuesOf<A extends AccessoryDef> = {
  [F in AllFields<A> as F extends { id: infer I extends string } ? I : never]?: FieldValueOf<F>
}

// ─── BOM 结构（存入 orders.components JSONB）──────────────────────────────────
export type ComponentItem<C extends string = string> = {
  /** 客户端生成的 stable uuid（用于关联 sub_contract_items）*/
  id: string
  /** 引用 AccessoryDef.code */
  type: C
  /** 受控部件种类码（kind_code，见 lib/component-kind）；旧数据可空，读取时按 kindLabel 映射 */
  kindCode?: string
  /** 显示用的别名（一个订单里可能多张卡牌：主牌 / 角色牌）*/
  alias?: string
  /** 经 Zod 校验的字段值 */
  values: Record<string, unknown>
  /** 默认建议的数量（也存在 values 里，但顶层冗余便于报表）*/
  quantity?: number
  /** 计划分配的供应商 id（拆单前可空）*/
  supplierId?: string | null
  /** 商品 group id：同一商品下多个配件共享；散件可不填或自成一组 */
  productGroup?: string
  /** 商品名（同一 group 内应一致；用于模板自学习与 UI 分组展示）*/
  productName?: string | null
  /** 商品套数（quantity=单套用量；总量=quantity*productSets）*/
  productSets?: number
}

export type ComponentsBom = {
  items: ComponentItem[]
}
