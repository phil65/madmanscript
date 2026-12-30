export const meta = {
  about: 'Plans a day trip: asks what you like, looks at the weather, and suggests something',
} as const

export const options = {
  choices: { type: 'integer', minimum: 1, maximum: 5, default: 2, description: 'How many suggestions' },
} as const

const PLACES = [
  { name: 'Harbour museum', kind: 'inside' },
  { name: 'Old town walk', kind: 'outside' },
  { name: 'Lake with a boat', kind: 'outside' },
  { name: 'Climbing hall', kind: 'inside' },
]

export default async function trip(input, dice, set) {
  const wish = await ask('Where would you like to go?', {
    city: { type: 'string', minLength: 2, title: 'City' },
    people: { type: 'integer', minimum: 1, maximum: 8, default: 2, title: 'How many people' },
    mood: { type: 'string', enum: ['lazy', 'active'], default: 'lazy' },
  })
  if (!wish) return { trip: null }

  const status = show(`Looking at the weather in ${wish.city} …`)
  const weather = await tools.weather({ city: wish.city })
  status.update(`${wish.city}: ${weather.sky}, ${weather.degrees} °C`)

  const fits = PLACES.filter(({ kind }) => kind === (weather.sky === 'rain' ? 'inside' : 'outside'))
  const list = fits.slice(0, set.choices).map(({ name }) => name)
  const pick = await ask('Which one?', { place: { type: 'string', enum: list } })
  return { trip: pick && { ...wish, place: pick.place } }
}
