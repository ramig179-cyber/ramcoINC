import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdir, mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import express from 'express'
import { chromium } from 'playwright-core'
import QRCode from 'qrcode'
import type { OrderDetail } from '../shared/domain.ts'
import { localDate } from '../shared/config.ts'
import { importColumns } from '../shared/import-format.ts'
import { createApp } from '../server/app.ts'
import { seedAccounts } from '../server/auth.ts'
import { openDatabase } from '../server/db.ts'
import { importWorkbook } from '../server/import-template.ts'
import { seedOrders } from '../server/seed.ts'

async function cameraFile(path: string, code: string) {
  const size = 480
  const moduleSize = 9
  const matrix = QRCode.create(code, { errorCorrectionLevel: 'M' }).modules
  const offset = Math.floor((size - matrix.size * moduleSize) / 2)
  const luma = Buffer.alloc(size * size, 235)
  for (let point = 0; point < matrix.data.length; point++) {
    if (!matrix.data[point]) continue
    const x = offset + point % matrix.size * moduleSize
    const y = offset + Math.floor(point / matrix.size) * moduleSize
    for (let row = y; row < y + moduleSize; row++) luma.fill(16, row * size + x, row * size + x + moduleSize)
  }
  const frame = Buffer.concat([Buffer.from('FRAME\n'), luma, Buffer.alloc(size * size / 2, 128)])
  await writeFile(path, Buffer.concat([Buffer.from('YUV4MPEG2 W480 H480 F12:1 Ip A1:1 C420jpeg\n'), ...Array(12).fill(frame)]))
}

