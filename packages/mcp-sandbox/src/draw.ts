/** Loaded only for pictures. Use the same font on a server with no desktop fonts. */
import { createRequire } from 'node:module'
import sharp, { type Sharp, type OverlayOptions } from 'sharp'
import {
  type Caption,
  type Draw,
  type Encoded,
  mostBytes,
  planSheet,
  shorten,
  smallPng,
  type Size,
} from 'madmanscript/pictures'

const fontfile = createRequire(import.meta.url).resolve('@fontsource/open-sans/files/open-sans-latin-600-normal.woff')
const limits = { limitInputPixels: 50_000_000 }

export async function readImage(bytes: Uint8Array): Promise<Encoded & Size> {
  // Only accept raster images. In particular never let markup reach the image decoder.
  const signature = Buffer.from(bytes.subarray(0, 12))
  if (
    !(
      (signature[0] === 255 && signature[1] === 216) ||
      (signature[0] === 137 && signature.toString('ascii', 1, 4) === 'PNG') ||
      (signature.toString('ascii', 0, 4) === 'RIFF' && signature.toString('ascii', 8) === 'WEBP') ||
      signature.toString('ascii', 0, 3) === 'GIF'
    )
  )
    throw Error('unsupported picture. Request a PNG, JPEG, WebP or GIF')
  const { format, autoOrient } = await sharp(bytes, limits).metadata()
  return { ...autoOrient, bytes, mimeType: 'image/' + format }
}

async function encoded(image: Sharp): Promise<Encoded> {
  const png = await image.png().toBuffer()
  if (png.length <= smallPng) return { bytes: png, mimeType: 'image/png' }
  for (const quality of [90, 80, 65, 45, 25, 12]) {
    const bytes = await sharp(png)
      .flatten({ background: '#ffffff' })
      .jpeg({ quality, chromaSubsampling: '4:4:4' })
      .toBuffer()
    if (bytes.length <= mostBytes) return { bytes, mimeType: 'image/jpeg' }
  }
  throw Error('sheet exceeds the image byte limit. Use a smaller longest')
}

/** A single picture may also need to fit the common frame. Keep the original for tools. */
export async function forResult(image: Encoded & Size): Promise<Encoded> {
  const { width, height } = planSheet([image], { gap: 0, labels: false })[0]!.cells[0]!
  if (
    image.width === width &&
    image.height === height &&
    image.bytes.length <= (image.mimeType === 'image/png' ? smallPng : mostBytes) &&
    image.mimeType !== 'image/gif'
  )
    return image
  return encoded(sharp(image.bytes, limits).autoOrient().resize(width, height, { fit: 'fill' }))
}

export const draw: Draw = async (plan, bytesOf) => {
  const layers: OverlayOptions[] = []
  async function write({ x, y, width, height, font, text }: Caption) {
    const render = (value: string) =>
      sharp({
        text: {
          text: `<span foreground="${plan.ink}">${value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</span>`,
          font: `Open Sans SemiBold ${font}`,
          fontfile,
          rgba: true,
        },
      })
    const label = await shorten(text, width - 10, async (value) => (await render(value).metadata()).width)
    if (!label) return
    const { data, info } = await render(label).raw().toBuffer({ resolveWithObject: true })
    if (info.width > width || info.height > height) throw Error('the label is too tall or wide. Use simpler letters')
    layers.push({
      input: data,
      raw: info,
      left: x + Math.floor((width - info.width) / 2),
      top: y + Math.floor((height - info.height) / 2),
    })
  }
  if (plan.title) await write(plan.title)
  for (const { index, source, x, y, width, height, label } of plan.cells) {
    const data = await sharp(bytesOf(index), limits)
      .autoOrient()
      .extract({ left: source.x, top: source.y, width: source.width, height: source.height })
      .resize(width, height, { fit: 'fill' })
      .ensureAlpha()
      .raw()
      .toBuffer()
    layers.push({ input: data, raw: { width, height, channels: 4 }, left: x, top: y })
    if (label) await write(label)
  }
  const { width, height, background } = plan
  return encoded(sharp({ create: { width, height, channels: 3, background } }).composite(layers))
}
