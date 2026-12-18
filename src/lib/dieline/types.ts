import type { DielineTemplate } from '@/lib/box-dieline'

/**
 * HaoChi Die-Line Studio V2 统一结构与几何类型。
 *
 * 所有长度单位均为 mm，PDF 导出时严格按 pt = mm * 72 / 25.4 换算；
 * 2D SVG、1:1 矢量 PDF 与 Three.js 3D 预览共用同一份 DielineDocument。
 */

export type DielineCategory =
  | 'cards'
  | 'packaging'
  | 'boardgame'
  | 'publishing'
  | 'commercial'

export const DIELINE_CATEGORIES: Array<{ id: DielineCategory; label: string }> = [
  { id: 'packaging', label: '纸盒与包装' },
  { id: 'cards', label: '卡牌与纸卡' },
  { id: 'boardgame', label: '桌游配件' },
  { id: 'publishing', label: '书刊与折页' },
  { id: 'commercial', label: '商业印刷品' },
]

export type V2TemplateId =
  | DielineTemplate
  | 'drawer'
  | 'book_box'
  | 'fefco_0201'
  | 'board'
  | 'punchboard'
  | 'card_divider'
  | 'leaflet'
  | 'belly_band'
  | 'hang_tag'
  | 'auto_bottom'
  | 'telescopic'
  | 'fefco_0427'
  | 'gable'
  | 'sleeve'
  | 'tray_sleeve'
  | 'hex_box'
  | 'octagon_box'
  | 'tube_box'
  | 'triangle_box'
  | 'player_board'
  | 'standee'
  | 'standee_base'
  | 'game_tiles'
  | 'token_sheet'
  | 'paper_insert'
  | 'game_map'
  | 'score_pad'
  | 'perfect_bound'
  | 'hardcover_case'
  | 'dust_jacket'
  | 'spiral_book'
  | 'accordion_manual'
  | 'single_sheet_manual'
  | 'booklet_cover'
  | 'label'
  | 'sticker_sheet'
  | 'envelope'
  | 'business_card'
  | 'flyer'
  | 'postcard'
  | 'wrapping_paper'

export type CatalogItem = {
  id: V2TemplateId
  category: DielineCategory
  nameZh: string
  nameEn: string
  summary: string
  defaultSize: string
  multiPart: boolean
  has3d: boolean
  isLegacy: boolean
  factoryNote: string
}

