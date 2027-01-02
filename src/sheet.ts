/** The dimensions after rotation, in pixels. */
export interface Size {
  width: number
  height: number
}

export interface SheetOptions {
  columns?: number
  labels?: readonly string[] | false
  gap?: number
  /** The number of the picture to feature, counting from one. */
  large?: number
  crop?: boolean
  background?: string
  title?: string
  for?: keyof typeof frames
  longest?: number
}

interface Box extends Size {
  x: number
  y: number
}

export interface Caption extends Box {
  text: string
  font: number
}

export interface Cell extends Box {
  /** Position in the original list, counting from zero even on later sheets. */
  index: number
  /** Rectangle to take from the source. */
  source: Box
  label?: Caption
}

export interface SheetPlan extends Size {
  background: string
  ink: string
  title?: Caption
  cells: Cell[]
}

/**
 * Checked on 2027-01-02. Count partial patches on both axes.
 * https://platform.claude.com/docs/en/build-with-claude/vision
 * https://developers.openai.com/api/docs/guides/images-vision
 * https://ai.google.dev/gemini-api/docs/image-understanding
 *
 * Claude accepts 10 million base64 bytes, five million on Bedrock. Above 20 images keep every
 * side within 3000 pixels. Use that ceiling even for recent GPT original and auto, which
 * preserve dimensions up to 65535 but reject more than 30000 patches. Gemini gives a cost
 * of 258 tokens per tile without a pixel limit. We allow three tiles each way.
 */
const frames = {
  'claude-older': { side: 1568, unit: 28, count: 1568 },
  claude: { side: 2576, unit: 28, count: 4784 },
  gpt: { side: 2048, unit: 32, count: 2500 },
  'gpt-original': { side: 3000, unit: 32, count: 30000 },
  gemini: { side: 2304, unit: 768, count: 9 },
}
const LINE = 30
const TITLE = 42
const MIN_WIDTH = 180
const MIN_HEIGHT = 132
const keys = ['columns', 'labels', 'gap', 'large', 'crop', 'background', 'title', 'for', 'longest']

function settings(pictures: readonly Size[], options: SheetOptions) {
  if (!Array.isArray(pictures) || !pictures.length || pictures.length > 256)
    throw Error('give sheet a list of 1 to 256 pictures')
  for (const [i, size] of pictures.entries())
    if (![size?.width, size?.height].every((n) => Number.isSafeInteger(n) && n > 0))
      throw Error(`give picture ${i + 1} a positive whole width and height`)
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw Error('give sheet an object of options such as { columns: 2 }')
  for (const key of Object.keys(options))
    if (!keys.includes(key)) throw Error(`unknown sheet option "${key}", use ${keys.join(', ')}`)
  const {
    columns,
    large,
    labels,
    gap = 10,
    title = '',
    background = '#f6f5f2',
    crop = false,
    for: model = 'claude-older',
  } = options
  if (typeof model !== 'string' || !Object.hasOwn(frames, model))
    throw Error(`set for to one of ${Object.keys(frames).join(', ')}`)
  const frame = frames[model]
  const { longest = frame.side } = options
  const whole = (name: string, value: number, min: number, max: number) => {
    if (!Number.isInteger(value) || value < min || value > max)
      throw Error(`set ${name} to a whole number from ${min} to ${max}`)
  }
  whole('longest', longest, 256, 3000)
  whole('gap', gap, 0, 40)
  if (columns !== undefined) whole('columns', columns, 1, 256)
  if (large !== undefined) whole('large', large, 1, pictures.length)
  if (
    labels !== undefined &&
    labels !== false &&
    (!Array.isArray(labels) || labels.length !== pictures.length || labels.some((t) => typeof t !== 'string'))
  )
    throw Error('give labels one text for each picture, or write labels: false')
  if (typeof title !== 'string') throw Error("give title a text such as 'First views'")
  if (typeof crop !== 'boolean') throw Error('set crop to true or false')
  if (typeof background !== 'string' || !/^#[\da-f]{6}$/i.test(background))
    throw Error("write a background such as '#ffffff'")
  const channel = (i: number) => {
    const value = parseInt(background.slice(i, i + 2), 16) / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  }
  const light = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5)
  return {
    columns,
    large,
    labels,
    gap,
    title,
    background,
    crop,
    ink: light > 0.18 ? '#101010' : '#ffffff',
    line: labels === false ? 0 : LINE,
    head: title ? TITLE : 0,
    ...frame,
    side: Math.min(longest, frame.side),
  }
}

