/** 全用未取整的 CSS 像素。多行动作栏的中心距既会误杀上下行，也会漏过同排边缘交叠。 */
export function actionBarFailures({ canvas, buttons }) {
  const failures = []
  const visible = buttons.filter(button => button.active)
  if (!visible.length) failures.push('未采到激活的动作按钮')
  const checked = []
  for (const { name, point, bounds } of visible) {
    if (!bounds || point?.length !== 2 || ![...point, bounds.left, bounds.right, bounds.top, bounds.bottom].every(Number.isFinite)
        || bounds.left >= bounds.right || bounds.top >= bounds.bottom) {
      failures.push(name + ' 激活但缺少有效的触摸矩形')
      continue
    }
    const [x, y] = point
    if (!(x >= canvas.left + 4 && x <= canvas.left + canvas.width - 4
        && y >= canvas.top + 4 && y <= canvas.top + canvas.height - 4)) {
      failures.push(name + ' 的中心落在画布外或贴边')
    }
    for (const previous of checked) {
      const other = previous.bounds
      const dx = Math.min(other.right, bounds.right) - Math.max(other.left, bounds.left)
      const dy = Math.min(other.bottom, bounds.bottom) - Math.max(other.top, bounds.top)
      if (dx > 0 && dy > 0) failures.push(previous.name + ' 与 ' + name + ' 触摸矩形交叠 ' + dx + '×' + dy + ' CSS px')
    }
    checked.push({ name, bounds })
  }
  return failures
}
