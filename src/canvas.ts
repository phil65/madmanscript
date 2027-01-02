import { type Caption, type Draw, mostBytes, shorten, smallPng } from './pictures.js'

/** Draw on a page. The browser supplies its generic sans-serif font. */
export const drawCanvas: Draw = async (plan, bytesOf) => {
  const page = document.createElement('canvas')
  page.width = plan.width
  page.height = plan.height
  const context = page.getContext('2d')
  if (!context) throw Error('cannot open a drawing context. Use a page with canvas support')
  context.fillStyle = plan.background
  context.fillRect(0, 0, page.width, page.height)
  context.fillStyle = plan.ink
  context.textAlign = 'center'
  context.textBaseline = 'middle'
  context.imageSmoothingQuality = 'high'
  const write = async ({ text, x, y, width, height, font }: Caption) => {
    context.font = `600 ${font}px sans-serif`
    const label = await shorten(text, width - 10, (t) => context.measureText(t).width)
    context.save()
    context.beginPath()
    context.rect(x, y, width, height)
    context.clip()
    context.fillText(label, x + width / 2, y + height / 2)
    context.restore()
  }
  if (plan.title) await write(plan.title)
  for (const { index, source, x, y, width, height, label } of plan.cells) {
    const image = await createImageBitmap(new Blob([new Uint8Array(bytesOf(index))]))
    try {
      context.drawImage(image, source.x, source.y, source.width, source.height, x, y, width, height)
    } finally {
      image.close()
    }
    if (label) await write(label)
  }
  const encode = (type: string, quality?: number) =>
    new Promise<Blob>((resolve, reject) => {
      page.toBlob(
        (blob) => (blob ? resolve(blob) : reject(Error('cannot encode the sheet. Use a smaller longest'))),
        type,
        quality,
      )
    })
  let blob = await encode('image/png')
  if (blob.size > smallPng) {
    for (const quality of [0.9, 0.8, 0.65, 0.45, 0.25]) {
      blob = await encode('image/jpeg', quality)
      if (blob.size <= mostBytes) break
    }
  }
  if (blob.size > mostBytes) throw Error('sheet is too large. Use a smaller longest')
  return { bytes: new Uint8Array(await blob.arrayBuffer()), mimeType: blob.type }
}