type Settings = ReturnType<typeof settings>
const center = (size: number, inside: number) => Math.floor((inside - size) / 2)

/** The source and destination rectangles are final. Neither painter has to choose a scale. */
function place(size: Size, index: number, box: Box, { crop, labels }: Settings): Cell {
  const scale = Math.min(1, (crop ? Math.max : Math.min)(box.width / size.width, box.height / size.height))
  const width = Math.min(box.width, Math.max(1, Math.round(size.width * scale)))
  const height = Math.min(box.height, Math.max(1, Math.round(size.height * scale)))
  const w = crop ? Math.min(size.width, Math.round(width / scale)) : size.width
  const h = crop ? Math.min(size.height, Math.round(height / scale)) : size.height
  const source = { x: center(w, size.width), y: center(h, size.height), width: w, height: h }
  const text = labels === false ? '' : (labels?.[index] ?? String(index + 1))
  const label = { text, x: box.x, y: box.y + box.height, width: box.width, height: LINE, font: 17 }
  return {
    index,
    source,
    x: box.x + center(width, box.width),
    y: box.y + center(height, box.height),
    width,
    height,
    ...(text && { label }),
  }
}

interface Layout {
  boxes: Box[]
  width: number
  height: number
}

/** Try every possible width in patches. An extra partial patch costs as much as a full one. */
function grids(sizes: readonly Size[], feature: number, s: Settings, offer: (layout: Layout) => void) {
  const { side, gap, line, head, columns, unit, count } = s
  const n = sizes.length
  const maxWidth = Math.max(...sizes.map((p) => p.width), MIN_WIDTH)
  const maxHeight = Math.max(...sizes.map((p) => p.height), MIN_HEIGHT)
  for (let across = columns ? Math.min(n, columns) : 1; across <= n; across++) {
    if (across > 1 && across * (MIN_WIDTH + gap) + gap > side) break
    // A featured picture spans two rows and two columns. Fill the other spaces in reading order.
    const span = feature < 0 || n === 1 ? 1 : 2
    const wide = Math.min(across, span)
    let at = 0
    const positions: { col: number; row: number; big: boolean }[] = []
    let down = 0
    for (let i = 0; i < n; i++) {
      const big = i === feature
      if (big && (at % across) + wide > across) at += across - (at % across)
      const first = positions[feature]
      if (first && Math.floor(at / across) === first.row + 1 && at % across === first.col) at += wide
      positions.push({ col: at % across, row: Math.floor(at / across), big })
      down = Math.max(down, Math.floor(at / across) + (big ? span : 1))
      at += big ? wide : 1
    }
    for (let patches = 1; patches <= Math.ceil(side / unit); patches++) {
      const width = Math.min(side, patches * unit)
      const height = Math.min(side, Math.floor(count / patches) * unit)
      const w = Math.min(maxWidth, Math.floor((width - gap) / across) - gap)
      const h = Math.min(maxHeight, Math.floor((height - head - gap) / down) - line - gap)
      if (w < Math.min(MIN_WIDTH, side - gap * 2) || h < 1 || (n > 1 && (w < MIN_WIDTH || h < MIN_HEIGHT))) continue
      offer({
        width: across * (w + gap) + gap,
        height: head + down * (h + line + gap) + gap,
        boxes: positions.map(({ col, row, big }) => ({
          x: gap + col * (w + gap),
          y: gap + head + row * (h + line + gap),
          width: big ? wide * (w + gap) - gap : w,
          height: big ? span * (h + line + gap) - line - gap : h,
        })),
      })
    }
    if (columns) break
  }
}

