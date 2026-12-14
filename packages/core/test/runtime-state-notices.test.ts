/**
 * 运行时提示（runtime notices）直呼单元测试——历史 L1 缺口补账：
 * `reportRuntimeNotice` / `takeRuntimeNotices` / `reportRuntimeNoticeOnce` /
 * `takeRuntimeNoticeBatch`。
 *
 * 语义：op 内部的非致命提示先进运行时状态，宿主收尾时取走（take 即清空）。
 * `Once` 变体按 key 在一次执行内去重；`Batch` 变体把文本与结构化两路同批取走。
 */
import { describe, expect, it } from 'vitest'
import {
  reportRuntimeNotice,
  reportRuntimeNoticeOnce,
  takeRuntimeNoticeBatch,
  takeRuntimeNotices,
} from '../src/runtime-state'

describe('reportRuntimeNotice / takeRuntimeNotices 直呼', () => {
  it('report 后 take 原序取回，take 即清空（不重复消费）', () => {
    reportRuntimeNotice('[faijs] 提示一')
    reportRuntimeNotice('[faijs] 提示二')
    expect(takeRuntimeNotices()).toEqual(['[faijs] 提示一', '[faijs] 提示二'])
    expect(takeRuntimeNotices()).toEqual([])
  })

  it('未 report 时 take 返回空数组', () => {
    expect(takeRuntimeNotices()).toEqual([])
  })

  it('meta 的结构化字段落到 entries（code 缺省 W_UNCLASSIFIED，severity 缺省 warn）', () => {
    reportRuntimeNotice('[faijs] cut 共面规避', { op: 'cut', lineNo: 7 })
    reportRuntimeNotice('[faijs] 纯记录', { code: 'W_UNIT_GUESS', severity: 'info' })
    const batch = takeRuntimeNoticeBatch()
    expect(batch.messages).toEqual(['[faijs] cut 共面规避', '[faijs] 纯记录'])
    expect(batch.entries).toEqual([
      { code: 'W_UNCLASSIFIED', severity: 'warn', message: '[faijs] cut 共面规避', op: 'cut', lineNo: 7 },
      { code: 'W_UNIT_GUESS', severity: 'info', message: '[faijs] 纯记录' },
    ])
  })
})

describe('reportRuntimeNoticeOnce 去重与 takeRuntimeNoticeBatch 两路一致', () => {
  it('同一 key 只报一次，不同 key 各报一次', () => {
    reportRuntimeNoticeOnce('linearPattern:radian', '[faijs] 角度疑似弧度')
    reportRuntimeNoticeOnce('linearPattern:radian', '[faijs] 角度疑似弧度')
    reportRuntimeNoticeOnce('gridPattern:radian', '[faijs] 角度疑似弧度')
    expect(takeRuntimeNotices()).toEqual([
      '[faijs] 角度疑似弧度',
      '[faijs] 角度疑似弧度',
    ])
  })

  it('去重键随一次执行结束失效：take 之后同一 key 能再报', () => {
    reportRuntimeNoticeOnce('revolve:pi', '[faijs] 弧度猜测')
    expect(takeRuntimeNotices()).toEqual(['[faijs] 弧度猜测'])
    // 第二次执行（同一进程）里同样的提示必须还能出来，否则会被上一次静默吞掉。
    reportRuntimeNoticeOnce('revolve:pi', '[faijs] 弧度猜测')
    expect(takeRuntimeNotices()).toEqual(['[faijs] 弧度猜测'])
  })

  it('batch 的 messages 与 entries 等长同序，且取走后两路一起清空', () => {
    reportRuntimeNotice('[faijs] 甲', { code: 'W_A' })
    reportRuntimeNoticeOnce('k', '[faijs] 乙', { code: 'W_B', severity: 'info' })
    const batch = takeRuntimeNoticeBatch()
    expect(batch.messages).toEqual(['[faijs] 甲', '[faijs] 乙'])
    expect(batch.entries.map((e) => e.message)).toEqual(batch.messages)
    expect(batch.entries.map((e) => e.code)).toEqual(['W_A', 'W_B'])
    // 两路是同一份缓存：清空后再取是空的，不会有一路残留。
    expect(takeRuntimeNoticeBatch()).toEqual({ messages: [], entries: [] })
    expect(takeRuntimeNotices()).toEqual([])
  })
})