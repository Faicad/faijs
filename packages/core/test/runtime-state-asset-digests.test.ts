/**
 * 资产内容哈希通道（`recordAssetDigest` / `takeAssetDigests`）直呼单元测试。
 *
 * 这是复现性契约的资产半边：`fai.data(key)` 读完资产算出 sha256 后写进运行时状态，
 * 宿主在收尾时 `take` 出来挂到 `ExecutionResult.assetDigests`。语义三条：
 * ① 同 key 后写覆盖（一次执行里同一资产只留最后一次的哈希）；
 * ② `take` 即清空（不重复消费，避免跨执行串味）；
 * ③ 未写过时 `take` 返回空数组（而不是抛错）。
 */
import { describe, expect, it } from 'vitest'
import { recordAssetDigest, takeAssetDigests } from '../src/runtime-state'

const DIGEST_A = `sha256:${'a'.repeat(64)}`
const DIGEST_B = `sha256:${'b'.repeat(64)}`

describe('recordAssetDigest / takeAssetDigests', () => {
  it('未写过时 take 返回空数组', () => {
    takeAssetDigests() // 清掉其他用例可能的残留
    expect(takeAssetDigests()).toEqual([])
  })

  it('写入后按 key 取回，take 即清空', () => {
    takeAssetDigests()
    recordAssetDigest('sections', DIGEST_A)
    expect(takeAssetDigests()).toEqual([['sections', DIGEST_A]])
    expect(takeAssetDigests()).toEqual([])
  })

  it('同 key 重复写入保留最后一次（不累积重复条目）', () => {
    takeAssetDigests()
    recordAssetDigest('sections', DIGEST_A)
    recordAssetDigest('sections', DIGEST_B)
    expect(takeAssetDigests()).toEqual([['sections', DIGEST_B]])
  })

  it('多 key 按写入顺序返回', () => {
    takeAssetDigests()
    recordAssetDigest('a', DIGEST_A)
    recordAssetDigest('b', DIGEST_B)
    expect(takeAssetDigests()).toEqual([
      ['a', DIGEST_A],
      ['b', DIGEST_B],
    ])
  })
})