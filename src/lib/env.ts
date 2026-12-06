import 'server-only'

import { z } from 'zod'

const ServerEnvSchema = z.object({
  DATABASE_URL: z.string().url(),
  SESSION_SECRET: z
    .string()
    .min(32, 'SESSION_SECRET 必须至少 32 字符（建议 openssl rand -hex 32 生成）'),
  NEXT_PUBLIC_SUPABASE_URL: z.string().url().optional(),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(1).optional(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1).optional(),
})

type Env = z.infer<typeof ServerEnvSchema>

// 惰性求值：Next 16 的 "Collecting page data" 会在 build 时 import 路由模块，
// 进而 import 到 env.ts；此时 process.env 里没有运行时机密，会在顶层 parse 阶段
// 抛 ZodError 导致 build 失败。改成首次字段访问时再 parse（结果缓存），
// 错误配置在生产环境仍会在第一次实际查询/请求时显式暴露。
let cached: Env | undefined
function parsed(): Env {
  if (cached) return cached
  cached = ServerEnvSchema.parse({
    DATABASE_URL: process.env.DATABASE_URL,
    SESSION_SECRET: process.env.SESSION_SECRET,
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
  })
  return cached
}

export const env = new Proxy({} as Env, {
  get: (_t, p: string) => parsed()[p as keyof Env],
}) as Env

export const publicEnv = {
  supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
  supabaseAnonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
} as const
