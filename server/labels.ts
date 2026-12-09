import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import QRCode from 'qrcode'
import type { Language, OrderDetail } from '../shared/domain.ts'
import { ApiError } from './errors.ts'

export async function labelsPdf(order: OrderDetail, language: Language, packageId?: string, letter = false) {
  const packages = order.packages.filter(piece => piece.status !== 'voided')
  const selected = packageId ? packages.filter(piece => piece.id === packageId) : packages
  if (!selected.length) throw new ApiError(404, 'not_found')
  const doc = await PDFDocument.create()
  const regular = await doc.embedFont(StandardFonts.Helvetica)
  const bold = await doc.embedFont(StandardFonts.HelveticaBold)
  doc.setTitle('Delivery OS — ' + order.reference)
  const french = language === 'fr'
  const service = {
    doorstep: french ? 'Au seuil' : 'Doorstep',
    room: french ? 'Pièce au choix' : 'Room of choice',
    white_glove: french ? 'Service haut de gamme' : 'White glove',
  }[order.service]
  let page = doc.addPage(letter ? [612, 792] : [288, 432])
  for (const [index, piece] of selected.entries()) {
    if (index && (!letter || index % 2 === 0)) page = doc.addPage(letter ? [612, 792] : [288, 432])
    const offsetX = letter ? 18 + (index % 2) * 288 : 0
    const offsetY = letter ? 180 : 0
    const line = (value: string, y: number, size: number, strong = false) => {
      const font = strong ? bold : regular
      const clean = Array.from(value).map(character => {
        try { font.encodeText(character); return character } catch { return '?' }
      }).join('')
      let fits = clean
      while (font.widthOfTextAtSize(fits, size) > 246) fits = fits.slice(0, -1)
      page.drawText(fits, { x: offsetX + 21, y: offsetY + y, size, font })
    }
    const dark = rgb(0, 0, 0)
    page.drawRectangle({ x: offsetX + 4, y: offsetY + 4, width: 280, height: 424, borderWidth: 0.5, borderColor: dark })
    line('DELIVERY OS', 394, 11, true)
    line(order.organization, 371, 15)
    line(piece.reference, 337, 22, true)
    line((french ? 'Pièce ' : 'Piece ') + (packages.findIndex(p => p.id === piece.id) + 1) + ' / ' + packages.length + '   |   ' + order.reference, 315, 12)
    const qr = QRCode.create(piece.scan_code, { errorCorrectionLevel: 'M' }).modules
    const moduleSize = Math.floor(176 / (qr.size + 8))
    const innerSize = qr.size * moduleSize
    const originX = offsetX + (288 - innerSize) / 2
    const originY = offsetY + 194 - innerSize / 2
    for (let row = 0; row < qr.size; row++) {
      for (let column = 0; column < qr.size; column++) {
        if (qr.get(row, column)) page.drawRectangle({
          x: originX + column * moduleSize, y: originY + (qr.size - row - 1) * moduleSize,
          width: moduleSize, height: moduleSize, color: dark,
        })
      }
    }
    line(order.city + '  ' + order.postal_code, 85, 16, true)
    line(service, 61, 13)
    if (order.handling) line(order.handling, 36, 11)
  }
  return doc.save()
}
