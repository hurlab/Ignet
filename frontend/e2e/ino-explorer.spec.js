import { test, expect } from '@playwright/test'

// Every API call is mocked, so these run against any served frontend (a bare
// dev server is enough) and never reach a backend.
// The real API uses the underscore form for class ids (INO_0000001).
const TERMS = [
  { term: 'alpha', ino_id: 'INO:0000001', count: 40 },
  { term: 'beta', ino_id: 'INO:0000002', count: 20 },
  { term: 'gamma', count: 10 },
]

// One gene pair per term, recognisable by its first gene.
const pairsFor = (term) => ({
  total: 1,
  per_page: 50,
  data: [{ gene1: `${term.toUpperCase()}GENE`, gene2: 'TP53', evidence_count: 3, unique_pmids: 2 }],
  examples: [],
})

async function mockApi(page, onGenes = (route, term) => route.fulfill({ json: pairsFor(term) })) {
  await page.route(/googletagmanager\.com|google-analytics\.com/, (route) => route.abort())
  await page.route('**/api/v1/**', (route) => {
    const url = new URL(route.request().url())
    const genes = url.pathname.match(/\/ino\/terms\/([^/]+)\/genes$/)
    if (genes) return onGenes(route, decodeURIComponent(genes[1]), url)
    if (url.pathname.endsWith('/ino/terms')) return route.fulfill({ json: { data: TERMS } })
    return route.fulfill({ json: {} })
  })
}

const cell = (page, gene) => page.getByRole('cell', { name: gene, exact: true })

test('a late response for an earlier term does not replace the newer selection', async ({ page }) => {
  let alphaSent = 0
  let alphaAnswered = 0
  await mockApi(page, async (route, term) => {
    if (term === 'alpha') {
      alphaSent += 1
      await new Promise((resolve) => setTimeout(resolve, 3000))
      await route.fulfill({ json: pairsFor(term) })
      alphaAnswered += 1
      return
    }
    await route.fulfill({ json: pairsFor(term) })
  })

  await page.goto('ino?term=alpha')
  await page.getByRole('button', { name: /^beta/ }).click()
  await expect(cell(page, 'BETAGENE')).toBeVisible()
  expect(alphaAnswered, 'alpha is still pending when beta is shown').toBe(0)

  // The dev build's StrictMode sends the mount request twice; wait for all.
  await expect.poll(() => alphaSent > 0 && alphaAnswered === alphaSent).toBe(true)
  // Two frames so the page has handled the late responses before we look.
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))

  await expect(cell(page, 'BETAGENE')).toBeVisible()
  await expect(cell(page, 'ALPHAGENE')).toHaveCount(0)
})

test('the previous term\'s results are gone while the next one loads and after it fails', async ({ page }) => {
  let failBeta
  const betaHeld = new Promise((resolve) => { failBeta = resolve })
  await mockApi(page, async (route, term) => {
    if (term !== 'beta') return route.fulfill({ json: pairsFor(term) })
    await betaHeld
    await route.fulfill({ status: 500, json: { message: 'boom' } })
  })

  const rows = cell(page, 'ALPHAGENE')
  const pairCount = page.getByText('with this interaction type')
  const exportButton = page.getByRole('button', { name: 'Export CSV' })
  const expectNoResults = async () => {
    await expect(rows).toHaveCount(0)
    await expect(pairCount).toHaveCount(0)
    await expect(exportButton).toHaveCount(0)
  }

  await page.goto('ino?term=alpha')
  await expect(rows).toBeVisible()
  await expect(pairCount).toBeVisible()
  await expect(exportButton).toBeVisible()

  await page.getByRole('button', { name: /^beta/ }).click()
  await expect(page.getByText('Loading gene pairs...')).toBeVisible()
  await expectNoResults()

  failBeta()
  await expect(page.getByText('Error: boom')).toBeVisible()
  await expectNoResults()
})

test('a late failure for an earlier term leaves the newer selection loading', async ({ page }) => {
  // Set window.alphaHandled once the app has finished handling the failed response.
  await page.addInitScript(() => {
    const json = Response.prototype.json
    Response.prototype.json = function () {
      return json.call(this).finally(() => {
        if (!this.url.includes('/ino/terms/alpha/genes')) return
        // A timer fires only after the app's promise handlers have all run.
        setTimeout(() => { window.alphaHandled = true })
      })
    }
  })

  let failAlpha
  let releaseBeta
  const alphaHeld = new Promise((resolve) => { failAlpha = resolve })
  const betaHeld = new Promise((resolve) => { releaseBeta = resolve })
  await mockApi(page, async (route, term) => {
    if (term === 'alpha') {
      await alphaHeld
      return route.fulfill({ status: 500, json: { message: 'boom' } })
    }
    await betaHeld
    await route.fulfill({ json: pairsFor(term) })
  })

  const loading = page.getByText('Loading gene pairs...')
  const error = page.getByText('Error: boom')

  await page.goto('ino')
  await page.getByRole('button', { name: /^alpha/ }).click()
  await page.getByRole('button', { name: /^beta/ }).click()
  await expect(loading).toBeVisible()

  failAlpha()
  await expect.poll(() => page.evaluate(() => window.alphaHandled === true)).toBe(true)
  // Two frames so React has rendered whatever the failure changed.
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))

  await expect(loading).toBeVisible()
  await expect(error).toHaveCount(0)

  releaseBeta()
  await expect(cell(page, 'BETAGENE')).toBeVisible()
  await expect(loading).toHaveCount(0)
  await expect(error).toHaveCount(0)
})

test('Explore links and the explorer carry the ontology class id', async ({ page }) => {
  const requests = []
  await mockApi(page, (route, term, url) => {
    requests.push(url.pathname + url.search)
    return route.fulfill({ json: pairsFor(term) })
  })
  // Requests made while loading `path` (StrictMode may repeat the same one).
  const requestsFor = async (path) => {
    requests.length = 0
    await page.goto(path)
    await expect(cell(page, 'ALPHAGENE')).toBeVisible()
    return [...new Set(requests)]
  }

  await page.goto('explore')
  const withId = '/ignet/ino?term=alpha&ino_id=INO%3A0000001'
  const withoutId = '/ignet/ino?term=gamma'
  await expect(page.getByRole('link', { name: /^alpha/ })).toHaveAttribute('href', withId)
  await expect(page.getByRole('row', { name: /alpha/ }).getByRole('link', { name: 'View' })).toHaveAttribute('href', withId)
  await expect(page.getByRole('link', { name: /^gamma/ })).toHaveAttribute('href', withoutId)
  await expect(page.getByRole('row', { name: /gamma/ }).getByRole('link', { name: 'View' })).toHaveAttribute('href', withoutId)

  expect(await requestsFor('ino?term=alpha&ino_id=INO%3A0000001'))
    .toEqual(['/api/v1/ino/terms/alpha/genes?page=1&ino_id=INO%3A0000001'])
  expect(await requestsFor('ino?term=alpha'))
    .toEqual(['/api/v1/ino/terms/alpha/genes?page=1'])
})
