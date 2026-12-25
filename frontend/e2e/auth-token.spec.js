// The API is mocked, but the app under test comes from E2E_BASE_URL, which
// defaults to the deployed site (playwright.config.js). To test a working tree,
// run `npx vite --port 4302 --strictPort` in frontend/, then:
//   E2E_BASE_URL=http://localhost:4302/ignet npx playwright test e2e/auth-token.spec.js --reporter=list
import { test, expect } from '@playwright/test'

// What AuthContext does with a stored token and the result of the profile check
// on page load. No backend and no account are needed.
const OLD_TOKEN = 'old-mock-token'
const NEW_TOKEN = 'new-mock-token'

// Seeds the stored token, and counts (per status) the profile responses the app
// has finished handling, so assertions cannot run before the app has reacted.
async function setup(page, profile) {
  // Keep test runs out of the real analytics property
  await page.route(/googletagmanager\.com|google-analytics\.com/, (route) => route.abort())
  await page.addInitScript((token) => {
    // Init scripts run on every navigation; seed only on the first one.
    if (!sessionStorage.getItem('seeded')) {
      sessionStorage.setItem('seeded', '1')
      localStorage.setItem('ignet_token', token)
    }

    window.profileHandled = {}
    const json = Response.prototype.json
    Response.prototype.json = function () {
      return json.call(this).finally(() => {
        if (!this.url.endsWith('/user/profile')) return
        // A timer fires only after the app's promise handlers have all run.
        setTimeout(() => {
          window.profileHandled[this.status] = (window.profileHandled[this.status] ?? 0) + 1
        })
      })
    }
  }, OLD_TOKEN)

  await page.route('**/api/v1/**', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/user/profile')) return profile(route)
    if (path.endsWith('/auth/login')) return route.fulfill({ json: { token: NEW_TOKEN } })
    return route.fulfill({ json: {} })
  })
}

const storedToken = (page) => page.evaluate(() => localStorage.getItem('ignet_token'))
const handled = (page, status) => page.evaluate((s) => window.profileHandled[s] ?? 0, status)

test('a server error during the profile check keeps the stored token', async ({ page }) => {
  await setup(page, (route) => route.fulfill({ status: 500, json: { message: 'Server error' } }))

  await page.goto('login')
  await expect.poll(() => handled(page, 500)).toBeGreaterThan(0)

  await expect.poll(() => storedToken(page)).toBe(OLD_TOKEN)
})

test('a 401 from the profile check removes the stored token', async ({ page }) => {
  await setup(page, (route) => route.fulfill({ status: 401, json: { message: 'Token expired' } }))

  await page.goto('login')

  await expect.poll(() => storedToken(page)).toBeNull()
})

test('a late 401 for the old token does not delete the token from a newer sign-in', async ({ page }) => {
  // Hold every check of the old token (StrictMode sends two in dev) until the
  // sign-in has completed.
  let release
  const signedIn = new Promise((resolve) => { release = resolve })
  let staleChecks = 0

  await setup(page, async (route) => {
    if (route.request().headers().authorization === `Bearer ${NEW_TOKEN}`) {
      return route.fulfill({ json: { username: 'mockuser' } })
    }
    staleChecks += 1
    await signedIn
    return route.fulfill({ status: 401, json: { message: 'Token expired' } })
  })

  // The header button is the app-wide "signed in" signal.
  const signOut = page.getByRole('banner').getByRole('button', { name: 'Sign Out' })

  await page.goto('login')
  await page.getByLabel('Email').fill('mock@example.com')
  await page.getByLabel('Password').fill('mock-password')
  await page.getByRole('tabpanel').getByRole('button', { name: 'Sign In' }).click()
  await expect(signOut).toBeVisible()
  await expect.poll(() => storedToken(page)).toBe(NEW_TOKEN)

  expect(staleChecks, 'old-token checks still in flight').toBeGreaterThan(0)
  release()
  await expect.poll(() => handled(page, 401)).toBe(staleChecks)

  await expect.poll(() => storedToken(page)).toBe(NEW_TOKEN)
  await expect(signOut).toBeVisible()
})

test('a late 200 for the old token does not replace the newer user', async ({ page }) => {
  let release
  const signedIn = new Promise((resolve) => { release = resolve })
  let staleChecks = 0

  await setup(page, async (route) => {
    if (route.request().headers().authorization === `Bearer ${NEW_TOKEN}`) {
      return route.fulfill({ json: { username: 'mockuser' } })
    }
    staleChecks += 1
    await signedIn
    return route.fulfill({ json: { username: 'olduser' } })
  })

  const banner = page.getByRole('banner')

  await page.goto('login')
  await page.getByLabel('Email').fill('mock@example.com')
  await page.getByLabel('Password').fill('mock-password')
  await page.getByRole('tabpanel').getByRole('button', { name: 'Sign In' }).click()
  await expect(banner.getByText('mockuser')).toBeVisible()

  expect(staleChecks, 'old-token checks still in flight').toBeGreaterThan(0)
  release()
  // The sign-in's own profile call plus every held one.
  await expect.poll(() => handled(page, 200)).toBe(staleChecks + 1)

  await expect(banner.getByText('mockuser')).toBeVisible()
  await expect(banner.getByText('olduser')).toHaveCount(0)
  await expect.poll(() => storedToken(page)).toBe(NEW_TOKEN)
})
