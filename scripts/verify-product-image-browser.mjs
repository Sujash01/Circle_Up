import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { tsImport } from 'tsx/esm/api';

const base = new URL(process.env.CIRCLEUP_BROWSER_URL || 'http://127.0.0.1:5174');
assert.ok(['127.0.0.1', 'localhost'].includes(base.hostname), 'Use a local Vite server.');
const screenshots = process.env.CIRCLEUP_BROWSER_SCREENSHOTS || path.join(tmpdir(), 'circleup-product-browser');
await mkdir(screenshots, { recursive: true });
process.env.NODE_ENV = 'test';
const { supabaseCatalogService } = await tsImport('../backend/src/services/supabaseCatalog.service.ts', import.meta.url);

const first = '/assets/rtw-1.jpg';
const second = '/assets/rtw-2.jpg';
const original = (image) => new URL(image + '?original=1', base).href;
const types = ['Handcrafted', 'Rental', 'Fresh Find', 'Pre-Loved'];
const meta = { page: 1, limit: 20, total: 4, totalPages: 1, hasNext: false };
const csrfToken = 'local-fixture-csrf';
const browser = await puppeteer.launch({
  executablePath: process.env.CIRCLEUP_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  args: ['--no-sandbox'],
});

try {
  for (const [device, viewport] of [
    ['desktop', { width: 1440, height: 1000 }],
    ['mobile', { width: 390, height: 844, isMobile: true, hasTouch: true }],
  ]) {
    const rows = types.map((type, index) => ({
      id: `00000000-0000-4000-8000-00000000000${index}`,
      serial_number: `CU-IMG-00${index}`, slug: `product-fixture-${index}`,
      name: `${type} fixture garment`, description: 'Local product image test fixture',
      category: 'womens-one-piece', categories: ['womens-one-piece'], condition: 'Brand New',
      price: 150000, stock: 1, variants: [{ id: 'm', size: 'M', label: 'M', stock: 1 }],
      sizes: ['M'], images: [first, second], product_type: type, status: 'AVAILABLE', tags: [],
      image_details: [
        { url: second, originalUrl: original(second), alt: 'Second garment photo', width: 800, height: 1000 },
        { url: first, originalUrl: original(first), alt: 'First garment photo', focusX: 22, focusY: 37, zoom: 1.3 },
      ],
      updated_at: '2026-11-25T09:00:00Z',
    }));
    const client = {
      from: () => {
        const filters = [];
        let changes;
        const query = {
          eq: (key, value) => { filters.push([key, value]); return query; },
          select: () => query,
          update: (value) => { changes = value; return query; },
          maybeSingle: async () => {
            const row = rows.find((item) => filters.every(([key, value]) => item[key] === value));
            if (row && changes) Object.assign(row, changes);
            return { data: row ? structuredClone(row) : null, error: null };
          },
        };
        return query;
      },
    };
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    await page.setViewport(viewport);
    await page.setRequestInterception(true);
    let directCatalogReads = 0;
    const errors = [];
    page.on('pageerror', (error) => errors.push(error));
    page.on('response', (response) => {
      if (response.status() >= 400 && response.url().startsWith(base.origin)) {
        errors.push(new Error(`${response.status()} ${response.url()}`));
      }
    });
    page.on('request', async (request) => {
      const url = new URL(request.url());
      const json = (data, raw = false) => request.respond({
        status: 200,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' },
        body: JSON.stringify(raw ? data : { success: true, data, meta }),
      });
      try {
        if (url.hostname === '127.0.0.1' && url.pathname === '/rest/v1/products') {
          if (request.method() === 'OPTIONS') return await json(null, true);
          directCatalogReads++;
          assert.ok(url.searchParams.get('select')?.split(',').includes('image_details'));
          return await json(rows, true);
        }
        if (url.origin !== base.origin) return await request.abort();
        if (!url.pathname.startsWith('/api/')) return await request.continue();
        const endpoint = url.pathname.replace(/^\/api(?:\/v1)?/, '');
        if (endpoint === '/admin/auth/me') {
          return await json({ user: { id: 'local-owner', role: 'owner', name: 'Fixture Owner' }, csrfToken });
        }
        const findProduct = /^\/(?:admin\/)?products\/([^/]+)$/.exec(endpoint);
        if (findProduct) {
          const id = decodeURIComponent(findProduct[1]);
          if (request.method() === 'PUT') {
            assert.equal(request.headers()['x-csrf-token'], csrfToken);
            return await json(await supabaseCatalogService.updateProduct(id, JSON.parse(request.postData()), client));
          }
          return await json(await supabaseCatalogService.getAdminProduct(id, client));
        }
        if (endpoint === '/admin/products' || endpoint === '/products') {
          return await json(await Promise.all(rows.map((row) => supabaseCatalogService.getAdminProduct(row.id, client))));
        }
        return await json([]);
      } catch (error) {
        errors.push(error);
        if (!request.isInterceptResolutionHandled()) await request.abort();
      }
    });

    const open = (route) => page.goto(new URL(route, base).href, { waitUntil: 'domcontentloaded' });
    const capture = (name) => page.screenshot({ path: path.join(screenshots, `${device}-${name}.png`) });
    const horizontal = 'input[aria-label="Image 1 horizontal framing"]';
    const saveSelector = 'form button[type="submit"]';
    const press = async (selector) => {
      if (!viewport.hasTouch) return page.locator(selector).click();
      const button = await page.waitForSelector(selector, { visible: true });
      await button.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        if (rect.top < 0 || rect.bottom > innerHeight) el.scrollIntoView({ block: 'center' });
      });
      const position = await button.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        const y = rect.top + rect.height / 2;
        return { x, y, hit: el.contains(document.elementFromPoint(x, y)) };
      });
      assert.ok(position.hit, `Mobile control ${selector} is obscured at ${position.x}, ${position.y}`);
      await page.touchscreen.tap(position.x, position.y);
    };
    for (const row of rows) {
      const edit = `/admin/products/${row.serial_number}/edit`;
      await open(edit);
      await page.waitForSelector(horizontal, { visible: true, timeout: 10000 }).catch(async (error) => {
        await capture('edit-load-error');
        const body = await page.$eval('body', (el) => el.innerText.slice(0, 500));
        throw new Error(`${device} ${edit} at ${page.url()} did not load. ${body} ${errors.join(', ')}`, { cause: error });
      });
      await page.locator('input[placeholder="e.g. Vintage Silk Pleated Midi Skirt"]').fill(row.name + ' edited');
      if (row.product_type === 'Handcrafted') {
        await page.focus(horizontal);
        await page.keyboard.press('ArrowRight');
        await capture('admin-framing');
      }
      if (viewport.hasTouch) {
        await page.focus(saveSelector);
        await page.keyboard.press('Enter');
      } else {
        await press(saveSelector);
      }
      await page.waitForFunction(() => location.pathname === '/admin/products', { timeout: 10000 }).catch(async (error) => {
        const validation = await page.evaluate(() => [
          ...[...document.querySelectorAll('form :invalid')].map((node) => node.validationMessage).filter(Boolean),
          ...[...document.querySelectorAll('[role="alert"],[role="status"]')].map((node) => node.textContent),
        ]);
        throw new Error(`${device} ${row.product_type} save did not finish. Form validation: ${validation.join(', ')}. Errors: ${errors.join(', ')}`, { cause: error });
      });
      assert.equal(row.product_type, types[rows.indexOf(row)]);
      assert.ok(row.name.endsWith(' edited'));
      await open(edit);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector(horizontal);
      assert.equal(await page.$eval(horizontal, (el) => el.value), row.product_type === 'Handcrafted' ? '23' : '22');
      assert.equal(await page.$eval('[aria-label="View original image 1"]', (el) => el.href), original(first));
    }

    const row = rows[0];
    await page.evaluate(async ({ serial, images, csrfToken }) => {
      const response = await fetch(`/api/admin/products/${serial}`, {
        method: 'PUT', headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken },
        body: JSON.stringify({ images }),
      });
      if (!response.ok) throw new Error('Image reorder failed');
    }, { serial: row.serial_number, images: [second, first], csrfToken });
    assert.deepEqual(row.image_details.map((detail) => detail.url), [second, first]);
    assert.equal(row.image_details[1].focusX, 23);

    await open(`/admin/products/${row.serial_number}/edit`);
    await page.waitForSelector(horizontal);
    assert.equal(await page.$eval('[aria-label="View original image 1"]', (el) => el.href), original(second));
    assert.equal(await page.$eval('input[aria-label="Image 2 horizontal framing"]', (el) => el.value), '23');

    await open(`/product/${row.slug}`);
    const primary = 'img[alt$="view 1"]';
    await page.waitForFunction((selector) => {
      const img = document.querySelector(selector);
      return img?.complete && img.naturalWidth;
    }, {}, primary);
    assert.deepEqual(await page.$eval(primary, (img) => [img.getAttribute('src'), img.style.objectPosition, getComputedStyle(img).objectPosition]), [
      second, '', '50% 0%',
    ]);
    await capture('legacy-crop');
    await press('[aria-label="View image 2"]');
    const custom = 'img[alt$="view 2"]';
    assert.deepEqual(await page.$eval(custom, (img) => [img.getAttribute('src'), getComputedStyle(img).objectPosition]), [
      first, '23% 37%',
    ]);
    await press('[aria-label="View full-size product image"]');
    const viewer = '[role="dialog"] img[alt$="full-size view"]';
    await page.waitForFunction((selector) => {
      const img = document.querySelector(selector);
      return img?.complete && img.naturalWidth;
    }, {}, viewer);
    assert.equal(await page.$eval(viewer, (img) => img.currentSrc), original(first));
    await capture('full-image');
    assert.ok(directCatalogReads > 0);
    assert.deepEqual(errors, []);
    console.log(`${device}: saved and reopened framing, preserved four product types, reordered photos, verified the original image and fallback crop.`);
    await context.close();
  }
} finally {
  await browser.close();
}
console.log(`Screenshots: ${screenshots}`);