export const DIELINE_CATALOG: CatalogItem[] = [
  {
    id: 'tuck_end',
    category: 'packaging',
    nameZh: '双插盒（顺插/反插纸卡盒）',
    nameEn: 'Straight / Reverse Tuck End (STE/RTE) Card Tuck Box',
    summary: '顺插开口同侧、反插开口异侧，带拇指扣；适合卡牌盒',
    defaultSize: '120×80×40 mm',
    multiPart: false,
    has3d: true,
    isLegacy: true,
    factoryNote: '默认粘口/插舌为报价预览值，量产前请用工厂刀模校准',
  },
  {
    id: 'lock_bottom',
    category: 'packaging',
    nameZh: '扣底盒',
    nameEn: 'Snap Lock Bottom Box',
    summary: '底部互锁承重白卡盒，适合较重桌游卡组',
    defaultSize: '120×80×40 mm',
    multiPart: false,
    has3d: true,
    isLegacy: true,
    factoryNote: '锁底余量建议随克重实测调整',
  },
  {
    id: 'mailer',
    category: 'packaging',
    nameZh: '飞机盒',
    nameEn: 'FEFCO 0427 Mailer',
    summary: '瓦楞邮寄/快递外箱，免胶带一体折叠成型',
    defaultSize: '180×120×60 mm',
    multiPart: false,
    has3d: true,
    isLegacy: true,
    factoryNote: '瓦楞折弯加放需按实际楞型（E/B/C）确认',
  },
  {
    id: 'rigid',
    category: 'packaging',
    nameZh: '天地盒',
    nameEn: 'Rigid Lid & Base Box',
    summary: '灰板贴面纸天盖+地盒双部件礼盒',
    defaultSize: '150×100×50 mm',
    multiPart: true,
    has3d: true,
    isLegacy: true,
    factoryNote: '地盒按灰板厚度与间隙自动推导，包边与灰板切口需工厂确认',
  },
  {
    id: 'drawer',
    category: 'packaging',
    nameZh: '抽屉盒',
    nameEn: 'Rigid Drawer / Sleeve Box',
    summary: '外套筒 + 内抽屉双部件，可选拇指扣',
    defaultSize: '140×100×40 mm',
    multiPart: true,
    has3d: true,
    isLegacy: false,
    factoryNote: '抽拉松紧间隙（默认 1.5 mm）需待工艺确认',
  },
  {
    id: 'book_box',
    category: 'packaging',
    nameZh: '书型磁吸盒',
    nameEn: 'Magnetic Book-Style Box',
    summary: '书脊翻盖外壳 + 内盒双部件，带磁铁定位圆',
    defaultSize: '180×130×45 mm',
    multiPart: true,
    has3d: true,
    isLegacy: false,
    factoryNote: '磁铁埋孔规格与书脊压槽补偿需工厂打样确认',
  },
  {
    id: 'fefco_0201',
    category: 'packaging',
    nameZh: 'FEFCO 0201 运输箱',
    nameEn: 'FEFCO 0201 RSC Carton',
    summary: '标准开槽瓦楞外箱（带瓦楞压线加放与开槽）',
    defaultSize: '300×220×180 mm',
    multiPart: false,
    has3d: true,
    isLegacy: false,
    factoryNote: '制造尺寸按内径+瓦楞厚补偿，开槽宽需匹配模切机刀片',
  },
  {
    id: 'card',
    category: 'cards',
    nameZh: '卡牌',
    nameEn: 'Game Card',
    summary: '含出血、圆角、安全边距的标准桌游卡牌',
    defaultSize: '63×88 mm (R3)',
    multiPart: false,
    has3d: true,
    isLegacy: true,
    factoryNote: 'Poker/Bridge/Tarot/Mini 预设可直接核对现有刀模库',
  },
  {
    id: 'card_divider',
    category: 'cards',
    nameZh: '卡牌分隔片',
    nameEn: 'Card Divider with Tab',
    summary: '带左/中/右凸耳标签的卡盒索引分隔片',
    defaultSize: '66×93 mm + 12mm Tab',
    multiPart: false,
    has3d: true,
    isLegacy: false,
    factoryNote: '确认卡盒内高是否容纳凸耳高度',
  },
  {
    id: 'board',
    category: 'boardgame',
    nameZh: '桌游棋板',
    nameEn: 'Game Board',
    summary: '平板/对折/四折/六折灰板包边棋板',
    defaultSize: '420×420 mm（四折）',
    multiPart: false,
    has3d: true,
    isLegacy: false,
    factoryNote: '四折/六折灰板中缝间隙与背纸搭接需工厂工艺确认',
  },
  {
    id: 'punchboard',
    category: 'boardgame',
    nameZh: '模切筹码板',
    nameEn: 'Token Punchboard',
    summary: '圆/方/六边形筹码防重叠密排（支持共刀与桥位）',
    defaultSize: '280×200 mm',
    multiPart: false,
    has3d: true,
    isLegacy: false,
    factoryNote: '2mm 灰板留缝模切建议刀距 ≥ 2.5 mm，桥位 0.8–1.2 mm',
  },
  {
    id: 'leaflet',
    category: 'publishing',
    nameZh: '说明书 / 书册',
    nameEn: 'Leaflet & Saddle Booklet',
    summary: '对折/荷包三折/风琴折/门折及骑马钉书册（含爬移）',
    defaultSize: '120×170 mm',
    multiPart: false,
    has3d: true,
    isLegacy: false,
    factoryNote: '骑马钉页数须为 4 的倍数；爬移补偿量需印厂按实测纸厚确认',
  },
  {
    id: 'belly_band',
    category: 'commercial',
    nameZh: '腰封',
    nameEn: 'Belly Band',
    summary: '套在盒/书/卡砖外周的环绕式带压痕腰封',
    defaultSize: '适配 150×100×50 盒',
    multiPart: false,
    has3d: true,
    isLegacy: false,
    factoryNote: '过紧易拉皱、过松易滑脱，建议打样实测周长余量',
  },
  {
    id: 'hang_tag',
    category: 'commercial',
    nameZh: '吊牌',
    nameEn: 'Hang Tag',
    summary: '带挂孔与圆角的单片/对折商业吊牌',
    defaultSize: '50×90 mm',
    multiPart: false,
    has3d: true,
    isLegacy: false,
    factoryNote: '挂孔距边缘建议 ≥ 6 mm 以防撕裂',
  },
  {
    id: 'auto_bottom', category: 'packaging', nameZh: '自动扣底盒', nameEn: 'Auto-Lock Bottom Carton',
    summary: '顶部插舌、底部自动锁扣的白卡折叠盒', defaultSize: '120×80×60 mm', multiPart: false, has3d: true, isLegacy: false,
    factoryNote: '自动扣底斜压线与底部胶位待工厂确认',
  },
  {
    id: 'telescopic', category: 'packaging', nameZh: '全盖式天地盒', nameEn: 'Full-Cover Telescopic Box',
    summary: '深盖包覆地盒的灰板礼盒，含包纸与灰板芯', defaultSize: '180×130×70 mm', multiPart: true, has3d: true, isLegacy: false,
    factoryNote: '全盖深度、套合间隙与 V 槽待工厂确认',
  },
  {
    id: 'fefco_0427', category: 'packaging', nameZh: 'FEFCO 0427 邮寄盒', nameEn: 'FEFCO 0427 Mailer Carton',
    summary: '一体瓦楞邮寄盒，含侧翼与插舌槽位', defaultSize: '240×170×55 mm', multiPart: false, has3d: true, isLegacy: false,
    factoryNote: '插舌槽位与瓦楞压线补偿待纸箱厂确认',
  },
  {
    id: 'gable', category: 'packaging', nameZh: '手提盒', nameEn: 'Gable Handle Box',
    summary: '屋顶折叠与双面手提孔的一体纸盒', defaultSize: '180×120×160 mm', multiPart: false, has3d: true, isLegacy: false,
    factoryNote: '手提孔承重与锁底结构待工厂确认',
  },
  {
    id: 'sleeve', category: 'packaging', nameZh: '纸套筒', nameEn: 'Paper Sleeve',
    summary: '四面环绕粘合套筒，可套盒、卡砖或内托', defaultSize: '150×100×60 mm', multiPart: false, has3d: true, isLegacy: false,
    factoryNote: '套合松紧需按被套物实测',
  },
  {
    id: 'tray_sleeve', category: 'packaging', nameZh: '托盘套筒盒', nameEn: 'Tray & Sleeve Box',
    summary: '灰板内托与外套筒组合，含内托灰板芯', defaultSize: '180×130×50 mm', multiPart: true, has3d: true, isLegacy: false,
    factoryNote: '内托 V 槽与套筒间隙待工厂确认',
  },
  {
    id: 'hex_box', category: 'packaging', nameZh: '六角盒', nameEn: 'Hexagonal Box',
    summary: '六面盒身加独立盒盖与盒底', defaultSize: '边长 60×高 90 mm', multiPart: true, has3d: true, isLegacy: false,
    factoryNote: '多边形转角压线与盖体间隙待工厂确认',
  },
  {
    id: 'octagon_box', category: 'packaging', nameZh: '八角盒', nameEn: 'Octagonal Box',
    summary: '八面盒身加独立盒盖与盒底', defaultSize: '边长 45×高 90 mm', multiPart: true, has3d: true, isLegacy: false,
    factoryNote: '多边形转角压线与盖体间隙待工厂确认',
  },
  {
    id: 'tube_box', category: 'packaging', nameZh: '圆筒纸盒', nameEn: 'Round Tube Box',
    summary: '卷筒筒身加上下围边圆片盖底', defaultSize: 'Ø90×180 mm', multiPart: true, has3d: true, isLegacy: false,
    factoryNote: '卷筒搭接与圆片粘合边待工厂确认',
  },
  {
    id: 'triangle_box', category: 'packaging', nameZh: '三角盒', nameEn: 'Triangular Prism Box',
    summary: '等边三角柱盒身加两件三角端盖', defaultSize: '边长 90×长 220 mm', multiPart: true, has3d: true, isLegacy: false,
    factoryNote: '端盖粘合翼与转角压线待工厂确认',
  },
  {
    id: 'player_board', category: 'boardgame', nameZh: '玩家面板', nameEn: 'Player Board',
    summary: '灰板玩家面板，含面纸、灰板芯与背纸', defaultSize: '220×160 mm', multiPart: true, has3d: true, isLegacy: false,
    factoryNote: '包边、圆角与背纸贴合公差待工厂确认',
  },
  {
    id: 'standee', category: 'boardgame', nameZh: '桌游立牌', nameEn: 'Game Standee',
    summary: '带底部插脚的参数化立牌轮廓', defaultSize: '55×90 mm', multiPart: false, has3d: true, isLegacy: false,
    factoryNote: '角色剪影与插脚倒角待工厂确认',
  },
  {
    id: 'standee_base', category: 'boardgame', nameZh: '立牌底座', nameEn: 'Standee Base',
    summary: '按立牌板厚和间隙计算插槽的底座', defaultSize: '55×28 mm', multiPart: false, has3d: true, isLegacy: false,
    factoryNote: '插槽松紧与底座材料待工厂确认',
  },
  {
    id: 'game_tiles', category: 'boardgame', nameZh: '桌游拼块', nameEn: 'Game Tiles',
    summary: '方形/矩形拼块在板材上的阵列排版', defaultSize: '60×60 mm × 8', multiPart: false, has3d: true, isLegacy: false,
    factoryNote: '拼块间距、圆角与桥位待工厂确认',
  },
  {
    id: 'token_sheet', category: 'boardgame', nameZh: '筹码排版', nameEn: 'Token Sheet Layout',
    summary: '按目标数量排版圆/方/六边形纸质筹码', defaultSize: 'Ø25 mm × 40', multiPart: false, has3d: true, isLegacy: false,
    factoryNote: '纸质筹码刀距与脱模方式待工厂确认',
  },
  {
    id: 'paper_insert', category: 'boardgame', nameZh: '纸质内托', nameEn: 'Paper Insert Tray',
    summary: '一体折叠纸内托，含多格分隔定位线', defaultSize: '280×200×45 mm', multiPart: false, has3d: true, isLegacy: false,
    factoryNote: '独立隔片插槽与转角粘合待工厂确认',
  },
  {
    id: 'game_map', category: 'boardgame', nameZh: '桌游地图', nameEn: 'Game Map',
    summary: '平板/对折/四折/六折/风琴折纸质地图', defaultSize: '560×420 mm', multiPart: false, has3d: true, isLegacy: false,
    factoryNote: '折页顺序与双面套准待印厂确认',
  },
  {
    id: 'score_pad', category: 'boardgame', nameZh: '记分本', nameEn: 'Score Pad',
    summary: '顶部/左侧胶装记分本，含撕线与封面底卡', defaultSize: '140×200 mm × 50页', multiPart: true, has3d: true, isLegacy: false,
    factoryNote: '胶装强度与撕线齿距待印厂确认',
  },
  {
    id: 'perfect_bound', category: 'publishing', nameZh: '胶装书', nameEn: 'Perfect Bound Book',
    summary: '胶装封面展开、书脊与铰链压痕、内页帖序示意', defaultSize: '170×240 mm × 96页', multiPart: true, has3d: true, isLegacy: false,
    factoryNote: '书脊宽、铰链与侧胶待印厂确认',
  },
  {
    id: 'hardcover_case', category: 'publishing', nameZh: '精装书壳', nameEn: 'Hardcover Case',
    summary: '书壳面纸、封面/书脊灰板与环衬展开', defaultSize: '170×240 mm', multiPart: true, has3d: true, isLegacy: false,
    factoryNote: '飘口、铰链槽与包边转角待装订厂确认',
  },
  {
    id: 'dust_jacket', category: 'publishing', nameZh: '书封 / 护封', nameEn: 'Book Dust Jacket',
    summary: '双勒口、封底、书脊、封面五联展开', defaultSize: '170×240 mm', multiPart: false, has3d: true, isLegacy: false,
    factoryNote: '护封松紧与勒口折线待印厂确认',
  },
  {
    id: 'spiral_book', category: 'publishing', nameZh: '线圈装订本', nameEn: 'Spiral / Wire-O Book',
    summary: '封面与内页线圈打孔定位', defaultSize: '210×297 mm × 64页', multiPart: true, has3d: true, isLegacy: false,
    factoryNote: '孔距制式与线圈直径待装订厂确认',
  },
  {
    id: 'accordion_manual', category: 'publishing', nameZh: '风琴折说明书', nameEn: 'Accordion Manual',
    summary: '多面风琴折说明书展开与页序标注', defaultSize: '100×180 mm × 6面', multiPart: false, has3d: true, isLegacy: false,
    factoryNote: '正反面页序与折向待印厂确认',
  },
  {
    id: 'single_sheet_manual', category: 'publishing', nameZh: '单张说明书', nameEn: 'Single-Sheet Manual',
    summary: '单张正反面版面网格与安全区', defaultSize: '420×297 mm', multiPart: true, has3d: true, isLegacy: false,
    factoryNote: '正反面套准与咬口方向待印厂确认',
  },
  {
    id: 'booklet_cover', category: 'publishing', nameZh: '带勒口小册子封面', nameEn: 'Booklet Cover with Flaps',
    summary: '骑马钉小册子双勒口封面展开', defaultSize: '170×240 mm × 32页', multiPart: false, has3d: true, isLegacy: false,
    factoryNote: '勒口折向与爬移补偿待印厂确认',
  },
  {
    id: 'label', category: 'commercial', nameZh: '标签', nameEn: 'Adhesive Label',
    summary: '圆角不干胶标签与易撕边定位', defaultSize: '80×50 mm', multiPart: false, has3d: true, isLegacy: false,
    factoryNote: '半切深度与底纸易撕线待印厂确认',
  },
  {
    id: 'sticker_sheet', category: 'commercial', nameZh: '贴纸排版', nameEn: 'Sticker Sheet',
    summary: '圆/方/圆角/六边形贴纸阵列排版', defaultSize: '210×297 mm', multiPart: false, has3d: true, isLegacy: false,
    factoryNote: '半切刀线与排废边待印厂确认',
  },
  {
    id: 'envelope', category: 'commercial', nameZh: '信封', nameEn: 'Envelope',
    summary: '封舌、侧舌、底舌与可选开窗展开', defaultSize: '220×110 mm', multiPart: false, has3d: true, isLegacy: false,
    factoryNote: '胶型、开窗贴膜与糊盒搭接量待印厂确认',
  },
  {
    id: 'business_card', category: 'commercial', nameZh: '名片', nameEn: 'Business Card',
    summary: '正反面名片、圆角与安全区', defaultSize: '90×54 mm', multiPart: true, has3d: true, isLegacy: false,
    factoryNote: '正反面套准与圆角公差待印厂确认',
  },
  {
    id: 'flyer', category: 'commercial', nameZh: '宣传单', nameEn: 'Flyer',
    summary: '正反面宣传单与版面列线', defaultSize: '210×297 mm', multiPart: true, has3d: true, isLegacy: false,
    factoryNote: '套准、咬口与裁切公差待印厂确认',
  },
  {
    id: 'postcard', category: 'commercial', nameZh: '明信片', nameEn: 'Postcard',
    summary: '正反面明信片、邮票与地址区', defaultSize: '148×105 mm', multiPart: true, has3d: true, isLegacy: false,
    factoryNote: '邮政版式与条码区待印厂确认',
  },
  {
    id: 'wrapping_paper', category: 'commercial', nameZh: '包装纸', nameEn: 'Wrapping Paper',
    summary: '包装纸成品与图案循环定位', defaultSize: '700×500 mm', multiPart: false, has3d: true, isLegacy: false,
    factoryNote: '图案接版与供纸方式待印厂确认',
  },
]

