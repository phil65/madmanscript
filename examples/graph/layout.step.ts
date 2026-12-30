export const meta = { about: 'A street with plots on both sides' } as const

export const options = {
  bend: { type: 'number', minimum: 0, maximum: 12, default: 7, description: 'How far the street swings, in metres' },
} as const

export const input = {
  plots: { type: 'integer', minimum: 2, maximum: 200 },
  /** What somebody wants to be different, by the id of the plot. */
  changes: {
    type: 'array',
    default: [],
    items: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        floors: { type: 'integer', minimum: 1, maximum: 3, optional: true },
        empty: { type: 'boolean', default: false },
      },
    },
  },
} as const

export const gives = {
  length: { type: 'number', minimum: 0, description: 'Of the street, in metres' },
  bend: { type: 'number' },
  plots: {
    type: 'array',
    items: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        x: { type: 'number' },
        y: { type: 'number' },
        width: { type: 'number', minimum: 7, maximum: 12 },
        depth: { type: 'number', minimum: 6, maximum: 9 },
        floors: { type: 'integer', minimum: 1, maximum: 3 },
      },
    },
  },
} as const

const round = (n: number) => Math.round(n * 10) / 10

export default function layout({ plots: count, changes }, dice, set) {
  const plots = []
  const length = Math.ceil(count / 2) * 17 + 6
  for (let i = 0; i < count; i++) {
    const id = `${i % 2 ? 'south' : 'north'}-${(i >> 1) + 1}`
    const change = changes.find((one) => one.id === id)
    if (change?.empty) continue
    const width = round(dice.between(`${id} width`, 7, 12))
    const depth = round(dice.between(`${id} depth`, 6, 9))
    const x = 6 + (i >> 1) * 17 + dice.between(`${id} along`, 0, 3)
    const street = set.bend * Math.sin((x / length) * Math.PI * 2)
    const gap = 5 + dice.between(`${id} back`, 0, 2)
    plots.push({
      id,
      x: round(x),
      y: round(i % 2 ? street + gap : street - gap - depth),
      width,
      depth,
      floors: change?.floors ?? dice.pick(`${id} floors`, [1, 2, 2, 3]),
    })
  }
  return { length, bend: set.bend, plots }
}