test('desktop orders, warehouse, dispatch, mobile camera and offline delivery confirmation', { timeout: 120_000 }, async () => {
  const db = await openDatabase()
  const temp = await mkdtemp(join(tmpdir(), 'delivery-os-camera-'))
  const app = createApp(db)
  app.use(express.static(resolve('dist')))
  app.get('/track', (_req, res) => res.sendFile(resolve('dist/index.html')))
  const server = createServer(app)
  await seedAccounts(db, true)
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  const channel = process.env.DELIVERY_BROWSER_CHANNEL || 'chrome'
  const failures: string[] = []
  const launch = (args: string[] = []) => chromium.launch({ channel, args, ...(process.env.DELIVERY_BROWSER_EXECUTABLE ?
    { executablePath: process.env.DELIVERY_BROWSER_EXECUTABLE } : {}) })
  try {
    const desktop = await launch()
    let order: OrderDetail
    let tracking: string
    try {
      const page = await desktop.newPage({ viewport: { width: 1450, height: 960 } })
      page.on('pageerror', error => failures.push(error.message))
      await page.goto(url)
      await page.getByRole('button', { name: /Maison Nordique/ }).click()
      await page.getByRole('button', { name: 'New delivery', exact: true }).last().click()
      await page.getByLabel('Recipient name').fill('Ari Démo')
      await page.getByLabel('Phone', { exact: true }).fill('514-555-0120')
      await page.getByLabel('Street address').fill('101 rue Exemple')
      await page.getByLabel('City').fill('Montréal')
      await page.getByLabel('Postal code').fill('H2T 2S8')
      await page.getByLabel('Item description').fill('Table and chairs')
      await page.getByLabel('Number of physical pieces').fill('3')
      await page.getByLabel('Delivery path').selectOption('warehouse')
      const created = page.waitForResponse(response => response.url().endsWith('/api/orders') && response.request().method() === 'POST')
      await page.getByRole('button', { name: 'Create & print labels' }).click()
      order = await (await created).json() as OrderDetail
      assert.equal(order.price_cents, 5500)
      assert.equal(order.packages.length, 3)
      await page.getByRole('heading', { name: order.reference }).waitFor()
      const labelLink = await page.getByRole('link', { name: 'Print 4×6 labels' }).getAttribute('href')
      assert.ok(labelLink)
      assert.equal((await page.request.get(url + labelLink)).headers()['content-type'], 'application/pdf')
      await page.getByRole('button', { name: 'Edit delivery' }).click()
      await page.getByLabel('Unit', { exact: true }).fill('303')
      await page.getByRole('button', { name: 'Save changes' }).click()
      await page.getByText('101 rue Exemple, 303').waitFor()
      await page.getByRole('button', { name: 'Get tracking link' }).click()
      tracking = await page.getByLabel('Private tracking link').inputValue()
      const customer = await desktop.newPage()
      await customer.goto(tracking)
      await customer.getByRole('heading', { name: 'Track your delivery' }).waitFor()
      await customer.getByText(order.reference, { exact: true }).waitFor()
      assert.equal(await customer.getByText('Ari Démo').count(), 0)
      await customer.close()
      await page.getByRole('button', { name: 'Import', exact: true }).click()
      const testRow = ['WEB-XLSX-01', 'Léo Démo', '514-555-0128', '', '202 rue Exemple', '', 'Montréal',
        'H2T 2S8', 'Demo showroom', 'doorstep', 'Bookcase', '1']
      await page.getByLabel('Excel or CSV file').setInputFiles({
        name: 'fictional-orders.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        buffer: Buffer.from(importWorkbook([importColumns, testRow])),
      })
      await page.getByRole('button', { name: 'Validate and preview' }).click()
      await page.getByRole('heading', { name: 'Import preview' }).waitFor()
      await page.getByRole('button', { name: 'Confirm import' }).click()
      await page.getByRole('status').filter({ hasText: '1 orders created' }).waitFor()
      await page.getByRole('button', { name: 'Sign out', exact: true }).click()
      await page.getByRole('button', { name: /Atelier Relais/ }).click()
      await page.getByRole('heading', { name: 'Delivery overview' }).waitFor()
      await page.getByText('No deliveries found').waitFor()
      await page.getByRole('button', { name: 'Sign out', exact: true }).click()
      await page.getByRole('button', { name: /Administrator/ }).click()
      await page.getByRole('heading', { name: 'Operations overview' }).waitFor()
      await page.getByRole('button', { name: order.reference, exact: true }).waitFor()
      await mkdir('test-results', { recursive: true })
      await page.screenshot({ path: 'test-results/desktop.png', fullPage: true })
      await page.getByRole('button', { name: 'Dispatch', exact: true }).click()
      await page.getByRole('button', { name: 'New route', exact: true }).click()
      await page.getByLabel('Route name').fill('Browser test route')
      await page.getByLabel('Truck', { exact: true }).selectOption({ label: 'Truck 01' })
      await page.getByLabel('Driver', { exact: true }).selectOption({ label: 'Noah Tremblay' })
      await page.getByRole('button', { name: 'Create route' }).click()
      await page.getByLabel('Unassigned delivery').selectOption(order.id)
      await page.getByRole('button', { name: 'Add stop' }).click()
      await page.getByRole('button', { name: 'Publish route' }).click()
      await page.getByText('Published', { exact: true }).waitFor()
      await page.getByRole('button', { name: 'Sign out', exact: true }).click()
      await page.getByRole('button', { name: /Warehouse Charlie/ }).click()
      await page.getByRole('heading', { name: 'Warehouse' }).waitFor()
      for (const piece of order.packages) {
        await page.getByLabel('Package ID', { exact: true }).fill(piece.reference)
        await page.getByRole('button', { name: 'Find package' }).click()
        await page.getByRole('button', { name: 'Confirm · Receive' }).click()
        await page.getByRole('status').filter({ hasText: piece.reference + ' · Received' }).waitFor()
      }
    } finally {
      await desktop.close()
    }

    const feed = join(temp, 'feed.y4m')
    await cameraFile(feed, order.packages[0].scan_code)
    const mobile = await launch(['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-video-capture=' + feed])
    try {
      const page = await mobile.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 })
      page.on('pageerror', error => failures.push(error.message))
      await page.goto(url)
      await page.getByRole('button', { name: /Driver/ }).click()
      await page.getByRole('button', { name: 'Switch to French' }).click()
      await page.getByRole('heading', { name: 'Mes tournées' }).waitFor()
      assert.equal(await page.locator('html').getAttribute('lang'), 'fr')
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      await page.screenshot({ path: 'test-results/mobile.png', fullPage: true })
      await page.setViewportSize({ width: 320, height: 745 })
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 320))
      await page.setViewportSize({ width: 390, height: 844 })
      await page.getByRole('button', { name: 'Passer à l’anglais' }).click()
      await page.getByRole('button', { name: 'Scan package', exact: true }).click()
      await page.getByRole('button', { name: 'Open camera' }).click()
      await page.getByRole('button', { name: 'Confirm · Load' }).click()
      await page.getByRole('status').filter({ hasText: order.packages[0].reference + ' · Loaded' }).waitFor()
      const offlinePiece = order.packages[1]
      await page.context().setOffline(true)
      await page.getByLabel('Manual package ID').fill(offlinePiece.reference)
      await page.getByRole('button', { name: 'Find package' }).click()
      await page.getByRole('button', { name: 'Queue scan' }).click()
      await page.getByText('1 scans pending server verification').waitFor()
      await page.context().setOffline(false)
      await page.getByRole('region', { name: 'Scan synchronization' }).waitFor({ state: 'hidden' })
      await page.getByLabel('Manual package ID').fill(order.packages[2].reference)
      await page.getByRole('button', { name: 'Find package' }).click()
      await page.getByRole('button', { name: 'Confirm · Load' }).click()
      await page.getByRole('status').filter({ hasText: order.packages[2].reference + ' · Loaded' }).waitFor()
      await page.getByRole('button', { name: 'My routes' }).click()
      await page.getByRole('button', { name: 'Start route' }).click()
      await page.getByText('In progress', { exact: true }).waitFor()
      await page.context().grantPermissions(['geolocation'])
      await page.context().setGeolocation({ latitude: 45.51, longitude: -73.59, accuracy: 15 })
      await page.getByRole('button', { name: 'Start sharing', exact: true }).click()
      await page.getByText('Sharing in the foreground', { exact: true }).waitFor()
      await page.getByRole('button', { name: 'Scan package', exact: true }).click()
      await page.getByRole('button', { name: 'Deliver', exact: true }).click()
      for (const piece of order.packages) {
        await page.getByLabel('Manual package ID').fill(piece.reference)
        await page.getByRole('button', { name: 'Find package' }).click()
        await page.getByRole('button', { name: 'Confirm · Deliver' }).click()
        await page.getByRole('status').filter({ hasText: piece.reference + ' · Verified for delivery' }).waitFor()
      }
      await page.getByRole('button', { name: 'My routes' }).click()
      await page.getByRole('button', { name: 'Stop actions' }).click()
      await page.context().setOffline(true)
      await page.getByText('Report an exception', { exact: true }).click()
      await page.getByLabel('Notes', { exact: true }).fill('Fictional offline exception')
      await page.getByRole('button', { name: 'Send report' }).click()
      await page.getByText('1 delivery proofs and reports pending').waitFor()
      await page.getByText('Complete stop or report failed delivery', { exact: true }).click()
      await page.getByLabel('Delivery picture').setInputFiles({
        name: 'fictional-picture.png', mimeType: 'image/png', buffer: await QRCode.toBuffer('Fictional proof test'),
      })
      await page.getByRole('img', { name: 'Delivery photo preview' }).waitFor()
      const sign = page.getByLabel('Draw customer signature here')
      await sign.scrollIntoViewIfNeeded()
      const area = await sign.boundingBox()
      assert.ok(area)
      await page.mouse.move(area.x + 15, area.y + 30)
      await page.mouse.down()
      await page.mouse.move(area.x + 105, area.y + 48, { steps: 8 })
      await page.mouse.up()
      await page.getByLabel('Signer name').fill('Ari Démo')
      await page.waitForFunction(async () => Boolean(await caches.match('/')))
      await page.getByRole('button', { name: 'Queue delivery outcome' }).click()
      await page.getByText('2 delivery proofs and reports pending').waitFor()
      await page.reload()
      await page.getByRole('heading', { name: 'My routes' }).waitFor()
      await page.getByText('2 delivery proofs and reports pending').waitFor()
      await page.context().setOffline(false)
      await page.getByText('Completed', { exact: true }).waitFor()
      await page.getByRole('button', { name: 'Sign out', exact: true }).click()
      await page.getByRole('button', { name: /Maison Nordique/ }).click()
      await page.getByRole('button', { name: order.reference, exact: true }).click()
      await page.getByRole('img', { name: 'Delivery picture' }).waitFor()
      await page.getByRole('img', { name: 'Customer signature' }).waitFor()
      const trackingPage = await mobile.newPage()
      await trackingPage.goto(tracking)
      await trackingPage.getByText('Delivered', { exact: true }).first().waitFor()
      await trackingPage.close()
    } finally {
      await mobile.close()
    }
    assert.deepEqual(failures, [])
  } finally {
    await new Promise<void>(done => server.close(() => done()))
    await db.close()
    await unlink(join(temp, 'feed.y4m')).catch(() => undefined)
    await rmdir(temp)
  }
})