export type Point2D = { x: number; y: number }
export type Segment2D = { from: Point2D; to: Point2D }

export type DielineLayerOptions = {
  cut: boolean
  crease: boolean
  bleed: boolean
  safe: boolean
  glue: boolean
  nick: boolean
  guide: boolean
  dimensions: boolean
}

export const DEFAULT_LAYER_OPTIONS: DielineLayerOptions = {
  cut: true,
  crease: true,
  bleed: true,
  safe: true,
  glue: true,
  nick: true,
  guide: true,
  dimensions: true,
}

export type PdfExportMode = 'annotated' | 'production'

export type DielineRoundedRect = {
  x: number
  y: number
  width: number
  height: number
  radius: number
  layer: 'CUT' | 'BLEED' | 'SAFE'
}

export type DielineCircle = {
  cx: number
  cy: number
  r: number
  layer: 'CUT' | 'HOLE' | 'MAGNET'
}

export type DielineRect = {
  x: number
  y: number
  width: number
  height: number
}

export type DielineDimension = {
  from: Point2D
  to: Point2D
  label: string
  orientation: 'horizontal' | 'vertical'
}

export type DielinePathLayer =
  | 'CUT'
  | 'CREASE'
  | 'PERFORATION'
  | 'BLEED'
  | 'SAFE'
  | 'GLUE'
  | 'GUIDE'

