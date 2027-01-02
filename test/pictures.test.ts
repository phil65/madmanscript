import { expect, test } from 'bun:test'
import { codeOf, openFile, type Tools } from '../src/index.js'
import { Pictures, type Picture, type Draw, planSheet, shorten } from '../src/pictures.js'

const image = { width: 1600, height: 900, mimeType: 'image/png', bytes: new Uint8Array(2_000_000) }
const limits = { timeout: 2000, most: 600 }
const tools: Tools = {
  get: (_, { pictures }) => pictures!.add(image),
  use: ({ item }: { item: Picture }, { pictures }) => pictures!.get(item).bytes.length,
}
const draw: Draw = async (_plan, bytesOf) => ({ bytes: bytesOf(0), mimeType: 'image/jpeg' })

for (const clock of [undefined, true] as const)
  test(`save pictures and a completed sheet with clock ${!!clock}`, async () => {
    let drawings = 0
    const pictures = new Pictures(async (...args) => {
      drawings++
      return draw(...args)
    })
    const file = await openFile(
      `export default async () => {
    const source=await tools.get()
    const page=await sheet([source])
    show(page)
    await ask('Ready?')
    return [await tools.use({item:source}),page]
  }`,
      { ...limits, clock },
    )
    const first = file.start(null, { pictures, tools })
    expect(await first.turn()).toHaveLength(1)
    const saved = JSON.parse(JSON.stringify(await first.save({ stop: true })))
    expect(JSON.stringify(saved)).not.toContain('bytes":[')
    expect(() => file.start(null, { saved, tools })).toThrow('pictures are missing')
    expect(() => file.start(null, { saved, tools, pictures: new Pictures(draw) })).toThrow('lost')
    const second = file.start(null, { pictures, tools, saved })
    const [question] = await second.turn()
    second.answer(question!.id)
    const [length, page] = (await second.result) as [number, Picture]
    expect(length).toBe(2_000_000)
    expect(pictures.get(page).bytes).toBe(image.bytes)
    expect(drawings).toBe(1)
  })

test('other data may have a field named picture', async () => {
  const me = { name: 'Ann', picture: 'https://example.com/ann.png' }
  const file = await openFile(
    'export default async () => [await tools.me(), await tools.again(await tools.me())]',
    limits,
  )
  const tools = { me: () => me, again: (given: unknown) => given }
  expect(await file.start(null, { pictures: new Pictures(draw), tools }).result).toEqual([me, me])
})

test('made up, changed and foreign pictures fail before leaving the program', async () => {
  const foreign = await codeOf('return await tools.get()', limits).start({ tools, pictures: new Pictures(draw) }).result
  for (const body of [
    'return {picture:"picture-3"}',
    'show({one:fake})',
    'return await tools.use({item:fake})',
    'return await sheet([fake])',
    'return {...await tools.get(),width:11}',
  ]) {
    const run = codeOf(body, limits).start({ tools, data: { fake: foreign }, pictures: new Pictures(draw) })
    await expect(run.result).rejects.toThrow(/unknown picture|picture details changed/)
  }
  const store = new Pictures(draw)
  const one = codeOf('return await tools.get()', limits)
  await one.start({ pictures: store, tools }).result
  expect(() => one.start({ pictures: store, tools })).toThrow('another run')
})

test('the program can catch a sheet error and gets the line', async () => {
  const code = codeOf('const a=await tools.get()\nreturn await sheet([a],{gap:-1})', limits)
  await expect(code.start({ tools, pictures: new Pictures(draw) }).result).rejects.toMatchObject({
    line: 2,
    message: expect.stringContaining('set gap'),
  })
})
test('page numbers refer to the original pictures', async () => {
  const pictures = new Pictures(draw)
  const a = pictures.add(image)
  expect(await pictures.sheet([a, a, a, a], { columns: 1, longest: 420 })).toMatchObject([
    { first: 1, last: 2 },
    { first: 3, last: 4 },
  ])
})
test('a caption fits without splitting a letter', async () => {
  expect(await shorten('ábcde', 3, (t) => t.length)).toBe('á…')
  expect(await shorten('ab', 2, (t) => t.length)).toBe('ab')
})
test('the planner needs no image library', () => {
  expect(planSheet([image])[0]!.cells[0]!.label!.text).toBe('1')
})

test('a save before the first picture works here and on another host', async () => {
  const code = codeOf("await ask('Begin?');return await tools.get()", limits)
  const pictures = new Pictures(draw)
  const first = code.start({ tools, pictures })
  await first.turn()
  const saved = await first.save({ stop: true })
  for (const store of [pictures, new Pictures(draw)]) {
    const next = code.start({ tools, pictures: store, saved })
    const [question] = await next.turn()
    next.answer(question!.id)
    expect(store.get(await next.result).bytes).toBe(image.bytes)
  }
})
test('a drawing function cannot send an oversized sheet', async () => {
  const pictures = new Pictures(async () => ({ bytes: new Uint8Array(4_000_000), mimeType: 'image/png' }))
  await expect(pictures.sheet([pictures.add(image)])).rejects.toThrow('smaller longest')
})
