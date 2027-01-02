import { test, expect } from 'bun:test'
import { planSheet, type SheetOptions, type Size } from '../src/pictures.js'

interface Box extends Size {
  x: number
  y: number
}
function verify(items: Size[], options: SheetOptions, side: number, unit: number, count: number) {
  const plans = planSheet(items, options)
  let at = 0
  for (const plan of plans) {
    if (
      Math.max(plan.width, plan.height) > Math.min(side, options.longest ?? side) ||
      Math.ceil(plan.width / unit) * Math.ceil(plan.height / unit) > count
    )
      throw Error('over the budget')
    const boxes: Box[] = []
    function add(box: Box) {
      const { x, y, width, height } = box
      if (
        ![x, y, width, height].every(Number.isInteger) ||
        width < 1 ||
        height < 1 ||
        x < 0 ||
        y < 0 ||
        x + width > plan.width ||
        y + height > plan.height
      )
        throw Error('outside the sheet')
      for (const b of boxes)
        if (b.x < x + width && b.y < y + height && x < b.x + b.width && y < b.y + b.height) throw Error('overlap')
      boxes.push(box)
    }
    if (plan.title) add(plan.title)
    for (const cell of plan.cells) {
      const { source, width, height, index, label } = cell
      const size = items[at++]!
      if (
        index !== at - 1 ||
        width > source.width ||
        height > source.height ||
        source.x < 0 ||
        source.y < 0 ||
        source.width + source.x > size.width ||
        source.height + source.y > size.height
      )
        throw Error('wrong source or size')
      add(cell)
      if (
        options.labels === false
          ? label
          : !label || label.font < 12 || label.text !== (options.labels?.[index] ?? String(at))
      )
        throw Error('wrong label')
      if (label) add(label)
    }
  }
  expect(at).toBe(items.length)
}

const wide = { width: 2400, height: 1200 }
const tall = { width: 800, height: 1400 }
const square = { width: 2400, height: 2400 }
const shapes = [
  wide,
  tall,
  { width: 44000, height: 13 },
  { width: 1, height: 40000 },
  square,
  { width: 40, height: 30 },
]
for (const [model, side, unit, count] of [
  [undefined, 1568, 28, 1568],
  ['claude-older', 1568, 28, 1568],
  ['claude', 2576, 28, 4784],
  ['gpt', 2048, 32, 2500],
  ['gpt-original', 3000, 32, 30000],
  ['gemini', 2304, 768, 9],
] as const)
  test(`one to thirty pictures for ${model ?? 'any model'}`, () => {
    for (let n = 1; n <= 30; n++) {
      const items = Array.from({ length: n }, (_, i) => shapes[i % shapes.length]!)
      const forModel = { for: model }
      verify(Array(n).fill(wide), forModel, side, unit, count)
      verify(items, forModel, side, unit, count)
      verify(
        items,
        { ...forModel, large: Math.ceil(n / 2), gap: 0, title: 'Mixed', labels: items.map((_, i) => 'Number ' + i) },
        side,
        unit,
        count,
      )
      verify(
        items,
        { ...forModel, columns: 3, crop: true, labels: false, gap: 12, background: '#021130', longest: 640 },
        side,
        unit,
        count,
      )
    }
  }, 15000)

test('cropping uses only the middle and a featured cell has more room', () => {
  const featured = planSheet([square, square, square], { large: 1 })[0]!
  expect(featured.cells[0]!.width).toBeGreaterThan(featured.cells[1]!.width)
  const plan = planSheet([wide, tall], { columns: 2, crop: true, background: '#101010' })[0]!
  expect(plan.cells.some(({ source }) => source.x > 0 || source.y > 0)).toBe(true)
  expect(plan.ink).toBe('#ffffff')
  expect(plan.cells[0]!.y).toEqual(plan.cells[1]!.y)
  expect(planSheet(Array(30).fill(square), { longest: 512 }).length).toBeGreaterThan(1)
})
test('a picture can be so small it must stay that size', () => {
  expect(planSheet([{ width: 2, height: 2 }])[0]!.cells[0]).toMatchObject({ width: 2, height: 2 })
})
test('wrong options say what to write', () => {
  for (const options of [
    { columns: 0 },
    { large: 2 },
    { labels: [] },
    { gap: 80 },
    { longest: 3 },
    { background: 'red' },
    { crop: 'yes' },
    { title: 23 },
    { for: 'a' },
    { column: 2 },
  ]) {
    expect(() => planSheet([wide], options as SheetOptions)).toThrow(Object.keys(options)[0]!)
  }
})
