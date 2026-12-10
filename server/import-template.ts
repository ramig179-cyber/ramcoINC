import { strToU8, zipSync } from 'fflate'
import { importColumns } from '../shared/import-format.ts'

const sheet = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const relationships = 'http://schemas.openxmlformats.org/package/2006/relationships'
const header = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'

export function importWorkbook(values: string[][] = [importColumns], sheetName = 'Deliveries') {
  const escaped = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  const contents = values.map((row, index) => {
    const number = index + 1
    const cells = row.map((value, column) => {
      const address = String.fromCharCode(65 + column) + number
      return '<c r="' + address + '" t="inlineStr"><is><t xml:space="preserve">' + escaped(value) + '</t></is></c>'
    }).join('')
    return '<row r="' + number + '">' + cells + '</row>'
  }).join('')
  return zipSync({
    '[Content_Types].xml': strToU8(header + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
      + '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'),
    '_rels/.rels': strToU8(header + '<Relationships xmlns="' + relationships + '"><Relationship Id="rId1" Type="' + office + '/officeDocument" Target="xl/workbook.xml"/></Relationships>'),
    'xl/workbook.xml': strToU8(header + '<workbook xmlns="' + sheet + '" xmlns:r="' + office + '"><sheets><sheet name="' + escaped(sheetName).replaceAll('"', '&quot;') + '" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    'xl/_rels/workbook.xml.rels': strToU8(header + '<Relationships xmlns="' + relationships + '"><Relationship Id="rId1" Type="' + office + '/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'),
    'xl/worksheets/sheet1.xml': strToU8(header + '<worksheet xmlns="' + sheet + '"><sheetData>' + contents + '</sheetData></worksheet>'),
  })
}
