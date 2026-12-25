import { test, expect } from '@playwright/test'

// Header nav dropdown behaviour. Every API call is mocked, so this can run
// against a local dev server (E2E_BASE_URL=http://localhost:<port>/ignet).
test.use({ viewport: { width: 1440, height: 1000 } })

test.beforeEach(async ({ page }) => {
  // Keep test runs out of the real analytics property
  await page.route(/googletagmanager\.com|google-analytics\.com/, (route) => route.abort())
  await page.route('**/api/v1/**', (route) => route.fulfill({ json: {} }))
  await page.goto('./')
})

function genesMenu(page) {
  const header = page.getByRole('banner')
  const menu = header.getByRole('menu', { name: 'Genes' })
  return {
    trigger: header.getByRole('button', { name: 'Genes' }),
    menu,
    firstItem: menu.getByRole('menuitem').first(),
  }
}

// Let React flush the effects of the last render, so that "focus did not move"
// is not asserted before the focus effect had a chance to run.
function nextFrames(page) {
  return page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
}

// Move the mouse well below the header, then onto the trigger.
async function hoverFromOutside(page, trigger) {
  await page.mouse.move(700, 700)
  await trigger.hover()
}

async function expectHoverOpenKeepsFocus(page) {
  const { trigger, menu } = genesMenu(page)
  await hoverFromOutside(page, trigger)
  await expect(menu).toBeVisible()
  await nextFrames(page)
  await expect(menu.locator(':focus')).toHaveCount(0)
  await expect(trigger).toBeFocused()
}

test('closing with Enter on the trigger does not make the next hover steal focus', async ({ page }) => {
  const { trigger, menu, firstItem } = genesMenu(page)

  await trigger.press('Enter')
  await expect(firstItem).toBeFocused()

  await page.keyboard.press('Shift+Tab')
  await expect(trigger).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(menu).toHaveCount(0)

  await expectHoverOpenKeepsFocus(page)
})

test('ArrowDown on an already open menu does not make the next hover steal focus', async ({ page }) => {
  const { trigger, menu, firstItem } = genesMenu(page)

  await trigger.press('Enter')
  await expect(firstItem).toBeFocused()

  await page.keyboard.press('Shift+Tab')
  await expect(trigger).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)

  await expectHoverOpenKeepsFocus(page)
})

for (const key of ['Enter', 'Space', 'ArrowDown']) {
  test(`opening with ${key} moves focus to the first menu item`, async ({ page }) => {
    const { trigger, menu, firstItem } = genesMenu(page)

    await trigger.press(key)
    await expect(menu).toBeVisible()
    await expect(firstItem).toBeFocused()
  })
}

test('picking a menu item navigates and leaves the menu closed', async ({ page }) => {
  const { trigger, menu, firstItem } = genesMenu(page)

  // Picked by keyboard so the mouse never enters the dropdown: mouse-leave
  // cannot be what closes the menu here.
  await trigger.press('Enter')
  await expect(firstItem).toBeFocused()
  await page.keyboard.press('Enter')

  await expect(page).toHaveURL(/\/ignet\/gene$/)
  await page.mouse.move(700, 700)
  await expect(menu).toHaveCount(0)
  await expect(trigger).toHaveAttribute('aria-expanded', 'false')
})
