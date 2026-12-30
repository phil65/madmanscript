export const meta = { about: 'Draws all houses of a street as one picture' } as const

export const options = {
  season: { type: 'string', enum: ['summer', 'autumn', 'winter'], default: 'summer' },
  trees: { type: 'integer', minimum: 0, maximum: 80, default: 30 },
} as const

export const input = {
  length: { type: 'number', minimum: 1 },
  bend: { type: 'number' },
  plots: {
    type: 'array',
    items: { type: 'object', properties: { id: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' } } },
  },
  houses: { type: 'array', items: { kind: 'house' } },
} as const

export const gives = {
  svg: { type: 'string' },
  about: { type: 'string' },
} as const

const SEASONS = {
  summer: { ground: '#b9cf8f', street: '#d9cdb4', leaves: ['#6f9a4e', '#7fa957', '#5d8745'] },
  autumn: { ground: '#cfc08a', street: '#d3c4a8', leaves: ['#c9822f', '#b85c2e', '#d9a441'] },
  winter: { ground: '#eef2f5', street: '#d5d9dc', leaves: ['#8fa39a', '#9fb1aa', '#7f958c'] },
}
const STOREY = 3

/** Seen from above and from the side: x goes down to the right, y down to the left. */
const at = (x, y, z = 0) => `${((x - y) * 0.866).toFixed(2)},${((x + y) * 0.5 - z).toFixed(2)}`
const area = (points, fill, more = '') => `<polygon points="${points.join(' ')}" fill="${fill}"${more}/>`
const shade = (color, by) =>
  `#${[1, 3, 5]
    .map((i) =>
      Math.round(parseInt(color.slice(i, i + 2), 16) * by)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`

function drawHouse({ x, y }, { width: w, depth: d, floors, roof, wall, tiles }, winter) {
  const top = floors.length * STOREY
  const [side, line] = [shade(wall, 0.82), ' stroke="#000" stroke-opacity=".2" stroke-width=".08"']
  const color = winter ? '#f7fafc' : tiles
  const out = 0.5
  const ridge = [at(x - out, y + d / 2, top + roof), at(x + w + out, y + d / 2, top + roof)]
  const low = top - (out * roof) / (d / 2)
  const parts = [
    area(
      [at(x, y + d), at(x + w, y + d), at(x + w + 2, y + d + 2), at(x + 2, y + d + 2)],
      '#000',
      ' fill-opacity=".08"',
    ),
    area([...ridge, at(x + w + out, y - out, low), at(x - out, y - out, low)], shade(color, 0.7), line),
    area([at(x, y + d), at(x + w, y + d), at(x + w, y + d, top), at(x, y + d, top)], wall, line),
    area(
      [at(x + w, y), at(x + w, y + d), at(x + w, y + d, top), at(x + w, y + d / 2, top + roof), at(x + w, y, top)],
      side,
      line,
    ),
  ]
  floors.forEach((rooms, i) => {
    const [low, high] = [i * STOREY + 0.8, i * STOREY + 2]
    for (const room of rooms) {
      const [cx, cy] = [x + room.x + room.width / 2, y + room.y + room.depth / 2]
      const glass = room.use === 'bath' ? '#cfe3ea' : '#7fa3b5'
      if (room.y + room.depth > d - 0.01) {
        const door = i === 0 && room.use === 'hall'
        const [half, from] = [Math.min(0.6, room.width / 3), door ? 0 : low]
        const face = [
          at(cx - half, y + d, from),
          at(cx + half, y + d, from),
          at(cx + half, y + d, high),
          at(cx - half, y + d, high),
        ]
        parts.push(area(face, door ? '#7a4a2a' : glass, line))
      }
      if (room.x + room.width > w - 0.01) {
        const half = Math.min(0.6, room.depth / 3)
        const face = [
          at(x + w, cy - half, low),
          at(x + w, cy + half, low),
          at(x + w, cy + half, high),
          at(x + w, cy - half, high),
        ]
        parts.push(area(face, shade(glass, 0.85), line))
      }
    }
  })
  parts.push(area([...ridge, at(x + w + out, y + d + out, low), at(x - out, y + d + out, low)], color, line))
  return `<g>${parts.join('')}</g>`
}

function drawTree(x, y, size, color) {
  const [cx, cy] = at(x, y, size * 1.3).split(',')
  const foot = at(x, y).split(',')
  return `<path d="M${foot} L${cx},${cy}" stroke="#7b5b3f" stroke-width=".4"/><circle cx="${cx}" cy="${cy}" r="${size.toFixed(2)}" fill="${color}"/><circle cx="${(cx - size * 0.25).toFixed(2)}" cy="${(cy - size * 0.3).toFixed(2)}" r="${(size * 0.6).toFixed(2)}" fill="#fff" opacity=".14"/>`
}

export default function village({ length, bend, plots, houses }, dice, set) {
  const { ground, street, leaves } = SEASONS[set.season]
  const middle = (x) => bend * Math.sin((x / length) * Math.PI * 2)
  const things = plots.map((plot, i) => ({
    far: plot.x + plot.y + (houses[i].width + houses[i].depth) / 2,
    drawn: drawHouse(plot, houses[i], set.season === 'winter'),
  }))
  for (let i = 0; i < set.trees; i++) {
    const x = dice.between(`tree ${i} x`, 0, length)
    const side = dice.pick(`tree ${i} side`, [-1, 1])
    const y = middle(x) + side * dice.between(`tree ${i} y`, 18, 27)
    const size = dice.between(`tree ${i} size`, 1.2, 2.6)
    things.push({ far: x + y, drawn: drawTree(x, y, size, dice.pick(`tree ${i} color`, leaves)) })
  }
  things.sort((a, b) => a.far - b.far)

  const steps = Array.from({ length: 41 }, (_, i) => (i / 40) * length)
  const edge = (by) => steps.map((x) => at(x, middle(x) + by))
  const reach = 32
  const [left, right] = [-reach * 0.866 - 2, (length + reach) * 0.866 + 2]
  const [top, bottom] = [-reach / 2 - 14, (length + reach) / 2 + 3]
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${[left, top, right - left, bottom - top].map((n) => n.toFixed(1)).join(' ')}">`,
    area([at(0, -reach), at(length, -reach), at(length, reach), at(0, reach)], ground),
    area([...edge(-2.5), ...edge(2.5).reverse()], street),
    ...things.map(({ drawn }) => drawn),
    '</svg>',
  ].join('')
  const rooms = houses.reduce((all, { floors }) => all + floors.flat().length, 0)
  return { svg, about: `${houses.length} houses with ${rooms} rooms along ${length} m of street` }
}