/** Give each row the same height. A portrait then leaves more width for its neighbours.
 * For a fixed frame, larger heights can only require more rows. */
function rows(sizes: readonly Size[], s: Settings, offer: (layout: Layout) => void) {
  const { gap, head, line, unit, side, count } = s
  const layout = (h: number, across: number, down: number): Layout | undefined => {
    const boxes: Box[] = []
    let width = 0,
      x = gap,
      y = gap + head,
      start = 0
    const finish = () => {
      const offset = center(x, across)
      for (let i = start; i < boxes.length; i++) boxes[i]!.x += offset
      start = boxes.length
      width = Math.max(width, x)
    }
    for (const size of sizes) {
      const w = Math.max(MIN_WIDTH, Math.round(size.width * Math.min(1, h / size.height)))
      if (w + gap * 2 > across) return
      if (x + w + gap > across) {
        finish()
        x = gap
        y += h + line + gap
      }
      if (y + h + line + gap > down) return
      boxes.push({ x, y, width: w, height: h })
      x += w + gap
    }
    finish()
    const height = y + h + line + gap
    for (const box of boxes) box.x -= center(width, across)
    return { width, height, boxes }
  }
  let low = MIN_HEIGHT
  const tallest = Math.max(...sizes.map((p) => p.height), MIN_HEIGHT)
  for (let patches = 1; patches <= Math.ceil(side / unit); patches++) {
    const across = Math.min(side, patches * unit)
    const down = Math.min(side, Math.floor(count / patches) * unit)
    let high = Math.min(down, tallest)
    while (low <= high) {
      const mid = Math.floor((low + high) / 2)
      const result = layout(mid, across, down)
      if (result) {
        offer(result)
        low = mid + 1
      } else high = mid - 1
    }
  }
}

/** Drop unused height above and below a row. Leave the captions on one baseline. */
function compact(cells: Cell[], boxes: Box[], s: Settings) {
  let y = s.gap + s.head
  for (let i = 0; i < cells.length;) {
    let end = i + 1
    let height = cells[i]!.height
    while (end < cells.length && boxes[end]!.y === boxes[i]!.y) {
      height = Math.max(height, cells[end]!.height)
      end++
    }
    for (; i < end; i++) {
      const cell = cells[i]!
      cell.y = y + center(cell.height, height)
      if (cell.label) cell.label.y = y + height
    }
    y += height + s.line + s.gap
  }
  return y
}

/** Plan at delivery size. Split a page in two when its cells would be too small. */
export function planSheet(pictures: readonly Size[], options: SheetOptions = {}): SheetPlan[] {
  const s = settings(pictures, options)
  const { gap, background, ink, title, large } = s
  function page(start: number, end: number): SheetPlan[] {
    const sizes = pictures.slice(start, end)
    const feature = large && large > start && large <= end ? large - start - 1 : -1
    let best: SheetPlan | undefined
    let score = 0
    const offer = ({ width, height, boxes }: Layout) => {
      const cells = boxes.map((box, i) => place(sizes[i]!, start + i, box, s))
      // Sum linear sizes so that a single landscape cannot win by squeezing out the portraits.
      let value = 0
      for (const [i, cell] of cells.entries()) value += Math.sqrt(cell.width * cell.height) * (i === feature ? 2 : 1)
      if (value < score) return
      if (feature < 0) height = compact(cells, boxes, s)
      if (value === score && best && best.width * best.height <= width * height) return
      score = value
      best = {
        width,
        height,
        cells,
        background,
        ink,
        ...(title && { title: { text: title, x: gap, y: gap, width: width - gap * 2, height: TITLE, font: 23 } }),
      }
    }
    grids(sizes, feature, s, offer)
    if (!s.columns && !s.crop && feature < 0 && sizes.length > 1) rows(sizes, s, offer)
    if (best) return [best]
    const middle = start + Math.floor(sizes.length / 2)
    return [...page(start, middle), ...page(middle, end)]
  }
  return page(0, pictures.length)
}
