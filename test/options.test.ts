import { describe, expect, test } from 'bun:test'
import { openFile, type OptionFields, OptionsError } from '../src/index.js'

const LIMITS = { timeout: 2000, most: 10_000 }
const FILE = `export const meta = { about: 'A box' } as const
export const options = {
  floors: { type: 'integer', minimum: 1, maximum: 4, default: 2 },
  walls: { type: 'string', enum: ['brick', 'plaster'], default: 'brick' },
  door: { type: 'string', format: 'color', default: '#7a4a2a' },
} as const
export const size = [1, 2]
export default function box(input, dice, set) { return { input, set, roll: dice.between('a', 0, 1) } }`
const wrong = async (work: Promise<unknown>): Promise<OptionsError> => {
  const error = await work.then(
    () => undefined,
    (reason: unknown) => reason,
  )
  if (error instanceof OptionsError) return error
  throw new Error(`no OptionsError but ${String(error)}`)
}

describe('a file that is opened', () => {
  test('says what it is and what can be set', async () => {
    const file = await openFile(FILE, { ...LIMITS, exports: ['size', 'other'] })
    expect(file.meta).toEqual({ about: 'A box' })
    expect(file.constants).toEqual({ size: [1, 2] })
    expect(Object.keys(file.schema.properties)).toEqual(['floors', 'walls', 'door'])
    expect(file.schema.type).toBe('object')
    expect(file.lineOf('meta')).toBe(1)
  })

  test('needs neither meta nor options', async () => {
    const file = await openFile('export default (n) => n + 1', LIMITS)
    expect([file.meta, file.options, await file.make(4)]).toEqual([undefined, {}, 5])
  })

  test('gets every option, and the same dice for the same seed', async () => {
    const file = await openFile(FILE, LIMITS)
    const made = await file.make('in', { set: { floors: 3 }, seed: 'one' })
    expect(made).toMatchObject({ input: 'in', set: { floors: 3, walls: 'brick', door: '#7a4a2a' } })
    expect(await file.make('in', { set: { floors: 3 }, seed: 'one' })).toEqual(made)
    expect(await file.make('in', { set: { floors: 3 }, seed: 'two' })).not.toEqual(made)
    expect(await file.make('in', { roll: () => 0.5 })).toMatchObject({ roll: 0.5 })
  })

  test('tells all that is set wrong, before it runs', async () => {
    const file = await openFile(FILE, LIMITS)
    const { faults, message } = await wrong(file.make(0, { set: { flors: 1, walls: 'wood' } }))
    expect(faults).toEqual([
      { option: 'flors', message: 'it has no option "flors"; did you mean "floors"?' },
      { option: 'walls', message: 'it takes "brick" or "plaster" for walls, got "wood"; without it, it is "brick"' },
    ])
    expect(message.split('\n')).toHaveLength(2)
  })
})

test('what a file writes with console comes once it is done, and with the error of one that fails', async () => {
  const text = `export default async (n) => { console.log('n', n); if (n > 1) throw new Error('no'); return n }`
  const file = await openFile(text, LIMITS)
  const all: (readonly string[])[] = []
  const log = (lines: readonly string[]) => void all.push(lines)
  await file.make(1, { log })
  await file.start(0, { log }).result
  expect(all).toEqual([['n 1'], ['n 0']])
  await expect(file.make(2, { log })).rejects.toMatchObject({ message: expect.stringContaining('no'), logs: ['n 2'] })
  expect(all).toHaveLength(2)
})

