/**
 * ILIKE 搜索词转义：用户输入里的 %、_ 是通配符，\ 是转义符，
 * 不转义会让搜 "50%" 匹配到任意 "50x"。配合 SQL 里的 ESCAPE '\' 使用。
 */
export function escapeLikePattern(keyword: string): string {
  return keyword.replace(/[\\%_]/g, '\\$&')
}

/** 包含匹配模式：%关键词%（关键词已转义） */
export function containsLikePattern(keyword: string): string {
  return `%${escapeLikePattern(keyword)}%`
}
