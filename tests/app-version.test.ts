import { describe, expect, it } from 'vitest'

import {
  formatBuildDate,
  formatVersionDetail,
  formatVersionLabel,
  resolveAppVersion,
} from '@/lib/app-version'

const FULL_COMMIT = '6a3da917d2da34760e18ca61f12c763717ca58d5'

describe('resolveAppVersion', () => {
  it('完整注入：版本号 + 完整/短 commit + 构建时间', () => {
    const info = resolveAppVersion({
      NEXT_PUBLIC_APP_VERSION: '0.1.0',
      NEXT_PUBLIC_BUILD_COMMIT: FULL_COMMIT,
      NEXT_PUBLIC_BUILD_TIME: '2026-12-16T11:25:09Z',
    })
    expect(info).toEqual({
      version: '0.1.0',
      commit: FULL_COMMIT,
      shortCommit: '6a3da91',
      buildTime: '2026-12-16T11:25:09Z',
      isDev: false,
    })
    expect(formatVersionLabel(info)).toBe('v0.1.0 · 6a3da91 · 2026-12-16')
    expect(formatVersionDetail(info)).toContain(FULL_COMMIT)
  })

  it('本地开发显示 dev', () => {
    const info = resolveAppVersion({ NEXT_PUBLIC_APP_VERSION: 'dev' })
    expect(info.isDev).toBe(true)
    expect(formatVersionLabel(info)).toBe('dev')
    expect(formatVersionDetail(info)).toContain('本地开发')
  })

  it('无 git 注入时仅显示 package 版本号降级', () => {
    const info = resolveAppVersion({ NEXT_PUBLIC_APP_VERSION: '0.1.0' })
    expect(info.commit).toBeNull()
    expect(info.shortCommit).toBeNull()
    expect(formatVersionLabel(info)).toBe('v0.1.0')
    expect(formatVersionDetail(info)).toContain('未注入')
  })

  it('什么都没注入时降级为 v0.0.0 不报错', () => {
    const info = resolveAppVersion({})
    expect(info.version).toBe('0.0.0')
    expect(formatVersionLabel(info)).toBe('v0.0.0')
  })

  it('非法 commit 与非法时间被丢弃，不原样显示', () => {
    const info = resolveAppVersion({
      NEXT_PUBLIC_APP_VERSION: '0.1.0',
      NEXT_PUBLIC_BUILD_COMMIT: 'not-a-commit!',
      NEXT_PUBLIC_BUILD_TIME: '昨天',
    })
    expect(info.commit).toBeNull()
    expect(info.buildTime).toBeNull()
    expect(formatVersionLabel(info)).toBe('v0.1.0')
  })

  it('脏工作区 commit 保留 +dirty 后缀并在详情提醒', () => {
    const info = resolveAppVersion({
      NEXT_PUBLIC_APP_VERSION: '0.1.0',
      NEXT_PUBLIC_BUILD_COMMIT: `${FULL_COMMIT}+dirty`,
      NEXT_PUBLIC_BUILD_TIME: '2026-12-16T11:25:09Z',
    })
    expect(info.shortCommit).toBe('6a3da91+dirty')
    expect(formatVersionLabel(info)).toContain('6a3da91+dirty')
    expect(formatVersionDetail(info)).toContain('未提交改动')
  })

  it('大写 commit 归一为小写，空白被修剪', () => {
    const info = resolveAppVersion({
      NEXT_PUBLIC_APP_VERSION: ' 0.1.0 ',
      NEXT_PUBLIC_BUILD_COMMIT: ` ${FULL_COMMIT.toUpperCase()} `,
    })
    expect(info.version).toBe('0.1.0')
    expect(info.shortCommit).toBe('6a3da91')
  })
})

describe('formatBuildDate', () => {
  it('按 Asia/Shanghai 日期显示，UTC 傍晚跨日正确', () => {
    // 2026-12-16T17:30Z = 上海 2026-12-17 01:30
    expect(formatBuildDate('2026-12-16T17:30:00Z')).toBe('2026-12-17')
    expect(formatBuildDate('2026-12-16T11:25:09Z')).toBe('2026-12-16')
  })

  it('null 与非法时间返回 null', () => {
    expect(formatBuildDate(null)).toBeNull()
    expect(formatBuildDate('nope')).toBeNull()
  })
})
