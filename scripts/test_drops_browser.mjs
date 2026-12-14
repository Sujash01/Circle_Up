/**
 * Local Chrome smoke test for the CRM and storefront. All API calls use fixture
 * responses, and external network requests are blocked. PostgreSQL is tested separately.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { createServer } from 'vite';

const origin = 'http://127.0.0.1:5189';
const out = process.env.CIRCLEUP_DROP_SCREENSHOTS || 'audit-report/drop-management';
const now = '2026-12-03T06:30:00.000Z';
const products = [
  { id: randomUUID(), name: 'Forest shoulder bag', productType: 'Pre-Loved', category: 'accessories', image: 'bag-1.webp' },
  { id: randomUUID(), name: 'Cocoa sling bag', productType: 'Fresh Find', category: 'accessories', image: 'bag-3.webp' },
  { id: randomUUID(), name: 'Canvas carryall', productType: 'Pre-Loved', category: 'accessories', image: 'bag-4.webp' },
].map(({ image, ...product }, index) => ({
  ...product, serialNumber: 'CU-BAG-0' + (index + 1), slug: product.name.toLowerCase().replaceAll(' ', '-'),
  condition: index === 1 ? 'Brand New' : 'Mint', stock: index === 1 ? 0 : 1, status: index === 1 ? 'SOLD_OUT' : 'PUBLISHED',
  price: 255000 + index * 7500, sizes: ['One Size'], images: ['/src/assets/' + image], categoryLabel: 'Accessories',
  description: '', categories: ['accessories'], gender: 'Unisex', tags: [], createdAt: now,
}));
const drops = new Map();
let activeId = null;
let schedulingAvailable = true;
const overview = () => ({
  drops: [...drops.values()].map(({ members, ...drop }) => drop),
  schedulingAvailable,
});
function updateDrop(data, existing) {
  const drop = {
    id: existing?.id ?? randomUUID(), status: existing?.status ?? 'DRAFT', version: (existing?.version ?? 0) + 1,
    scheduledAt: null, publishedAt: null, archivedAt: null, scheduleError: null,
    name: data.name, description: data.description, coverImage: data.coverImage,
    members: data.members.map((member) => ({ ...member, product: products.find((product) => product.id === member.productId) })),
  };
  for (const member of drop.members) {
    if (member.staged) member.product.dropStaged = true;
  }
  drops.set(drop.id, drop);
  return drop;
}

async function intercept(request) {
  const url = new URL(request.url());
  if (url.origin !== origin) return request.abort();
  if (!url.pathname.startsWith('/api/')) return request.continue();
  const respond = (data, extras = {}) => request.respond({
    status: 200, contentType: 'application/json', headers: { 'cache-control': 'no-store' },
    body: JSON.stringify({ success: true, data, ...extras }),
  });
  const endpoint = url.pathname.replace(/^\/api(?:\/v1)?/, '');
  const method = request.method();
  if (endpoint === '/admin/auth/me') {
    return respond({ user: { id: randomUUID(), name: 'Local Admin', email: 'admin@example.test', role: 'owner', permissions: [] }, csrfToken: 'local-fixture' });
  }
  if (endpoint === '/admin/products' && method === 'GET') {
    const term = (url.searchParams.get('search') ?? '').toLowerCase();
    const matches = products.filter((product) => (product.name + ' ' + product.serialNumber).toLowerCase().includes(term));
    return respond(matches, { meta: { total: matches.length, hasNext: false } });
  }
  if (endpoint === '/admin/products' && method === 'POST') {
    const payload = JSON.parse(request.postData() ?? '{}');
    assert.equal(payload.status, 'DRAFT');
    assert.equal(payload.stageForDrop, true);
    const { stageForDrop: _stageForDrop, ...fields } = payload;
    const created = { serialNumber: 'CU-NEW-01', productType: 'Pre-Loved', ...fields, id: randomUUID(), dropStaged: true };
    products.push(created);
    return respond(created);
  }
  const releaseMatch = endpoint.match(/^\/admin\/products\/([^/]+)\/release-staging$/);
  if (releaseMatch && method === 'POST') {
    const id = releaseMatch[1];
    const product = products.find((entry) => entry.id === id);
    assert.equal(product.status, 'DRAFT');
    const pending = [...drops.values()].some((drop) =>
      ['DRAFT', 'SCHEDULED'].includes(drop.status) && drop.members.some((member) => member.productId === id && member.staged),
    );
    if (pending) {
      return request.respond({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'DROP_PRODUCT_IN_PENDING_DROP', message: 'This product is still staged in a pending drop.' } }),
      });
    }
    product.dropStaged = false;
    return respond({ id });
  }
  if (endpoint === '/admin/products/bulk' && method === 'POST') {
    const { action, ids } = JSON.parse(request.postData() ?? '{}');
    assert.equal(action, 'publish');
    const selected = products.filter((product) => ids.includes(product.id));
    assert.equal(selected.length, ids.length);
    for (const product of selected) {
      assert.equal(product.dropStaged, false);
      assert.equal(product.status, 'DRAFT');
      product.status = 'PUBLISHED';
    }
    return respond({ modifiedCount: selected.length });
  }
  if (endpoint === '/admin/media/upload' && method === 'POST') {
    const image = origin + '/src/assets/bag-2.webp';
    return respond([{ w800: image, original: image }]);
  }
  if (endpoint === '/admin/drops') {
    if (method === 'GET') return respond(overview());
    return respond({ id: updateDrop(JSON.parse(request.postData() ?? '{}')).id });
  }
  if (endpoint.startsWith('/admin/drops/')) {
    const [, , , id, action] = endpoint.split('/');
    const drop = drops.get(id);
    const data = JSON.parse(request.postData() ?? '{}');
    if (action === 'publish') {
      assert.equal(data.version, drop.version);
      assert.equal(data.expectedActiveId, activeId);
      if (activeId) Object.assign(drops.get(activeId), { status: 'ARCHIVED', archivedAt: now });
      activeId = id;
      Object.assign(drop, { status: 'ACTIVE', publishedAt: now, version: drop.version + 1 });
      return respond({ id });
    }
    if (action === 'schedule') {
      if (!schedulingAvailable) {
        return request.respond({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ error: { code: 'DROP_SCHEDULER_UNAVAILABLE', message: 'Automatic drop scheduling is unavailable. You can publish manually.' } }),
        });
      }
      assert.equal(data.scheduledAt, '2090-12-03T13:00:00.000Z');
      Object.assign(drop, { status: 'SCHEDULED', scheduledAt: data.scheduledAt, version: drop.version + 1 });
      return respond({ id });
    }
    if (method === 'PUT') return respond({ id: updateDrop(data, drop).id });
    if (method === 'DELETE') {
      assert.equal(drop.status, 'DRAFT');
      assert.equal(data.version, drop.version);
      drops.delete(id);
      return respond({ id });
    }
    return respond(drop);
  }
  if (endpoint === '/drops/active') {
    const drop = drops.get(activeId);
    return respond(drop ? { ...drop, products: drop.members.map(({ product }) => product) } : null);
  }
  if (endpoint === '/products') return respond(products.filter((product) => product.status !== 'DRAFT'));
  if (endpoint === '/products/search' || endpoint === '/search') return respond([]);
  if (endpoint === '/homepage') return respond({ collections: {}, categoryTiles: [] });
  return respond({});
}

async function pageFor(browser, viewport) {
  const page = await browser.newPage();
  page.setDefaultNavigationTimeout(60_000);
  await page.setViewport(viewport);
  await page.setRequestInterception(true);
  page.on('request', (request) => { void intercept(request).catch((error) => {
    console.error(error);
    if (!request.isInterceptResolutionHandled()) void request.abort();
  }); });
  page.on('pageerror', (error) => console.error('Page error:', error));
  return page;
}

async function click(page, label) {
  const button = page.locator('::-p-aria(' + label + '[role="button"])');
  const handle = await button.waitHandle();
  try {
    await handle.evaluate((element) => element.scrollIntoView({ block: 'center', inline: 'nearest' }));
    await page.waitForFunction((element) => {
      const rect = element.getBoundingClientRect();
      return element.matches(':enabled') && element.contains(document.elementFromPoint(
        rect.left + rect.width / 2, rect.top + rect.height / 2,
      ));
    }, {}, handle);
    await button.click();
  } finally {
    await handle.dispose();
  }
}
function fill(page, label, value) {
  return page.locator('::-p-aria(' + label + ')').fill(value);
}
function text(page, value) {
  return page.waitForFunction((phrase) => document.body.innerText.includes(phrase), {}, value);
}
async function cardNames(page, expected) {
  await page.waitForFunction((names) => {
    const linkedNames = [...document.querySelectorAll('main a[href^="/product/"]')].map((link) => link.textContent.trim());
    const actual = [...new Set(linkedNames.filter((name) => names.includes(name)))];
    return JSON.stringify(actual) === JSON.stringify(names);
  }, {}, expected);
}
async function screenshot(page, name) {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(out, name + '.png') });
}

function setScheduleTime(page) {
  return page.$eval('input[type="datetime-local"]', (element) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(element, '2090-12-03T18:30');
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

async function verifyStagingRelease(admin) {
  const releasedProducts = ['Removed drop bag', 'Deleted drop bag'].map((name, index) => ({
    ...products[0], id: randomUUID(), serialNumber: 'CU-RELEASE-0' + (index + 1), name,
    slug: name.toLowerCase().replaceAll(' ', '-'), status: 'DRAFT', dropStaged: index === 1,
  }));
  products.push(...releasedProducts);
  await admin.bringToFront();
  await click(admin, 'New drop');
  await fill(admin, 'Drop name', 'Remove staged stock');
  await click(admin, 'Stage Removed drop bag');
  await click(admin, 'Save as draft');
  await text(admin, 'Draft saved.');
  await click(admin, 'Remove Removed drop bag');
  const savedRemoval = admin.waitForResponse((response) =>
    response.request().method() === 'PUT' && new URL(response.url()).pathname.startsWith('/api/admin/drops/'),
  );
  await click(admin, 'Save as draft');
  await savedRemoval;
  await admin.waitForSelector('button[aria-label="Stage Removed drop bag"]:enabled');

  await click(admin, 'New drop');
  await fill(admin, 'Drop name', 'Delete staged stock');
  await click(admin, 'Stage Deleted drop bag');
  await admin.waitForSelector('button[aria-label="Remove Deleted drop bag"]', { visible: true });
  await click(admin, 'Save as draft');
  await admin.waitForFunction(() => document.querySelector('#drop-editor')?.textContent === 'Delete staged stock');
  const draftToDelete = [...drops.values()].find((drop) => drop.name === 'Delete staged stock');
  assert.equal(draftToDelete.members[0]?.productId, releasedProducts[1].id);
  await admin.goto(origin + '/admin/products', { waitUntil: 'domcontentloaded' });
  const pendingResponse = admin.waitForResponse((response) => response.url().includes('/release-staging'), { timeout: 10000 });
  await click(admin, 'Release staging for Deleted drop bag');
  assert.equal((await pendingResponse).status(), 409);
  await text(admin, 'This product is still staged in a pending drop.');
  assert.equal(releasedProducts[1].dropStaged, true);

  await admin.goto(origin + '/admin/drops', { waitUntil: 'domcontentloaded' });
  await admin.locator('::-p-xpath(//button[./span[normalize-space(.)="Delete staged stock"]])').click();
  await click(admin, 'Delete draft');
  await click(admin, 'Delete draft');
  await text(admin, 'Draft deleted.');
  assert.ok(releasedProducts.every((product) => product.status === 'DRAFT' && product.dropStaged));

  await admin.goto(origin + '/admin/products', { waitUntil: 'domcontentloaded' });
  await admin.waitForSelector('button[aria-label="Release staging for Removed drop bag"]', { visible: true });
  await screenshot(admin, 'crm-release-staging');
  for (const product of releasedProducts) {
    await click(admin, 'Release staging for ' + product.name);
    await admin.waitForFunction((name) => !document.querySelector(`button[aria-label="Release staging for ${name}"]`), {}, product.name);
    assert.equal(product.status, 'DRAFT');
    assert.equal(product.dropStaged, false);
    await click(admin, 'Select ' + product.name);
  }
  await click(admin, 'Publish');
  await text(admin, 'applied to 2 items.');
  assert.ok(releasedProducts.every((product) => product.status === 'PUBLISHED'));
  console.log('Chrome verified removal, draft deletion, explicit staging release, and normal CRM publication.');
}

const server = await createServer({
  root: path.resolve('frontend'),
  server: { host: '127.0.0.1', port: 5189, strictPort: true },
});
await mkdir(out, { recursive: true });
await server.listen();
let browser;
try {
  browser = await puppeteer.launch({
    executablePath: process.env.CIRCLEUP_TEST_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true,
    args: ['--no-first-run', '--disable-background-networking', '--disable-features=Translate'],
  });

  const admin = await pageFor(browser, { width: 1440, height: 1000 });
  await admin.goto(origin + '/admin/drops', { waitUntil: 'domcontentloaded' });
  await text(admin, 'New Arrivals is waiting for its first drop.');
  if (process.argv.includes('--release-only')) {
    await verifyStagingRelease(admin);
  } else {
    await click(admin, 'New drop');
    await fill(admin, 'Drop name', 'Winter Edit');
    await fill(admin, 'Description', 'A small collection of everyday bags.');
    await click(admin, 'Create product');
    await text(admin, 'Create Draft Product');
    await click(admin, 'Back to Drop');
    await fill(admin, 'Search products by name or reference code', 'Forest');
    await click(admin, 'Add Forest shoulder bag');
    await fill(admin, 'Search products by name or reference code', 'Cocoa');
    await click(admin, 'Add Cocoa sling bag');
    await admin.evaluate(() => {
      const [first, second] = document.querySelectorAll('[data-drop-index]');
      const handle = first.querySelector('[draggable="true"]');
      const dataTransfer = new DataTransfer();
      handle.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer }));
      second.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer }));
      second.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
      handle.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer }));
    });
    await admin.waitForFunction(() => document.querySelector('[data-drop-index="0"]').textContent.includes('Cocoa sling bag'));
    await click(admin, 'Save as draft');
    await text(admin, 'Draft saved.');
    assert.equal(activeId, null);
    await click(admin, 'Preview');
    await text(admin, 'New Arrivals preview');
    await screenshot(admin, 'crm-preview');
    await click(admin, 'Close dialog');

    const storefront = await pageFor(browser, { width: 1440, height: 1000 });
    await storefront.goto(origin + '/new-arrivals', { waitUntil: 'domcontentloaded' });
    await text(storefront, 'The next drop is coming');
    await admin.bringToFront();
    await click(admin, 'Publish now');
    await click(admin, 'Confirm publication');
    await text(admin, 'Drop published.');
    await text(storefront, 'Winter Edit');
    await cardNames(storefront, ['Cocoa sling bag', 'Forest shoulder bag']);
    await storefront.bringToFront();
    await storefront.waitForFunction(() => {
      const images = [...document.querySelectorAll('main img[src*="/src/assets/bag-"]')];
      return images.length === 2 && images.every((image) => image.complete && image.naturalWidth > 0);
    });
    await screenshot(storefront, 'storefront-new-arrivals');
    await admin.bringToFront();
    await screenshot(admin, 'crm-active-desktop');

    const mobile = await pageFor(browser, { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
    await mobile.goto(origin + '/admin/drops', { waitUntil: 'domcontentloaded' });
    await text(mobile, 'Active drop');
    await click(mobile, 'Open more tools menu');
    await mobile.locator('::-p-aria(Drops[role="link"])').click();
    await click(mobile, 'New drop');
    await fill(mobile, 'Drop name', 'Weekend Edit');
    await click(mobile, 'Add Canvas carryall');
    await click(mobile, 'Add Cocoa sling bag');
    await screenshot(mobile, 'crm-draft-mobile');
    await click(mobile, 'Publish now');
    await text(mobile, 'Weekend Edit will replace Winter Edit');
    await screenshot(mobile, 'crm-confirmation-mobile');
    await click(mobile, 'Confirm publication');
    await text(mobile, 'Drop published.');
    await text(storefront, 'Weekend Edit');
    await cardNames(storefront, ['Canvas carryall', 'Cocoa sling bag']);
    assert.equal(await storefront.evaluate(() => document.body.innerText.includes('Forest shoulder bag')), false);
    assert.equal([...drops.values()].find((drop) => drop.name === 'Winter Edit').status, 'ARCHIVED');
    assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);

    await admin.bringToFront();
    await click(admin, 'New drop');
    await fill(admin, 'Drop name', 'Scheduled Edit');
    await click(admin, 'Add Forest shoulder bag');
    await click(admin, 'Create product');
    await admin.locator('input[placeholder="e.g. Vintage Silk Pleated Midi Skirt"]').fill('Staged weekend bag');
    await admin.locator('input[placeholder="2550"]').fill('2200');
    const fileInput = await admin.waitForSelector('input[type="file"]');
    await fileInput.uploadFile(path.resolve('frontend/src/assets/bag-2.webp'));
    await text(admin, '1 image(s) processed and optimized.');
    await admin.$eval('form', (form) => form.requestSubmit());
    try {
      await admin.waitForFunction(() => document.body.innerText.includes('Staged for this drop'), { timeout: 10000 });
    } catch (error) {
      const formState = await admin.evaluate(() => ({
        invalidFields: [...document.querySelectorAll('form :invalid')].map((input) => input.validationMessage),
        messages: [...document.querySelectorAll('[role="status"], [role="alert"]')].map((item) => item.textContent),
      }));
      throw new Error('Inline product was not staged: ' + JSON.stringify(formState), { cause: error });
    }
    await setScheduleTime(admin);
    await click(admin, 'Schedule drop');
    await click(admin, 'Confirm schedule');
    await text(admin, 'Drop scheduled.');
    const scheduled = [...drops.values()].find((drop) => drop.name === 'Scheduled Edit');
    assert.equal(scheduled.status, 'SCHEDULED');
    assert.equal(scheduled.members.find(({ product }) => product.name === 'Staged weekend bag').staged, true);
    assert.equal(await storefront.evaluate(() => document.body.innerText.includes('Staged weekend bag')), false);

    await click(admin, 'New drop');
    await fill(admin, 'Drop name', 'Manual fallback');
    await click(admin, 'Add Forest shoulder bag');
    await setScheduleTime(admin);
    await click(admin, 'Schedule drop');
    schedulingAvailable = false;
    await click(admin, 'Confirm schedule');
    await text(admin, 'Automatic drop scheduling is unavailable. You can publish manually.');
    assert.equal([...drops.values()].find((drop) => drop.name === 'Manual fallback').status, 'DRAFT');
    await screenshot(admin, 'crm-scheduling-unavailable');
    await click(admin, 'Cancel');
    await click(admin, 'Publish now');
    await click(admin, 'Confirm publication');
    await admin.waitForFunction(() => document.querySelector('section[aria-labelledby="active-drop"] button')?.textContent === 'Manual fallback');
    await storefront.bringToFront();
    await text(storefront, 'Manual fallback');

    await verifyStagingRelease(admin);
  }
} finally {
  await browser?.close();
  await server.close();
}
