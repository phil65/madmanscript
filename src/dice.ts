/**
 * Chance without a stream of random numbers, in which one more throw would change all after it: every number comes from
 * who asks for it.
 */

/** Chance by name: the same name in the same thing is always the same number, so each decision needs one of its own. */
export interface Dice {
  between(name: string, from: number, to: number): number
  /** Both included. */
  whole(name: string, from: number, to: number): number
  pick<T>(name: string, list: readonly T[]): T
  /** True for this share of all things, from 0 to 1; without one for half of them. */
  chance(name: string, share?: number): boolean
}

/** From 0 to 1 (not included), always the same for the same words. */
export function chance(...who: (string | number)[]): number {
  let s = 2166136261
  for (const letter of who.join('|')) s = Math.imul(s ^ letter.codePointAt(0)!, 16777619)
  s = Math.imul(s ^ (s >>> 15), 0x2c1b3c6d)
  s = Math.imul(s ^ (s >>> 12), 0x297a2d39)
  return ((s ^ (s >>> 15)) >>> 0) / 4294967296
}