export type DielinePathCommand =
  | { type: 'move'; point: Point2D }
  | { type: 'line'; point: Point2D }
  | {
      type: 'arc'
      center: Point2D
      radius: number
      startAngleDeg: number
      endAngleDeg: number
      /** Visual direction in the y-down dieline coordinate system. */
      sweep: 'clockwise' | 'counterclockwise'
    }
  | { type: 'close' }

export type DielinePath = {
  layer: DielinePathLayer
  commands: DielinePathCommand[]
}

export type DielineTextLabel = {
  x: number
  y: number
  text: string
  sizeMm?: number
}

export type DielineSheet = {
  partCode: string
  partName: string
  widthMm: number
  heightMm: number
  bleedPolygons: Point2D[][]
  cutPolygons: Point2D[][]
  roundedRects: DielineRoundedRect[]
  circles: DielineCircle[]
  creases: Segment2D[]
  perforations: Segment2D[]
  glueAreas: DielineRect[]
  nicks: Segment2D[]
  dimensions: DielineDimension[]
  labels: DielineTextLabel[]
  /** Arc-aware paths for thumb notches, rounded tabs and punchboard bridges. */
  paths?: DielinePath[]
  /** Non-production construction guides; never part of the cut geometry. */
  guides?: Segment2D[]
}