test('finance dashboard issues an invoice, records a partial payment and shows the retailer balance', { timeout: 80_000 }, async () => {
  const db = await openDatabase()
  const app = createApp(db)
  app.use(express.static(resolve('dist')))
  const server = createServer(app)
  await seedAccounts(db, true)
  await seedOrders(db)
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  const browser = await chromium.launch({ channel: process.env.DELIVERY_BROWSER_CHANNEL || 'chrome',
    ...(process.env.DELIVERY_BROWSER_EXECUTABLE ? { executablePath: process.env.DELIVERY_BROWSER_EXECUTABLE } : {}),
  })
  try {
    const page = await browser.newPage({ viewport: { width: 1290, height: 940 } })
    await page.goto(url)
    await page.getByRole('button', { name: /Administrator/ }).click()
    await page.getByRole('button', { name: 'Finance', exact: true }).click()
    await page.getByRole('heading', { name: 'Finance', exact: true }).waitFor()
    await page.getByText('Cash collected', { exact: true }).waitFor()
    await mkdir('test-results', { recursive: true })
    await page.screenshot({ path: 'test-results/finance-dashboard.png', fullPage: true })
    await page.getByRole('button', { name: 'Invoices', exact: true }).click()
    await page.getByRole('button', { name: 'New invoice', exact: true }).click()
    await page.getByLabel('Retailer', { exact: true }).selectOption({ label: 'Maison Nordique' })
    await page.getByText('ORD-0000001', { exact: true }).waitFor()
    await page.getByRole('button', { name: 'Save draft', exact: true }).click()
    await page.getByRole('button', { name: 'Approve draft', exact: true }).click()
    await page.getByRole('button', { name: 'Issue invoice', exact: true }).click()
    await page.getByRole('heading', { name: /INV-0000001/ }).waitFor()
    const pdf = await page.getByRole('link', { name: 'Invoice PDF' }).getAttribute('href')
    assert.ok(pdf)
    assert.equal((await page.request.get(url + pdf)).headers()['content-type'], 'application/pdf')
    await page.getByText('Record payment', { exact: true }).click()
    await page.getByLabel('Amount CAD', { exact: true }).fill('15')
    await page.getByRole('button', { name: 'Save payment' }).click()
    await page.getByText('$55.00', { exact: true }).waitFor()
    const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
    await mobile.goto(url)
    await mobile.getByRole('button', { name: /Maison Nordique/ }).click()
    await mobile.getByRole('button', { name: 'More', exact: true }).click()
    await mobile.getByRole('button', { name: 'Invoices', exact: true }).click()
    await mobile.getByRole('heading', { name: 'Invoices and statements' }).waitFor()
    await mobile.getByRole('button', { name: /INV-0000001/ }).click()
    await mobile.getByText('$55.00', { exact: true }).waitFor()
    await mobile.getByRole('button', { name: 'Switch to French' }).click()
    await mobile.getByText('Solde à payer', { exact: true }).waitFor()
    assert.equal(await mobile.getByText('Enregistrer un paiement', { exact: true }).count(), 0)
    assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
  } finally {
    await browser.close()
    server.closeAllConnections()
    await new Promise<void>(done => server.close(() => done()))
    await db.close()
  }
})

