import { test, expect } from '@playwright/test'
test('responsive dashboard, keyboard access, failed release, logs, isolation', async ({ page }) => {
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible()
  await expect(page.getByText('Serving now')).toBeVisible()
  await expect(page.getByText('Revision A', { exact: false }).first()).toBeVisible()
  if (process.env.CAPTURE)
    await page.screenshot({ path: process.env.CAPTURE + '/dashboard.png', fullPage: true })
  await page.getByRole('button', { name: 'New deployment' }).focus()
  await page.keyboard.press('Enter')
  await page.getByText('Revision B', { exact: true }).click()
  await page.getByLabel('I approve this production change').check()
  await page.getByRole('button', { name: 'Deploy revision B' }).click()
  await expect(page.getByRole('heading', { name: 'Deployment logs' })).toBeVisible()
  await expect(page.getByText(/GET \/health returned 503/).first()).toBeVisible()
  await expect(page.getByText(/Serving A/)).toBeVisible()
  await page.getByLabel('Search logs').fill('503')
  await expect(page.locator('.output')).toContainText('503')
  await expect(page.locator('.output')).not.toContainText('Queued')
  await expect(page.getByText('Deployment queued')).toHaveCount(0)
  if (process.env.CAPTURE)
    await page.screenshot({ path: process.env.CAPTURE + '/failed-b.png', fullPage: true })
  await page.getByRole('button', { name: 'Overview' }).click()
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible()
  expect(await page.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(390)
  if (process.env.CAPTURE)
    await page.screenshot({ path: process.env.CAPTURE + '/mobile.png', fullPage: true })
  await page.getByRole('button', { name: 'Open menu' }).click()
  await page.getByRole('button', { name: 'Sign out' }).click()
  await page.getByText(/Alex Chen/).click()
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'New deployment' })).toHaveCount(0)
  expect(errors).toEqual([])
})

test('owner can publish C and roll back to A through the dashboard', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'New deployment' }).click()
  await page.getByText('Revision C', { exact: true }).click()
  await page.getByRole('button', { name: 'Deploy revision C' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.getByLabel('I approve this production change').check()
  await page.getByRole('button', { name: 'Deploy revision C' }).click()
  await expect(page.getByText(/Serving C/)).toBeVisible()
  await page.getByRole('button', { name: 'Overview' }).click()
  await page.getByRole('button', { name: 'Roll back', exact: true }).click()
  await expect(page.getByRole('dialog')).toContainText('Revision A')
  await page.getByLabel('I approve this production change').check()
  await page.getByRole('button', { name: 'Confirm rollback' }).click()
  await expect(page.getByText(/Serving A/)).toBeVisible()
  await expect(page.locator('.output')).toContainText('Build skipped')
  await page.getByRole('button', { name: 'Usage', exact: true }).click()
  await expect(page.getByText('Resident memory')).toBeVisible()
})

test('debounced search, empty state, avatar, optimistic settings with failure recovery and Brotli', async ({
  page,
}) => {
  const js = []
  page.on('response', (res) => {
    if (res.url().includes('/_next/static/') && res.headers()['content-encoding'] === 'br')
      js.push(res.url())
  })
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible()
  expect(js.length).toBeGreaterThan(0)
  await page.getByRole('button', { name: 'Deployments', exact: true }).click()
  const filter = page.getByLabel('Filter deployments')
  await expect(page.locator('.row').first()).toBeVisible()
  const searches = []
  page.on('request', (req) => {
    const term = new URL(req.url()).searchParams.get('q')
    if (term) searches.push(term)
  })
  await filter.pressSequentially('nomatch', { delay: 12 })
  await expect(page.getByText('No matching releases')).toBeVisible()
  expect(searches).toEqual(['nomatch'])
  await page.getByRole('button', { name: 'Clear filter' }).click()
  await expect(page.locator('.row').first()).toBeVisible()
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const box = page.getByRole('checkbox', { name: /Automatically roll back/ })
  await expect(box).not.toBeChecked()
  let reject
  const delayed = new Promise((r) => {
    reject = r
  })
  await page.route(
    '**/api/settings',
    async (route) => {
      await delayed
      await route.fulfill({ status: 503, json: { error: 'Save unavailable' } })
    },
    { times: 1 }
  )
  await box.click()
  await expect(box).toBeChecked()
  await expect(box).toBeDisabled()
  reject()
  await expect(page.getByText('Save unavailable')).toBeVisible()
  await expect(box).not.toBeChecked()
  await box.click()
  await expect(box).toBeEnabled()
  await expect(box).toBeChecked()
  await box.click()
  await expect(box).toBeEnabled()
  const sharp = (await import('sharp')).default
  const buffer = await sharp({ create: { width: 120, height: 120, channels: 3, background: '#1677bb' } })
    .png()
    .toBuffer()
  await page
    .getByLabel('Profile photo')
    .setInputFiles({ name: 'avatar.png', mimeType: 'image/png', buffer })
  await expect(page.locator('.avatar img')).toHaveAttribute('loading', 'lazy')
  await expect.poll(() => page.locator('.avatar img').evaluate((el) => el.naturalWidth)).toBe(96)
  await page.getByRole('button', { name: 'Remove photo' }).click()
  await expect(page.locator('.avatar img')).toHaveCount(0)
  await page.getByRole('button', { name: 'Deployments', exact: true }).click()
  await page.setViewportSize({ width: 360, height: 800 })
  await expect(page.locator('.row').first()).toBeVisible()
  expect(await page.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(360)
})
