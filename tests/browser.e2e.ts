import assert from 'node:assert/strict'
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
import { createApp } from '../server/app.ts'
import { seedAccounts } from '../server/auth.ts'
import { openDatabase } from '../server/db.ts'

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

test('desktop order, labels, dispatch and mobile camera workflow', { timeout: 120_000 }, async () => {
  const db = await openDatabase()
  const temp = await mkdtemp(join(tmpdir(), 'delivery-os-camera-'))
  const app = createApp(db)
  app.use(express.static(resolve('dist')))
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
      for (const piece of order.packages.slice(1)) {
        await page.getByLabel('Manual package ID').fill(piece.reference)
        await page.getByRole('button', { name: 'Find package' }).click()
        await page.getByRole('button', { name: 'Confirm · Load' }).click()
        await page.getByRole('status').filter({ hasText: piece.reference + ' · Loaded' }).waitFor()
      }
      await page.getByRole('button', { name: 'My routes' }).click()
      await page.getByRole('button', { name: 'Start route' }).click()
      await page.getByText('In progress', { exact: true }).waitFor()
      await page.getByRole('button', { name: 'Scan package', exact: true }).click()
      await page.getByRole('button', { name: 'Deliver', exact: true }).click()
      for (const piece of order.packages) {
        await page.getByLabel('Manual package ID').fill(piece.reference)
        await page.getByRole('button', { name: 'Find package' }).click()
        await page.getByRole('button', { name: 'Confirm · Deliver' }).click()
        await page.getByRole('status').filter({ hasText: piece.reference + ' · Delivered' }).waitFor()
      }
      await page.getByText('Completed', { exact: true }).waitFor()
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