describe('an option', () => {
  test.each([
    ['3', 'must be like {'],
    [
      "{ type: 'number', min: 1, maximum: 2, default: 1 }",
      'no field of a number is called "min"; did you mean "minimum"?',
    ],
    [
      "{ type: 'boolean', minimum: 1, default: true }",
      'no field of a boolean is called "minimum"; there are type, default',
    ],
    ["{ type: 'array', default: [] }", 'type must be "number", "integer", "string" or "boolean", got "array"'],
    ["{ type: 'number', minimum: 1, default: 1 }", 'needs a minimum and a larger maximum, each a number: a slider'],
    [
      "{ type: 'integer', minimum: 0.5, maximum: 2, default: 1 }",
      'needs a minimum and a larger maximum, each a whole number',
    ],
    ["{ type: 'number', minimum: 0, maximum: Infinity, default: 1 }", 'needs a minimum and a larger maximum'],
    [
      "{ type: 'number', minimum: 1, maximum: 2, multipleOf: 0, default: 1 }",
      'multipleOf must be a number above 0, got 0',
    ],
    [
      "{ type: 'number', minimum: 1, maximum: 4, multipleOf: 2, default: 2 }",
      'minimum and maximum must be multiples of 2',
    ],
    ["{ type: 'integer', minimum: 1, maximum: 4, default: 9 }", 'default must be a whole number from 1 to 4, got 9'],
    ["{ type: 'integer', minimum: 1, maximum: 4 }", 'default must be a whole number from 1 to 4, got nothing'],
    ["{ type: 'string', default: 'a' }", 'needs either an enum, the texts one can choose from'],
    ["{ type: 'string', enum: ['a', 'a'], default: 'a' }", 'enum must be 2 to 24 different texts'],
    ["{ type: 'string', format: 'date', default: 'a' }", `format can only be 'color', got "date"`],
    ["{ type: 'string', format: 'color', default: '#abc' }", 'default must be a color as #rrggbb'],
    ["{ type: 'string', enum: ['a'], default: 'a' }", 'enum must be 2 to 24 different texts'],
    [
      "{ type: 'string', enum: ['a', 'b'], format: 'color', default: 'a' }",
      'needs either an enum, the texts one can choose from',
    ],
    [
      "{ type: 'string', anyOf: [{ format: 'color' }, { enum: ['a'] }], default: 'a' }",
      'for texts and colors it needs',
    ],
    ["{ type: 'string', anyOf: [{ enum: [] }, { format: 'color' }], default: 'a' }", 'enum must be 1 to 24'],
    [
      "{ type: 'string', anyOf: [{ enum: ['a'] }, { format: 'color' }], default: 'b' }",
      'default must be "a" or a color as #rrggbb, got "b"',
    ],
    ["{ type: 'boolean', default: true, look: 'dark wood' }", 'look must be a name in the values of a look'],
    ["{ type: 'boolean', default: 1 }", 'default must be true or false, got 1'],
    ["{ type: 'boolean', default: true, title: 3 }", 'title must be a text'],
  ])('%s is wrong, with its line', async (option, message) => {
    const text = `export const options = {\n  floors: ${option},\n}\nexport default () => 1`
    const { faults } = await wrong(openFile(text, LIMITS))
    expect(faults).toEqual([{ option: 'floors', message: expect.stringContaining(message), line: 2 }])
  })
})

describe('fields of the host', () => {
  const optionFields: OptionFields = {
    axis: (axis, { name, option, options }) => {
      if (option.type !== 'number') return 'only a number can have an axis'
      if (axis !== 'width' && axis !== 'height') return 'axis must be "width" or "height"'
      const other = Object.keys(options).find(
        (one) => one !== name && (options[one] as { axis?: unknown }).axis === axis,
      )
      return other && `"${other}" already has axis "${axis}"`
    },
  }
  const fileOf = (options: string) =>
    openFile(`export const options = {\n${options}\n}\nexport default (input, dice, set) => set`, {
      ...LIMITS,
      optionFields,
    })
  const sized = (name: string, more: string) => `${name}: { type: 'number', minimum: 1, maximum: 2, default: 1${more} }`

  test('are there as written, and change nothing else', async () => {
    const file = await fileOf([sized('wide', ", axis: 'width'"), sized('deep', '')].join(',\n'))
    expect(file.options.wide).toHaveProperty('axis', 'width')
    expect(file.schema.properties.wide).toHaveProperty('axis', 'width')
    expect(await file.make(0, { set: { wide: 2 } })).toEqual({ wide: 2, deep: 1 })
  })

  test('are checked by the host, each with its line and beside what else is wrong', async () => {
    const options = [
      sized('wide', ", axis: 'width'"),
      sized('broad', ", axis: 'width'"),
      sized('tall', ", axis: 'up'"),
      "open: { type: 'boolean', default: true, axis: 'depth' }",
      // Wrong in itself, so it doesn't count as one that has this axis.
      "high: { type: 'number', default: 1, axis: 'height' }",
      sized('top', ", axis: 'height'"),
    ]
    const { faults } = await wrong(fileOf(options.join(',\n')))
    expect(faults.map(({ option, message, line }) => [option, line, message])).toEqual([
      ['wide', 2, 'option "wide": "broad" already has axis "width"'],
      ['broad', 3, 'option "broad": "wide" already has axis "width"'],
      ['tall', 4, 'option "tall": axis must be "width" or "height"'],
      ['open', 5, 'option "open": only a number can have an axis'],
      ['high', 6, expect.stringContaining('needs a minimum and a larger maximum')],
    ])
  })

  test('are unknown without the host, and named with it', async () => {
    const text = (field: string) => `export const options = { ${sized('wide', field)} }\nexport default () => 0`
    expect((await wrong(openFile(text(", axis: 'width'"), LIMITS))).message).toContain('is called "axis"')
    expect((await wrong(openFile(text(", axs: 'width'"), { ...LIMITS, optionFields }))).message).toContain(
      'did you mean "axis"?',
    )
  })
})