test('retailer store sandbox feeds the bilingual dispatch planner', { timeout: 70_000 }, async () => {
  const db = await openDatabase()
  const app = createApp(db)
  app.use(express.static(resolve('dist')))
  const server = createServer(app)
  await seedAccounts(db, true)
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  const browser = await chromium.launch({ channel: process.env.DELIVERY_BROWSER_CHANNEL || 'chrome',
    ...(process.env.DELIVERY_BROWSER_EXECUTABLE ? { executablePath: process.env.DELIVERY_BROWSER_EXECUTABLE } : {}),
  })
  try {
    const page = await browser.newPage({ viewport: { width: 1380, height: 900 } })
    const pageErrors: string[] = []
    page.on('pageerror', error => pageErrors.push(error.message))
    await page.goto(url)
    await page.getByRole('button', { name: /Maison Nordique/ }).click()
    await page.getByRole('button', { name: 'Integrations', exact: true }).click()
    await page.getByRole('heading', { name: 'Shopify and WooCommerce' }).waitFor()
    await page.getByLabel('Store name', { exact: true }).fill('Fictional browser store')
    await page.getByLabel('Store domain').fill('browser-store.example.test')
    await page.getByLabel('Pickup name or address').fill('Fictional pickup')
    await page.getByRole('button', { name: 'Save store connection' }).click()
    await page.getByRole('button', { name: 'Hide secret' }).click()
    await page.getByLabel('Fictional order ID').fill('test-' + randomUUID())
    await page.getByRole('button', { name: 'Simulate signed order' }).click()
    await page.getByRole('status').filter({ hasText: 'Imported' }).waitFor()
    await page.getByRole('button', { name: 'Simulate signed order' }).click()
    await page.getByRole('status').filter({ hasText: 'Duplicate ignored' }).waitFor()
    await page.getByRole('button', { name: 'Sign out', exact: true }).click()
    await page.getByRole('button', { name: /Administrator/ }).click()
    await page.getByRole('button', { name: 'Dispatch', exact: true }).click()
    await page.getByRole('button', { name: 'New route', exact: true }).click()
    await page.getByLabel('Route name').fill('Fictional planner route')
    await page.getByLabel('Route date').fill(localDate())
    await page.getByLabel('Truck', { exact: true }).selectOption({ label: 'Truck 01' })
    await page.getByLabel('Driver', { exact: true }).selectOption({ label: 'Noah Tremblay' })
    await page.getByRole('button', { name: 'Create route', exact: true }).click()
    await page.getByText('Intelligent route planner', { exact: true }).click()
    await page.getByText('Montréal · 1 deliveries', { exact: false }).click()
    await page.getByRole('button', { name: 'Select this group' }).click()
    await page.getByRole('button', { name: 'Preview route plan' }).click()
    await page.getByText('Approximate local routing', { exact: true }).waitFor()
    await page.getByRole('button', { name: 'Approve draft plan' }).click()
    await page.getByText(/Route plan approved and saved as a draft/).waitFor()
    await page.getByRole('button', { name: 'Switch to French' }).click()
    await page.getByText('Planification intelligente', { exact: true }).waitFor()
    await page.getByText('Estimation locale approximative', { exact: true }).waitFor()
    assert.deepEqual(pageErrors, [])
  } finally {
    await browser.close()
    server.closeAllConnections()
    await new Promise<void>(done => server.close(() => done()))
    await db.close()
  }
})

