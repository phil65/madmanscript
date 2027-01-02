/** A front end in a terminal: `bun examples/terminal.ts examples/trip.ask.ts`. With `--step` every tool call asks first. */
import { type Field, openFile, type RunEvent } from '../src/index.js'

const [path = 'examples/trip.ask.ts', ...flags] = Bun.argv.slice(2)
const file = await openFile(await Bun.file(path).text(), {
  timeout: 2000,
  most: 100_000,
  ...(flags.includes('--clock') && { clock: true }),
})

/** What is typed as the value a field wants; `run.answer` says when it doesn't fit. */
function read(name: string, field: Field): unknown {
  const choices = field.type === 'array' ? field.items.enum : 'enum' in field ? field.enum : undefined
  const typed = prompt(
    `  ${field.title ?? name}${choices ? ` (${choices.join(', ')})` : ''}:`,
    String(field.default ?? ''),
  )
  if (!typed) return undefined
  if (field.type === 'boolean') return /^(y|true)/i.test(typed)
  if (field.type === 'array') return typed.split(/\s*,\s*/)
  return field.type === 'string' ? typed : Number(typed)
}

function onAsk({ id, message, fields }: Extract<RunEvent, { type: 'ask' }>) {
  console.log(`\n? ${message}`)
  const names = Object.keys(fields)
  if (!names.length) return confirm('  ') ? void run.answer(id) : run.decline(id)
  while (true) {
    const faults = run.answer(id, Object.fromEntries(names.map((name) => [name, read(name, fields[name]!)])))
    if (!faults.length) return
    console.log(faults.map((fault) => `  ! ${fault.message}`).join('\n'))
    // Nothing more to read, as at the end of a pipe: nobody is there.
    if (prompt('  again? (y)', 'y') === null) return run.decline(id)
  }
}

const run = file.start(null, {
  tools: { weather: async ({ city }: { city: string }) => ({ sky: city.length % 2 ? 'sun' : 'rain', degrees: 14 }) },
  confirm: () => flags.includes('--step'),
  on: (event) => {
    if (event.type === 'show') console.log(event.data)
    else if (event.type === 'ask') onAsk(event)
    else if (event.type === 'call' && event.waits) {
      const yes = confirm(`→ #${event.id} ${event.name}(${JSON.stringify(event.input)}) in line ${event.line}?`)
      if (yes) run.answer(event.id)
      else run.decline(event.id)
    }
  },
})
console.log('\n=', await run.result)
