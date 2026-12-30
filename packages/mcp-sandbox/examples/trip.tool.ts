export const meta = {
  about: 'Plans a day trip: asks what the person likes and suggests a place',
  readOnly: true,
} as const

export const input = {
  city: { type: 'string', minLength: 2, description: 'Where they are' },
} as const

export const options = {
  choices: { type: 'integer', minimum: 1, maximum: 5, default: 2, description: 'How many suggestions' },
} as const

const PLACES = ['Harbour museum', 'Old town walk', 'Lake with a boat', 'Climbing hall']

export default async function trip({ city }, dice, set) {
  const wish = await ask(`A day in ${city}: with how many people?`, {
    people: { type: 'integer', minimum: 1, maximum: 8, default: 2 },
  })
  if (!wish) return 'Then not.'
  show('Looking for places …')
  const pick = await ask('Which one?', { place: { type: 'string', enum: PLACES.slice(0, set.choices) } })
  return { city, ...wish, ...pick }
}
