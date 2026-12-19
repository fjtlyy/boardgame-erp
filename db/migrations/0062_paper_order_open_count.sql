-- 0062 订纸工单开数口径：开数 = 备纸尺寸与裁切尺寸之比
-- （一张备纸按网格可裁出的裁切张数，横排/旋转取大）。
-- 存量按 sheet_size/cut_size 重算；解析不了或裁切放不下置 NULL 待确认，
-- 不填 1 冒充。旧 waste_quantity 仅兼容保留，不再展示编辑。幂等可重跑。

UPDATE erp.paper_orders po
SET imposition = calc.open_count
FROM (
  SELECT
    id,
    CASE
      WHEN sheet IS NULL OR cut IS NULL THEN NULL
      WHEN GREATEST(
        floor(sheet[1] / cut[1]) * floor(sheet[2] / cut[2]),
        floor(sheet[1] / cut[2]) * floor(sheet[2] / cut[1])
      ) <= 0 THEN NULL
      ELSE GREATEST(
        floor(sheet[1] / cut[1]) * floor(sheet[2] / cut[2]),
        floor(sheet[1] / cut[2]) * floor(sheet[2] / cut[1])
      )::int
    END AS open_count
  FROM (
    SELECT
      id,
      CASE WHEN sheet_m IS NULL THEN NULL
           ELSE ARRAY[sheet_m[1]::numeric, sheet_m[2]::numeric] END AS sheet,
      CASE WHEN cut_m IS NULL THEN NULL
           ELSE ARRAY[cut_m[1]::numeric, cut_m[2]::numeric] END AS cut
    FROM (
      SELECT
        id,
        regexp_match(replace(sheet_size, '×', 'x'),
          '([0-9]+(?:\.[0-9]+)?)\s*[x*]\s*([0-9]+(?:\.[0-9]+)?)', 'i') AS sheet_m,
        regexp_match(replace(cut_size, '×', 'x'),
          '([0-9]+(?:\.[0-9]+)?)\s*[x*]\s*([0-9]+(?:\.[0-9]+)?)', 'i') AS cut_m
      FROM erp.paper_orders
    ) parsed
  ) sizes
) calc
WHERE po.id = calc.id
  AND po.imposition IS DISTINCT FROM calc.open_count;
