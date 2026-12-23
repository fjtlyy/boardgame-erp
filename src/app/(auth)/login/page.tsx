import Link from 'next/link'
import { redirect } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { sanitizeNextPath } from '@/lib/auth-redirect'
import { loginAction } from '@/server/auth'

export default async function LoginPage(props: {
  searchParams?: Promise<{ error?: string; registered?: string; next?: string }>
}) {
  const searchParams = (await props.searchParams) ?? undefined
  const nextPath = sanitizeNextPath(searchParams?.next)

  async function action(formData: FormData) {
    'use server'

    const username = String(formData.get('username') ?? '')
    const password = String(formData.get('password') ?? '')
    const target = sanitizeNextPath(String(formData.get('next') ?? ''))
    const res = await loginAction(username, password)
    if (!res.ok) {
      const qs = new URLSearchParams({ error: res.error })
      if (target !== '/') qs.set('next', target)
      redirect(`/login?${qs.toString()}`)
    }
    redirect(target)
  }

  return (
    <main className="min-h-screen w-full px-4 py-10 flex items-center justify-center bg-muted/30">
      <div className="w-full max-w-md">
        <Card>
          <CardHeader>
            <CardTitle>登录</CardTitle>
            <CardDescription>
              {searchParams?.registered === '1'
                ? '注册成功，请使用新账号登录。'
                : '请输入账号密码登录系统。'}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form className="space-y-4" action={action}>
              <input type="hidden" name="next" value={nextPath} />
              {searchParams?.error === 'ACCOUNT_LOCKED' ? (
                <div className="text-sm text-destructive">
                  尝试次数过多，账号已临时锁定，请 15 分钟后再试。
                </div>
              ) : searchParams?.error ? (
                <div className="text-sm text-destructive">用户名或密码不正确</div>
              ) : null}
              <div className="space-y-2">
                <Label htmlFor="username">用户名</Label>
                <Input
                  id="username"
                  name="username"
                  autoComplete="username"
                  placeholder="请输入用户名"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="password">密码</Label>
                <Input
                  id="password"
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  placeholder="请输入密码"
                />
              </div>

              <Button type="submit" className="w-full">
                登录
              </Button>

              <div className="text-sm text-muted-foreground flex items-center justify-between">
                <span>
                  还没有账号？{' '}
                  <Link className="text-primary hover:underline" href="/register">
                    去注册
                  </Link>
                </span>
                <Link className="text-primary hover:underline" href="/">
                  返回首页
                </Link>
              </div>
            </form>
          </CardContent>
        </Card>
        <p className="mt-4 text-center text-xs text-muted-foreground">
          © 2026 宁波皓驰进出口贸易有限公司
        </p>
      </div>
    </main>
  )
}

