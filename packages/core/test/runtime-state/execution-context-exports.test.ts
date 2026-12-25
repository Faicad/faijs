/**
 * 执行上下文公开导出的直接契约测试（批次 B 导出覆盖补齐）。
 *
 * 覆盖 runtime-state 中随 ExecutionContext 引入的 14 个辅助导出与
 * RuntimeConcurrentError，使 core 的 API 覆盖率基线不再为这些新导出兜底。
 */

import { describe, it, expect } from 'vitest'
import {
  beginHandleScope,
  bindNamespacesToExecutionContext,
  bindShapeExecutionContext,
  clearLastExecutionContext,
  configureGlobalBackends,
  createExecutionContext,
  endHandleScope,
  getActiveExecutionContext,
  getGlobalExecutionContext,
  getGlobalRuntimeState,
  getLastExecutionContext,
  getShapeExecutionContext,
  recordHandleAllocation,
  runWithShapeExecutionContext,
  withExecutionContext,
  type Backends,
} from '@faicad/faijs/runtime-state'
import { RuntimeConcurrentError } from '@faicad/faijs/cad-runtime/runtime'

describe('ExecutionContext 公开导出契约', () => {
  it('withExecutionContext 激活上下文并在退出后恢复、记录 last 指针', () => {
    const ctx = createExecutionContext()
    expect(getActiveExecutionContext()).toBeUndefined()

    let inside: unknown
    const result = withExecutionContext(ctx, () => {
      inside = getActiveExecutionContext()
      return 42
    })

    expect(result).toBe(42)
    expect(inside).toBe(ctx)
    expect(getActiveExecutionContext()).toBeUndefined()
    expect(getLastExecutionContext()).toBe(ctx)

    clearLastExecutionContext(ctx)
    expect(getLastExecutionContext()).toBeUndefined()
  })

  it('getGlobalExecutionContext 仓储进程级兜底上下文与全局状态', () => {
    const global = getGlobalExecutionContext()
    expect(global.id).toBe(0)
    expect(global.state).toBe(getGlobalRuntimeState())
    expect(getGlobalExecutionContext()).toBe(global)
  })

  it('bindNamespacesToExecutionContext 让命名空间成员在所属上下文内执行', () => {
    const ctx = createExecutionContext()
    const namespaces = {
      lib: {
        active: () => getActiveExecutionContext(),
        nested: { active: () => getActiveExecutionContext() },
        value: 7,
      },
    }
    const bound = bindNamespacesToExecutionContext(namespaces, ctx)
    const lib = bound.lib as typeof namespaces.lib

    expect(lib.value).toBe(7)
    expect(lib.active()).toBe(ctx)
    // 契约只包装命名空间直接函数成员，嵌套对象原样透传。
    expect(lib.nested.active()).toBeUndefined()
    expect(getActiveExecutionContext()).toBeUndefined()
  })

  it('绑定 Shape 所属上下文并在无活动上下文时按 Shape 恢复', () => {
    const ctx = createExecutionContext()
    const shape = {}
    expect(getShapeExecutionContext(shape)).toBeUndefined()

    withExecutionContext(ctx, () => bindShapeExecutionContext(shape))
    expect(getShapeExecutionContext(shape)).toBe(ctx)
    expect(getShapeExecutionContext(undefined)).toBeUndefined()

    const active = runWithShapeExecutionContext(shape, () => getActiveExecutionContext())
    expect(active).toBe(ctx)

    const unbound = runWithShapeExecutionContext({}, () => getActiveExecutionContext())
    expect(unbound).toBeUndefined()
  })

  it('handle scope 记录分配并在失败回滚时交给宿主 discard 端口', () => {
    const ctx = createExecutionContext()
    const discarded: unknown[][] = []
    const backends = {
      discardHandles: (handles: Set<unknown>) => { discarded.push([...handles]) },
    } as unknown as Backends
    ctx.state.backends = backends

    const handleA = { id: 1 }
    const handleB = { id: 2 }
    const handleC = { id: 3 }
    withExecutionContext(ctx, () => {
      beginHandleScope()
      recordHandleAllocation(handleA)
      beginHandleScope()
      recordHandleAllocation(handleB)
      endHandleScope(false)
      recordHandleAllocation(undefined)
      endHandleScope(true)
      recordHandleAllocation(handleC)
    })

    // recordHandleAllocation 会写入所有仍打开的 scope：内层 end(false) 不丢弃，
    // 外层 scope 保留 A/B 并在 end(true) 时交给 discard；此后无打开 scope，C 不记录。
    expect(discarded).toEqual([[handleA, handleB]])
    expect(ctx.state.handleScopes).toEqual([])
    expect(getActiveExecutionContext()).toBeUndefined()
  })

  it('configureGlobalBackends 写入进程级全局状态', () => {
    const global = getGlobalRuntimeState()
    const previous = global.backends
    try {
      const sentinel = { contractVersion: 1 } as unknown as Backends
      configureGlobalBackends(sentinel)
      expect(getGlobalRuntimeState().backends).toBe(sentinel)
    } finally {
      global.backends = previous
    }
  })

  it('RuntimeConcurrentError 携带稳定错误码与持有者/被拒 runtime 信息', () => {
    const err = new RuntimeConcurrentError(1, 2, 'execute')
    expect(err).toBeInstanceOf(Error)
    expect(err.code).toBe('E_RUNTIME_CONCURRENT')
    expect(err.holderId).toBe(1)
    expect(err.rejectedId).toBe(2)
    expect(err.entry).toBe('execute')
    expect(err.message).toContain('E_RUNTIME_CONCURRENT')
  })
})