import type { HostOptions } from '../../src/graph.js'

interface House {
  width: number
  depth: number
  floors: { width: number; depth: number }[][]
}
/** What a schema can't say: the rooms of each floor fill the house. The same for this thread and the workers. */
export const HOST: HostOptions = {
  kinds: {
    house: (value) => {
      const { width, depth, floors } = value as House
      if (!Array.isArray(floors) || !floors.length) return ['it has no floors']
      return floors.flatMap((rooms, i) => {
        const area = rooms.reduce((all, room) => all + room.width * room.depth, 0)
        return Math.abs(area - width * depth) < 1e-6 ? [] : [`the rooms of floor ${i} don't fill it`]
      })
    },
  },
}
