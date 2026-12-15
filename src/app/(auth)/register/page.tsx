import Link from 'next/link'
import { redirect } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { registerAction } from '@/server/auth'

export default async function RegisterPage(props: { searchParams?: Promise<{ error?: string }> }) {
  const searchParams = (await props.searchParams) ?? undefined

  async function action(formData: FormData) {
    'use server'

    const username = String(formData.get('username') ?? '')
    const password = String(formData.get('password') ?? '')
    const password2 = String(formData.get('password2') ?? '')
    if (password !== password2) redirect('/register?error=PASSWORD_MISMATCH')

    const res = await registerAction(username, password)
    if (!res.ok) {
      if (res.error === 'REGISTER_DISABLED') redirect('/login')
      if (res.error === 'USERNAME_TAKEN') redirect('/register?error=USERNAME_TAKEN')
      redirect('/register?error=INVALID_INPUT')
    }

    redirect('/login?registered=1')
  }

  return (
    <main className="min-h-screen w-full px-4 py-10 flex items-center justify-center bg-muted/30">
      <div className="w-full max-w-md">
        <Card>
          <CardHeader>
            <CardTitle>注册</CardTitle>
            <CardDescription>创建一个账号用于登录系统。</CardDescription>
          </CardHeader>
          <CardContent>
            <form className="space-y-4" action={action}>
              {searchParams?.error === 'PASSWORD_MISMATCH' ? (
                <div className="text-sm text-destructive">两次输入的密码不一致</div>
              ) : null}
              {searchParams?.error === 'USERNAME_TAKEN' ? (
                <div className="text-sm text-destructive">该用户名已存在</div>
              ) : null}
              {searchParams?.error === 'INVALID_INPUT' ? (
                <div className="text-sm text-destructive">用户名不能为空，且密码至少 10 位</div>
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
                  autoComplete="new-password"
                  placeholder="至少 10 位"
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="password2">确认密码</Label>
                <Input
                  id="password2"
                  name="password2"
                  type="password"
                  autoComplete="new-password"
                  placeholder="再次输入密码"
                />
              </div>

              <Button type="submit" className="w-full">
                注册
              </Button>

              <div className="text-sm text-muted-foreground flex items-center justify-between">
                <span>
                  已有账号？{' '}
                  <Link className="text-primary hover:underline" href="/login">
                    去登录
                  </Link>
                </span>
                <Link className="text-primary hover:underline" href="/">
                  返回首页
                </Link>
              </div>
            </form>
          </CardContent>
        </Card>
      </div>
    </main>
  )
}

