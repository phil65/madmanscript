import type { HostOptions } from '../../src/graph.js'

/** The same for the thread of the tests and for their workers. */
export const HOST: HostOptions = {
  functions: {
    twice: (n: number) => n * 2,
    hang: () => {
      while (true);
    },
  },
  kinds: { even: (value) => (Number(value) % 2 ? [`${String(value)} is odd`] : []) },
}
