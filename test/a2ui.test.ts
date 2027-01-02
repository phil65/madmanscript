import { describe, expect, test } from 'bun:test'
import { answerIn, surfaceOf } from '../src/a2ui.js'
import { answerFor, askSchemaOf, type Fields } from '../src/fields.js'
import type { View } from '../src/run.js'

const FIELDS: Fields = {
  city: { type: 'string', title: 'City', description: 'Where it goes' },
  mood: { type: 'string', enum: ['lazy', 'active'], default: 'lazy' },
  likes: { type: 'array', items: { type: 'string', enum: ['sun', 'rain'] } },
  people: { type: 'integer', minimum: 1, maximum: 8, default: 2 },
  budget: { type: 'number', optional: true },
  day: { type: 'string', format: 'date' },
  dog: { type: 'boolean' },
}
const ask = (fields: Fields, view?: View) =>
  surfaceOf({ type: 'ask', id: '4', message: 'Where?', fields, schema: askSchemaOf(fields), ...(view && { view }) })

describe('a question as a surface', () => {
  test('is a form with an input for each field', () => {
    const [message] = ask(FIELDS)
    const { surfaceId, components, dataModel } = (message as Extract<typeof message, { createSurface: unknown }>)
      .createSurface
    expect(surfaceId).toBe('4')
    expect(components.filter(({ id }) => String(id).startsWith('field-')).map(({ component }) => component)).toEqual([
      'TextField',
      'ChoicePicker',
      'ChoicePicker',
      'Slider',
      'TextField',
      'DateTimeInput',
      'CheckBox',
    ])
    expect(dataModel).toEqual({ city: '', mood: ['lazy'], likes: [], people: 2, budget: '', day: '', dog: false })
    const ids = new Set(components.map(({ id }) => id))
    expect(ids.size).toBe(components.length)
    expect((components[0]!.children as string[]).every((id) => ids.has(id))).toBe(true)
  })

  test('comes back as an answer that fits', () => {
    const context = {
      city: 'Kiel',
      mood: ['active'],
      likes: ['sun'],
      people: 3,
      budget: '',
      day: '2026-12-30',
      dog: true,
    }
    expect(answerFor(FIELDS, answerIn(FIELDS, context))).toEqual({
      answer: { city: 'Kiel', mood: 'active', likes: ['sun'], people: 3, day: '2026-12-30', dog: true },
      faults: [],
    })
    expect(answerIn(FIELDS, { budget: '12.5' })).toEqual({ budget: 12.5 })
    expect(answerFor(FIELDS, answerIn(FIELDS, { ...context, budget: 'much' })).faults).toEqual([
      { field: 'budget', message: 'budget must be a number, got "much"' },
    ])
  })

  test('leaves blank numeric answers missing and keeps explicit zeroes', () => {
    const fields: Fields = {
      count: { type: 'integer' },
      price: { type: 'number', optional: true },
      note: { type: 'string' },
    }
    const blank = answerIn(fields, { count: '   ', price: ' \t ', note: ' ' })
    expect(answerFor(fields, blank)).toEqual({
      answer: { note: ' ' },
      faults: [{ field: 'count', message: 'count is missing' }],
    })
    expect(answerIn(fields, { count: ' 0 ', price: '0' })).toEqual({ count: 0, price: 0 })
  })

  test('only converts fields declared on the form', () => {
    const fields: Fields = Object.create({ count: { type: 'integer' } })
    expect(answerIn(fields, { count: '7' })).toEqual({ count: '7' })
  })

  test("may be the program's own", () => {
    const view = [{ id: 'root', component: 'Text', text: 'mine' }]
    expect(ask({}, view)).toMatchObject([{ createSurface: { components: view } }])
  })
})

test('what is shown is bound to its data, and an update changes only these', () => {
  const views = new Map()
  const view = [{ id: 'root', component: 'Text', text: { '@path': '/done' } }]
  expect(surfaceOf({ type: 'show', id: 's', data: { done: 1 }, view }, views)).toMatchObject([
    { createSurface: { components: view, dataModel: { done: 1 } } },
  ])
  expect(surfaceOf({ type: 'show', id: 's', data: { done: 2 }, update: true }, views)).toEqual([
    { version: '1.0', updateDataModel: { surfaceId: 's', path: '/', value: { done: 2 } } },
  ])
  expect(surfaceOf({ type: 'show', id: 't', data: 'text' }, views)).toMatchObject([
    { createSurface: { dataModel: { text: 'text' } } },
  ])
})