export type Dieline3dSpec =
  | {
      kind: 'drawer'
      lengthMm: number
      widthMm: number
      heightMm: number
      boardThicknessMm: number
      clearanceMm: number
    }
  | {
      kind: 'book_box'
      lengthMm: number
      widthMm: number
      heightMm: number
      boardThicknessMm: number
      flapMm: number
      hasMagnet: boolean
    }
  | {
      kind: 'fefco_0201'
      lengthMm: number
      widthMm: number
      heightMm: number
      fluteThicknessMm: number
    }
  | {
      kind: 'board'
      widthMm: number
      heightMm: number
      foldType: 'flat' | 'bi_fold' | 'quad_fold' | 'six_fold'
      boardThicknessMm: number
    }
  | {
      kind: 'punchboard'
      sheetWidthMm: number
      sheetHeightMm: number
      boardThicknessMm: number
      marginMm: number
      tokenShape: 'circle' | 'square' | 'hex'
      tokenSizeMm: number
      gapMm: number
      cols: number
      rows: number
    }
  | {
      kind: 'card_divider'
      widthMm: number
      bodyHeightMm: number
      tabHeightMm: number
      tabWidthMm: number
      tabPosition: 'left' | 'center' | 'right'
    }
  | {
      kind: 'leaflet'
      panelWidthMm: number
      panelHeightMm: number
      foldType: 'bi_fold' | 'tri_roll' | 'tri_z' | 'gate_fold' | 'cross_fold' | 'saddle_booklet'
      pages: number
      paperThicknessMm: number
    }
  | {
      kind: 'belly_band'
      boxLengthMm: number
      boxWidthMm: number
      boxHeightMm: number
      bandWidthMm: number
    }
  | {
      kind: 'packaging_extra'
      shape:
        | 'auto_bottom'
        | 'telescopic'
        | 'fefco_0427'
        | 'gable'
        | 'sleeve'
        | 'tray_sleeve'
        | 'hex'
        | 'octagon'
        | 'tube'
        | 'triangle'
      lengthMm: number
      widthMm: number
      heightMm: number
      lidDepthMm?: number
    }
  | {
      kind: 'boardgame_accessory'
      shape:
        | 'player_board'
        | 'standee'
        | 'standee_base'
        | 'game_tiles'
        | 'token_sheet'
        | 'paper_insert'
        | 'game_map'
        | 'score_pad'
      widthMm: number
      heightMm: number
      depthMm: number
      cols: number
      rows: number
    }
  | {
      kind: 'publishing_extra'
      shape:
        | 'perfect_bound'
        | 'hardcover_case'
        | 'dust_jacket'
        | 'spiral_book'
        | 'accordion_manual'
        | 'single_sheet_manual'
        | 'booklet_cover'
      widthMm: number
      heightMm: number
      spineMm: number
      panels: number
    }
  | {
      kind: 'commercial_extra'
      shape:
        | 'label'
        | 'sticker_sheet'
        | 'envelope'
        | 'business_card'
        | 'flyer'
        | 'postcard'
        | 'wrapping_paper'
      widthMm: number
      heightMm: number
      columns: number
      rows: number
    }
  | {
      kind: 'hang_tag'
      widthMm: number
      heightMm: number
      holeDiameterMm: number
      holeOffsetTopMm: number
      folded: boolean
    }

