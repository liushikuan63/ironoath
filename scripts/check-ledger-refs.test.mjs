import test from 'node:test'
import assert from 'node:assert/strict'
import { ledgerIds, ledgerRefs, ledgerShape } from './lib/ledger-refs.js'

test('勾选框后的编号是登记，完成状态不影响引用', () => {
  const text = [
    '- [x] #2931 [十连末抽](tmp/acceptance-2931-20261229/acceptance.json)。联验 #2930',
    '- [x] #2907 [个人行军](tmp/acceptance-2907-20261228/acceptance.json)',
    '- [ ] #2791 待复核',
    '- [X] #2791 复核完成',
  ].join('\r\n')
  assert.deepEqual(ledgerIds(text), new Set([2931, 2907, 2791]))
  assert.deepEqual(ledgerShape(text), { rows: 0, bullets: 4 })
})

test('首个验收链接以编号起题时登记一次，正文链接不增加编号', () => {
  const text = '- [x] [#2997 聊天游标](tmp/acceptance-2997-20261230/acceptance.json)。' +
    '另见 [#2998 联验](tmp/acceptance-2998-20261230/acceptance.json)'
  assert.deepEqual([...ledgerIds(text)], [2997])
  assert.deepEqual(ledgerShape(text), { rows: 0, bullets: 1 })
})

test('正文、非编号标题和不完整登记均不能补号', () => {
  for (const line of [
    '正文 #2931', '示例 - [x] #2931 标题', '- [ ] B16 续 #2858', '- [x] 参考 #2907',
    '- [x] [联验 #2931](tmp/acceptance-2931-20261229/acceptance.json)',
    '- [x] ~~#2931~~ 旧号', '- [?] #2931 标题', '- [x] #29310 标题', '- [x] #2931a 标题',
    '- [x] #2931', '- [x] #2931  ', '- [x] [#2931 标题]', '- [x] [#2931 标题](未闭合',
    '- [x] [#2931 标题](tmp/acceptance-2930-20261229/acceptance.json)',
  ]) {
    assert.equal(ledgerIds(line).size, 0, line)
    assert.deepEqual(ledgerShape(line), { rows: 0, bullets: 0 }, line)
  }
})

test('删掉登记或把编号写错时，其他登记中出现的同号仍然悬空', () => {
  const refs = ledgerRefs('收口清单 #2931\n收口清单 #2907')
  const other = '- [x] #2930 互助，与 #2931 联验\n- [x] #2907 个人行军'
  for (const ledger of [other, other + '\n- [x] #2932 十连末抽']) {
    const ids = ledgerIds(ledger)
    assert.deepEqual(refs.filter(id => !ids.has(id)), [2931])
  }
})

test('保留表格、粗体编号、划掉旧号和引用的跨行与跨列边界', () => {
  const text = '| 759 | 正文 #767 |\n- **#2207 编号段**\n| 12345 | 过长 |\n- **#12345 过长**'
  assert.deepEqual([...ledgerIds(text)], [759, 2207])
  assert.deepEqual(ledgerShape(text), { rows: 1, bullets: 1 })
  const doc = '收口清单 ~~#767~~ **#759**\n收口清单 #2207\n收口清单\n#2931\n收口清单 | #2907\n收口清单 #12345'
  assert.deepEqual(ledgerRefs(doc), [759, 2207])
})