test('mobile business site submits partner requests and an owner can approve onboarding', {timeout:70_000}, async()=>{
  const db=await openDatabase()
  const app=createApp(db)
  app.use(express.static(resolve('dist')))
  app.get(['/business','/business/:page','/invite','/reset'],(_req,res)=>res.sendFile(resolve('dist/index.html')))
  const server=createServer(app)
  await seedAccounts(db,true)
  await new Promise<void>(done=>server.listen(0,'127.0.0.1',done))
  const url='http://127.0.0.1:'+(server.address() as AddressInfo).port
  const browser=await chromium.launch({channel:process.env.DELIVERY_BROWSER_CHANNEL||'chrome',
    ...(process.env.DELIVERY_BROWSER_EXECUTABLE?{executablePath:process.env.DELIVERY_BROWSER_EXECUTABLE}:{})})
  try {
    const phone=await browser.newPage({viewport:{width:360,height:800},isMobile:true,hasTouch:true})
    await phone.goto(url+'/business')
    await phone.getByRole('heading',{name:'Delivery services for retailers'}).waitFor()
    assert.ok(await phone.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    await phone.getByRole('link',{name:'Become a retail partner',exact:true}).click()
    await phone.getByRole('button',{name:'Switch to French',exact:true}).click()
    await phone.getByRole('heading',{name:'Devenir partenaire détaillant'}).waitFor()
    await phone.getByLabel('Nom complet').fill('Camille Exemple')
    await phone.getByLabel('Courriel professionnel').fill('camille-onboarding@example.test')
    await phone.getByLabel('Nom de l’entreprise').fill('Fictional Retail Partner')
    await phone.getByLabel('Besoins de livraison').fill('Demande fictive de livraison de mobilier.')
    await phone.getByRole('checkbox',{name:/Vous pouvez utiliser/}).check()
    await phone.getByRole('button',{name:'Envoyer la demande'}).click()
    await phone.getByText('Votre demande a été reçue.',{exact:true}).waitFor()

    const admin=await browser.newPage({viewport:{width:1360,height:900}})
    await admin.goto(url)
    await admin.getByRole('button',{name:/Administrator/}).click()
    await admin.getByRole('button',{name:'System settings',exact:true}).click()
    await admin.getByRole('heading',{name:'System settings',exact:true}).waitFor()
    await admin.getByRole('button',{name:'Inquiries',exact:true}).click()
    await admin.getByText(/Fictional Retail Partner.*Partner application/).click()
    await admin.getByLabel('Decision',{exact:true}).selectOption('approve')
    await admin.getByLabel('Decision reason').fill('Fictional onboarding record validated')
    await admin.getByRole('button',{name:'Save decision'}).click()
    const invite=await admin.getByLabel('Approved retailer invitation link').inputValue()
    assert.match(invite,/\/invite#[\w-]{43}$/)
    const retail=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true})
    await retail.goto(invite)
    await retail.getByLabel('Password',{exact:true}).fill('FictionalPartnerLogin2026!')
    await retail.getByRole('button',{name:'Activate account'}).click()
    await retail.getByText(/Account created/).waitFor()
    await retail.getByLabel('Email address').fill('camille-onboarding@example.test')
    await retail.getByLabel('Password',{exact:true}).fill('FictionalPartnerLogin2026!')
    await retail.getByRole('button',{name:'Sign in',exact:true}).click()
    await retail.getByRole('button',{name:'More',exact:true}).click()
    await retail.getByRole('button',{name:'Retailer setup',exact:true}).filter({visible:true}).click()
    await retail.getByRole('heading',{name:'Retailer setup',exact:true}).waitFor()
    await retail.getByRole('link',{name:'Download Excel template'}).waitFor()
    await retail.getByLabel('Location name',{exact:true}).fill('Fictional Pickup Dock')
    await retail.getByLabel('Street address',{exact:true}).fill('60 rue Exemple')
    await retail.getByLabel('City',{exact:true}).fill('Montréal')
    await retail.getByLabel('Postal code',{exact:true}).fill('H2T 2S8')
    await retail.getByRole('button',{name:'Save pickup location'}).click()
    await retail.getByRole('status').filter({hasText:'Saved.'}).waitFor()
    await retail.getByRole('button',{name:'Create a delivery',exact:true}).click()
    await retail.getByLabel('Saved pickup location').selectOption({label:'Fictional Pickup Dock'})
    assert.match(await retail.getByLabel('Pickup location',{exact:true}).inputValue(),/60 rue Exemple/)
  } finally {
    await browser.close()
    server.closeAllConnections()
    await new Promise<void>(done=>server.close(()=>done()))
    await db.close()
  }
})