export type DielineDocument = {
  templateId: V2TemplateId
  titleZh: string
  titleEn: string
  fileBase: string
  finishedSizeLabel: string
  flatSizeLabel: string
  netAreaM2: number
  sheets: DielineSheet[]
  warnings: string[]
  meta: Array<{ label: string; value: string }>
  preview3d: Dieline3dSpec | null
}

export const round2 = (n: number): number => Math.round(n * 100) / 100
export const pt2 = (x: number, y: number): Point2D => ({ x: round2(x), y: round2(y) })
export const seg2 = (x1: number, y1: number, x2: number, y2: number): Segment2D => ({
  from: pt2(x1, y1),
  to: pt2(x2, y2),
})

export function rectPolygon(x: number, y: number, w: number, h: number): Point2D[] {
  return [pt2(x, y), pt2(x + w, y), pt2(x + w, y + h), pt2(x, y + h)]
}

export function polygonAreaM2(points: Point2D[]): number {
  let sum = 0
  for (let i = 0; i < points.length; i++) {
    const a = points[i]
    const b = points[(i + 1) % points.length]
    sum += a.x * b.y - b.x * a.y
  }
  return Math.abs(sum) / 2 / 1_000_000
}

export function assertRange(label: string, val: number, min: number, max: number): void {
  if (!Number.isFinite(val) || val < min || val > max) {
    throw new Error(`${label}须在 ${min}–${max} mm 之间`)
  }
}
