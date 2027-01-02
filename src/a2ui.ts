/**
 * What a run shows and asks as A2UI (https://a2ui.org, v1.0), for a host that can draw that (a trial, not in the package). Every
 * question gets a form, also when the program brought no surface of its own. It is only data: nothing here draws.
 */
import type { Field, Fields } from './fields.js'
import type { RunEvent, View } from './run.js'

type Shown = Extract<RunEvent, { type: 'show' | 'ask' }>
type Component = Readonly<Record<string, unknown>>
/** A message to the renderer. */
export type SurfaceMessage =
  | {
      version: '1.0'
      createSurface: {
        surfaceId: string
        catalogId: string
        components: View
        dataModel: Record<string, unknown>
      }
    }
  | { version: '1.0'; updateDataModel: { surfaceId: string; path: string; value: unknown } }

const BASIC = 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json'
const at = (name: string) => ({ '@path': `/${name.replaceAll('~', '~0').replaceAll('/', '~1')}` })

/** A slider always stands somewhere: only for what has a value already. */
const isSlider = (field: Field) =>
  (field.type === 'number' || field.type === 'integer') &&
  field.minimum !== undefined &&
  field.maximum !== undefined &&
  field.default !== undefined

function inputFor(name: string, field: Field): Component {
  const title = field.title ?? name
  const label = `${title}${field.optional ? ' (optional)' : ''}`
  const own = { id: `field-${name}`, label, value: at(name) }
  if (field.type === 'boolean') return { ...own, component: 'CheckBox' }
  const choices = field.type === 'array' ? field.items.enum : 'enum' in field ? field.enum : undefined
  if (choices) {
    const variant = field.type === 'array' ? 'multipleSelection' : 'mutuallyExclusive'
    return { ...own, component: 'ChoicePicker', variant, options: choices.map((value) => ({ label: value, value })) }
  }
  if (isSlider(field)) {
    const { minimum: min, maximum: max } = field as { minimum: number; maximum: number }
    const steps = field.type === 'integer' ? { steps: max - min } : {}
    return { ...own, component: 'Slider', min, max, ...steps }
  }
  if (field.type === 'string' && 'format' in field && field.format === 'date')
    return { ...own, component: 'DateTimeInput', enableDate: true, enableTime: false }
  return { ...own, component: 'TextField', variant: field.type === 'string' ? 'shortText' : 'number' }
}

/** Where the form begins. */
function startOf(field: Field): unknown {
  if (field.type === 'boolean') return field.default ?? false
  if (field.type === 'array') return field.default ?? []
  if ('enum' in field) return field.default === undefined ? [] : [field.default]
  return isSlider(field) ? field.default : String(field.default ?? '')
}

function form(message: string, fields: Fields): Component[] {
  const names = Object.keys(fields)
  const inputs = names.flatMap((name) => {
    const input = inputFor(name, fields[name]!)
    const { description } = fields[name]!
    return description
      ? [input, { id: `about-${name}`, component: 'Text', text: description, variant: 'caption' }]
      : [input]
  })
  const context = Object.fromEntries(names.map((name) => [name, at(name)]))
  const button = (name: string, text: string, more: Component): Component[] => [
    { id: name, component: 'Button', child: `${name}-text`, action: { event: { name, ...more } } },
    { id: `${name}-text`, component: 'Text', text },
  ]
  const children = ['message', ...inputs.map(({ id }) => id), 'buttons']
  return [
    { id: 'root', component: 'Column', children },
    { id: 'message', component: 'Text', text: message },
    ...inputs,
    { id: 'buttons', component: 'Row', children: ['answer', 'decline'] },
    ...button('answer', names.length ? 'Send' : 'Yes', { context }),
    ...button('decline', names.length ? 'Cancel' : 'No', {}),
  ]
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Of something shown: what a surface binds to. An object is the data model itself, anything else is `/text`. */
function dataOf(data: unknown, view: View | undefined): Record<string, unknown> {
  if (view && isRecord(data)) return data
  return { text: typeof data === 'string' ? data : `\`\`\`json\n${JSON.stringify(data, null, 2)}\n\`\`\`` }
}

/**
 * The messages for one event. `views`: the surfaces that shown things came with, which an update doesn't repeat; hand in
 * the same map for a whole run.
 */
export function surfaceOf(event: Shown, views = new Map<string, View | undefined>()): SurfaceMessage[] {
  const { id: surfaceId } = event
  const create = (components: View, dataModel: Record<string, unknown>): SurfaceMessage[] => [
    { version: '1.0', createSurface: { surfaceId, catalogId: BASIC, components, dataModel } },
  ]
  if (event.type === 'ask') {
    const { fields, message, view } = event
    const start = Object.fromEntries(Object.entries(fields).map(([name, field]) => [name, startOf(field)]))
    return create(view ?? form(message, fields), start)
  }
  if (!event.update) views.set(surfaceId, event.view)
  const model = dataOf(event.data, views.get(surfaceId))
  if (event.update) return [{ version: '1.0', updateDataModel: { surfaceId, path: '/', value: model } }]
  return create(event.view ?? [{ id: 'root', component: 'Text', text: at('text') }], model)
}

/**
 * The answer in the `context` of the action `answer`, for `run.answer(id, …)`: a form knows only texts and lists where a
 * question may want a number or one choice. The action `decline` is for `run.decline(id)`.
 */
export function answerIn(fields: Fields, context: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const read = (field: Field | undefined, value: unknown): unknown => {
    if (value === '' || value === null) return undefined
    if (field?.type === 'string' && 'enum' in field && Array.isArray(value)) return value[0]
    const isNumber = (field?.type === 'number' || field?.type === 'integer') && typeof value === 'string'
    if (!isNumber) return value
    if (!value.trim()) return undefined
    const number = Number(value)
    return Number.isFinite(number) ? number : value
  }
  return Object.fromEntries(
    Object.entries(context).map(([name, value]) => [
      name,
      read(Object.hasOwn(fields, name) ? fields[name] : undefined, value),
    ]),
  )
}
