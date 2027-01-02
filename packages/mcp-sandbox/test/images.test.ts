import { expect, test } from 'bun:test'
import { planSheet, mostBytes } from 'madmanscript/pictures'
import sharp from 'sharp'
import { draw, readImage } from '../src/draw.js'
import { Displays, received } from '../src/images.js'

const pixel = async (width: number, height: number) =>
  readImage(
    await sharp({ create: { width, height, channels: 3, background: '#125892' } })
      .png()
      .toBuffer(),
  )

test('an original fits the common frame and a sheet stays at the requested size', async () => {
  const displays = new Displays()
  const original = await pixel(2400, 1600)
  const handle = displays.pictures.add(original)
  const sheet = await displays.pictures.sheet([handle], {
    for: 'claude',
    title: 'Title',
    labels: ['Words '.repeat(200)],
  })
  const result = await displays.result([handle, sheet])
  const images = await Promise.all(
    result.content.map((block) => {
      if (block.type !== 'image') throw Error('missing image')
      return readImage(Buffer.from(block.data, 'base64'))
    }),
  )
  const [a, b] = images
  expect(Math.ceil(a!.width / 28) * Math.ceil(a!.height / 28)).toBeLessThanOrEqual(1568)
  expect(b!.width).toBeGreaterThan(1568)
  expect(sheet).toMatchObject({ width: b!.width, height: b!.height, mimeType: 'image/png' })
  expect(displays.pictures.get(handle).bytes).toBe(original.bytes)
}, 15000)

test('a picture in structured data is also a handle', async () => {
  const { pictures } = new Displays()
  const { bytes } = await pixel(24, 18)
  const block = { type: 'image', mimeType: 'image/png', data: Buffer.from(bytes).toString('base64') }
  const result = await received({ content: [], structuredContent: { one: block } }, pictures)
  expect(result).toMatchObject({ one: { picture: expect.any(String), width: 24, height: 18 } })
  expect(JSON.stringify(result)).not.toContain(block.data)
})

test('photos with too much detail for a small PNG go out as JPEG', async () => {
  const width = 800,
    height = 500
  const noisy = Buffer.alloc(width * height * 3)
  for (let i = 0; i < noisy.length; i += 65536) crypto.getRandomValues(noisy.subarray(i, i + 65536))
  const png = await sharp(noisy, { raw: { width, height, channels: 3 } })
    .png()
    .toBuffer()
  const plan = planSheet([{ width, height }])[0]!
  const result = await draw(plan, () => png)
  expect(result.mimeType).toBe('image/jpeg')
  expect(result.bytes.length).toBeLessThanOrEqual(mostBytes)
  expect(await readImage(result.bytes)).toMatchObject({ width: plan.width, height: plan.height })
})

test('split pages mark the ranges even without labels', async () => {
  const displays = new Displays()
  const a = displays.pictures.add(await pixel(260, 240))
  const sheets = await displays.pictures.sheet([a, a, a], { columns: 1, longest: 256, labels: false })
  const result = await displays.result(sheets)
  expect(result.content.map((block) => (block.type === 'text' ? block.text : block.type))).toEqual([
    'Picture 1',
    'image',
    'Picture 2',
    'image',
    'Picture 3',
    'image',
  ])
})
