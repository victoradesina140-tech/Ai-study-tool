// image-tools.js — shrinks photos and page images so uploads stay inside the AI's request limits
// (at most 5 images and about 3.4MB of base64 per request). Used by upload.js and answer-input.js.
const ImageTools = {
  MAX_IMAGES: 5,
  TOTAL_B64:  3.4 * 1024 * 1024,

  // Sizes tried in order (longest side in px, JPEG quality) until the image fits its budget
  STEPS: [[2000, 0.85], [1600, 0.8], [1300, 0.75], [1000, 0.7], [800, 0.65]],

  // base64 JPEG of a loaded image or canvas, no longer than maxB64. Starts at maxSide and shrinks only as needed.
  encode(source, maxB64, maxSide = 2000) {
    const w0 = source.naturalWidth || source.width
    const h0 = source.naturalHeight || source.height
    for (const [side, quality] of ImageTools.STEPS) {
      if (side > maxSide) continue
      const scale  = Math.min(1, side / Math.max(w0, h0))
      const canvas = document.createElement('canvas')
      canvas.width  = Math.max(1, Math.round(w0 * scale))
      canvas.height = Math.max(1, Math.round(h0 * scale))
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = '#fff'   // transparent PNGs would otherwise turn black in a JPEG
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(source, 0, 0, canvas.width, canvas.height)
      const data = canvas.toDataURL('image/jpeg', quality).split(',')[1]
      if (data && data.length <= maxB64) return data
    }
    return null
  },

  load(src) {
    return new Promise((resolve, reject) => {
      const img = new Image()
      img.onload  = () => resolve(img)
      img.onerror = () => reject(new Error('decode failed'))
      img.src = src
    })
  },

  photoError() {
    const err = new Error('Could not open this photo. Please take it again or use JPG/PNG.')
    err.userMessage = err.message
    return err
  },

  // A photo file → base64 JPEG within maxB64
  async fromFile(file, maxB64, maxSide = 2000) {
    const url = URL.createObjectURL(file)
    try {
      const data = ImageTools.encode(await ImageTools.load(url), maxB64, maxSide)
      if (!data) throw ImageTools.photoError()
      return data
    } catch (err) {
      throw err.userMessage ? err : ImageTools.photoError()
    } finally {
      URL.revokeObjectURL(url)
    }
  },

  // Re-encodes a base64 JPEG smaller, only if it is over maxB64
  async shrink(b64, maxB64) {
    if (b64.length <= maxB64) return b64
    const data = ImageTools.encode(await ImageTools.load('data:image/jpeg;base64,' + b64), maxB64)
    if (!data) throw ImageTools.photoError()
    return data
  },

  // Makes a set of images fit one request together: each gets an equal share of the total budget
  async fit(images, total = ImageTools.TOTAL_B64) {
    const each = Math.floor(total / Math.max(1, images.length))
    const out = []
    for (const im of images) out.push({ type: 'image/jpeg', data: await ImageTools.shrink(im.data, each) })
    return out
  }
}
