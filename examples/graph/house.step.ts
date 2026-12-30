export const meta = { about: 'A house for a plot: tries many floor plans and keeps the best of each floor' } as const

export const options = {
  tries: { type: 'integer', minimum: 10, maximum: 5000, default: 200, description: 'Floor plans tried for each floor' },
} as const

/** Not where it stands: a house that only moves isn't made again. */
export const input = {
  plot: {
    type: 'object',
    properties: {
      width: { type: 'number', minimum: 6, maximum: 14 },
      depth: { type: 'number', minimum: 5, maximum: 10 },
      floors: { type: 'integer', minimum: 1, maximum: 3 },
    },
  },
} as const

export const gives = { house: { kind: 'house' } } as const

/** The rooms of a floor and how much of it each would like to have. */
const WISHES = [
  { hall: 1, kitchen: 2, living: 4, bath: 1 },
  { hall: 1, bedroom: 3, study: 2, bath: 1 },
  { hall: 1, attic: 4 },
]

export default function house({ plot }, dice, set) {
  const { width, depth, floors } = plot
  // One number of the dice, and from there on its own: this rolls some ten thousand times.
  let state = dice.whole('start', 1, 2 ** 31 - 2)
  const roll = () => (state = (state * 48271) % 2147483647) / 2147483647

  /** Cuts a space in two, again and again, until each room has its own. */
  const cut = (names, wishes, x, y, w, d, rooms) => {
    if (names.length === 1) {
      rooms.push({ use: names[0], x, y, width: w, depth: d })
      return rooms
    }
    const at = 1 + Math.floor(roll() * (names.length - 1))
    const [first, second] = [names.slice(0, at), names.slice(at)]
    const sum = (some) => some.reduce((all, name) => all + wishes[name], 0)
    const share = (sum(first) / sum(names)) * (0.75 + roll() * 0.5)
    if (roll() < w / (w + d)) {
      cut(first, wishes, x, y, w * share, d, rooms)
      return cut(second, wishes, x + w * share, y, w * (1 - share), d, rooms)
    }
    cut(first, wishes, x, y, w, d * share, rooms)
    return cut(second, wishes, x, y + d * share, w, d * (1 - share), rooms)
  }
  /** Less is better: long narrow rooms, too small ones, a hall that isn't at the front, rooms without a window. */
  const faults = (rooms) => {
    let all = 0
    for (const { use, x, y, width: w, depth: d } of rooms) {
      all += Math.max(w / d, d / w) - 1 + Math.max(0, 5 - w * d)
      const front = y + d > depth - 0.01
      if (use === 'hall' && !front) all += 5
      if (!front && y > 0.01 && x > 0.01 && x + w < width - 0.01) all += 5
    }
    return all
  }
  const plans = WISHES.slice(0, floors).map((wishes) => {
    let best = { rooms: [], faults: Infinity }
    for (let i = 0; i < set.tries; i++) {
      const names = Object.keys(wishes).sort(() => roll() - 0.5)
      const rooms = cut(names, wishes, 0, 0, width, depth, [])
      const own = faults(rooms)
      if (own < best.faults) best = { rooms, faults: own }
    }
    return best.rooms
  })
  return {
    house: {
      width,
      depth,
      floors: plans,
      roof: dice.between('roof', 2, 3.5),
      wall: dice.pick('wall', ['#f1e4cc', '#e8c9a0', '#dfe3da', '#e6b8a2', '#f4efe6']),
      tiles: dice.pick('tiles', ['#a8553a', '#8f4a3b', '#6b6f78', '#b5673f']),
    },
  }
}
