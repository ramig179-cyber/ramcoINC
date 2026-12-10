import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import type { PDFFont, PDFPage } from 'pdf-lib'
import type { Credit, InvoiceDetail } from '../shared/commercial.ts'
import { invoiceLineTitle } from '../shared/commercial-copy.ts'

const ink = rgb(.06, .06, .06)
const muted = rgb(.32, .32, .32)
const lineColor = rgb(.84, .84, .84)
const inset = 48
const right = 564
const cad = (cents: number) => new Intl.NumberFormat('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(cents / 100) + ' $'

function printable(value: string, font: PDFFont) {
  return [...value].map(character => {
    try { font.encodeText(character); return character } catch { return '?' }
  }).join('')
}
function wrap(value: string, font: PDFFont, size: number, width: number) {
  const lines: string[] = []
  for (const block of value.split(/\r?\n/)) {
    let line = ''
    for (const word of printable(block, font).split(/\s+/)) {
      const next = line ? line + ' ' + word : word
      if (font.widthOfTextAtSize(next, size) <= width) {
        line = next
      } else {
        if (line) lines.push(line)
        line = ''
        for (const character of word) {
          if (font.widthOfTextAtSize(line + character, size) > width) { lines.push(line); line = '' }
          line += character
        }
      }
    }
    lines.push(line)
  }
  return lines
}

export async function invoicePdf(invoice: InvoiceDetail, credit?: Credit) {
  const doc = await PDFDocument.create()
  const regular = await doc.embedFont(StandardFonts.Helvetica)
  const bold = await doc.embedFont(StandardFonts.HelveticaBold)
  const number = credit?.number ?? invoice.number ?? 'DRAFT'
  doc.setTitle((credit ? 'Credit note / Note de crédit ' : 'Invoice / Facture ') + number)
  let page: PDFPage
  let y = 0
  const draw = (value: string, x: number, height: number, size = 10, font = regular, dim = false) =>
    page.drawText(printable(value, font), { x, y: height, size, font, color: dim ? muted : ink })
  const align = (value: string, x: number, height: number, size = 10, font = regular) =>
    draw(value, x - font.widthOfTextAtSize(printable(value, font), size), height, size, font)
  const divider = (height: number) =>
    page.drawLine({ start: { x: inset, y: height }, end: { x: right, y: height }, color: lineColor, thickness: .7 })
  const addPage = () => {
    page = doc.addPage([612, 792])
    page.drawRectangle({ x: inset, y: 738, width: 26, height: 26, color: ink })
    page.drawText('DO', { x: inset + 4, y: 747, size: 11, font: bold, color: rgb(1, 1, 1) })
    draw('DELIVERY OS', 84, 747, 11, bold)
    align(number, right, 747, 11, bold)
    draw(credit ? 'Credit note / Note de crédit' : invoice.number ? 'Invoice / Facture' : 'Draft invoice / Facture provisoire', inset, 697, 25, bold)
    y = 674
  }
  addPage()
  const seller = wrap(invoice.snapshot.seller_name + '\n' + invoice.snapshot.seller_address, regular, 10, 228)
    .concat(invoice.snapshot.gst_number ? ['GST / TPS  ' + invoice.snapshot.gst_number] : [])
    .concat(invoice.snapshot.qst_number ? ['QST / TVQ  ' + invoice.snapshot.qst_number] : [])
  const buyer = wrap(invoice.snapshot.buyer_name + '\n' + invoice.snapshot.buyer_address, regular, 10, 225)
  draw('From / De', inset, y, 10, bold)
  draw('Bill to / Facturer à', 328, y, 10, bold)
  seller.forEach((value, index) => draw(value, inset, y! - 17 - index * 13))
  buyer.forEach((value, index) => draw(value, 328, y! - 17 - index * 13))
  y = y! - Math.max(seller.length, buyer.length) * 13 - 37
  draw(credit ? 'Original invoice / Facture originale  ' + invoice.number :
    'Billing period / Période  ' + invoice.period_start + '  -  ' + invoice.period_end, inset, y, 9)
  if (invoice.snapshot.contract_reference) {
    y -= 16
    const references = wrap('Contract / Contrat  ' + invoice.snapshot.contract_reference, regular, 9, right - inset)
    for (const value of references) { draw(value, inset, y, 9); y -= 13 }
  }
  draw('Issued / Émise  ' + (credit?.posted_date ?? invoice.issue_date ?? '-'), inset, y -= 17, 9)
  if (!credit) align('Due / Échéance  ' + (invoice.due_date ?? '-'), right, y, 9)
  y -= 26
  function tableHeader() {
    page.drawRectangle({ x: inset, y: y - 7, width: right - inset, height: 24, color: rgb(.95, .95, .95) })
    draw('Description / Description', inset + 8, y + 1, 9, bold)
    align('Qty / Qté', 385, y + 1, 9, bold)
    align('Unit / Unité', 470, y + 1, 9, bold)
    align('Amount / Montant', right - 8, y + 1, 9, bold)
    y -= 24
  }
  if (credit) {
    const reasons = wrap('Reason / Motif  ' + credit.reason, regular, 10, right - inset)
    for (const value of reasons) { draw(value, inset, y, 10); y -= 14 }
  } else {
    tableHeader()
    for (const row of invoice.lines) {
      const en = invoiceLineTitle(row, 'en')
      const fr = invoiceLineTitle(row, 'fr')
      const descriptions = wrap(en === fr ? en : en + ' / ' + fr, regular, 9, 277)
      const meta = [row.order_reference, row.rate_version === null ? '' : 'Rate / Tarif v' + row.rate_version].filter(Boolean).join('  ·  ')
      const height = descriptions.length * 12 + (meta ? 12 : 0) + 10
      if (y - height < 100) { addPage(); tableHeader() }
      descriptions.forEach((value, index) => draw(value, inset + 8, y - index * 12, 9))
      if (meta) draw(meta, inset + 8, y - descriptions.length * 12, 8, regular, true)
      align(String(row.quantity), 385, y, 9)
      align(cad(row.unit_cents), 470, y, 9)
      align(cad(row.amount_cents), right - 8, y, 9, bold)
      y -= height
      divider(y + 8)
    }
  }
  if (y < 199) addPage()
  const totals = credit ?? invoice
  const rate = (milli: number) => new Intl.NumberFormat('en-CA', { maximumFractionDigits: 3 }).format(milli / 1000) + '%'
  const summary: [string, number][] = [
    ['Subtotal / Sous-total', totals.subtotal_cents],
    ['GST / TPS (' + rate(invoice.snapshot.gst_milli_percent) + ')', totals.gst_cents],
    ['QST / TVQ (' + rate(invoice.snapshot.qst_milli_percent) + ')', totals.qst_cents],
  ]
  y -= 12
  for (const [label, amount] of summary) {
    draw(label, 333, y, 10)
    align(cad(amount), right - 8, y)
    y -= 19
  }
  page!.drawRectangle({ x: 325, y: y - 21, width: right - 325, height: 31, color: rgb(.92, .92, .92) })
  draw('Total CAD', 334, y - 9, 12, bold)
  align(cad(totals.total_cents), right - 8, y - 9, 12, bold)
  const pages = doc.getPages()
  for (const [index, current] of pages.entries()) {
    page = current
    divider(48)
    draw('Delivery OS  ·  CAD', inset, 31, 8, regular, true)
    align(String(index + 1) + ' / ' + pages.length, right, 31, 8)
  }
  return doc.save()
}
