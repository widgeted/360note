import { test, expect, type Page, type APIRequestContext } from '@playwright/test';
import { deleteNoteViaApi, ensureE2EUser, hasE2EConfig, loginViaUI, type E2ECredentials } from './helpers';

let credentials: E2ECredentials;

test.beforeAll(async ({ request }) => {
  if (!hasE2EConfig()) return;
  credentials = await ensureE2EUser(request);
});

test.beforeEach(async ({ page }) => {
  test.skip(!hasE2EConfig(), 'Set E2E_DATABASE_URL or E2E_EMAIL/E2E_PASSWORD for isolated E2E tests.');
  await loginViaUI(page, credentials);
});

async function cleanupCreatedNote(request: APIRequestContext, noteId: string) {
  await deleteNoteViaApi(request, noteId);
}

test('desktop: create, edit, reload and search a note', async ({ page }) => {
  const stamp = Date.now();
  const title = `E2E note ${stamp}`;
  await page.goto('/app/new');
  await page.waitForURL(/\/app\/note\/[0-9a-f-]+$/);
  const noteId = page.url().split('/').pop()!;

  await page.locator('.note-title-input').fill(title);
  await page.locator('.ProseMirror').click();
  const bodyText = 'A short Playwright body that survives reload.';
  const saved = page.waitForResponse((response) => (
    response.url().includes(`/api/notes/${noteId}`)
    && response.request().method() === 'PATCH'
    && (response.request().postData() ?? '').includes(bodyText)
  ));
  await page.keyboard.type(bodyText);
  await saved;
  await expect(page.locator('.topbar-save')).toHaveAttribute('aria-label', /已保存|Saved/, { timeout: 10_000 });
  await page.reload();
  await expect(page.locator('.note-title-input')).toHaveValue(title);
  await expect(page.locator('.ProseMirror')).toContainText('A short Playwright body');

  await page.keyboard.press('Control+k');
  await page.locator('.cmdk-input').fill(title);
  await expect(page.locator('.cmdk')).toContainText(title);

  await page.keyboard.press('Escape');
  await cleanupCreatedNote(page.request, noteId);
});

test('mobile: core editor controls fit without horizontal overflow', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/app/new');
  await page.waitForURL(/\/app\/note\/[0-9a-f-]+$/);
  const noteId = page.url().split('/').pop()!;
  await page.locator('.note-title-input').fill(`Mobile ${Date.now()}`);
  await page.waitForTimeout(700);
  const toolbar = page.locator('.editor-toolbar');
  await expect(toolbar).toBeVisible();
  const toolbarBox = await toolbar.boundingBox();
  expect(toolbarBox).not.toBeNull();
  expect(toolbarBox!.width).toBeLessThanOrEqual(390);
  const more = page.getByRole('button', { name: /More formatting|更多格式/i });
  if (await more.count()) {
    await more.click();
    await expect(page.getByRole('menuitem', { name: /Clear formatting|清除格式/i })).toBeVisible();
    await page.keyboard.press('Escape');
  }
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  expect(overflow).toBe(false);
  await cleanupCreatedNote(page.request, noteId);
});

test('saved view restores search scope and can be deleted', async ({ page }) => {
  const stamp = Date.now();
  const title = `View note ${stamp}`;
  const token = `VIEWKEY${stamp}`;
  const workspaceId = (await (await page.request.get('/api/auth/me')).json()).workspaces.find((entry: { kind: string }) => entry.kind === 'personal')?.id
    ?? (await (await page.request.get('/api/auth/me')).json()).workspaces[0].id;
  const created = await page.request.post('/api/notes', {
    headers: { 'x-360note-csrf': '1' },
    data: { workspaceId, title, contentMd: `# ${title}\n\n${token} body text` },
  });
  expect(created.ok()).toBe(true);
  const noteId = (await created.json()).note.id as string;
  try {
    await page.goto('/app');
    const input = page.locator('.note-search-input');
    await input.fill(token);
    await expect(page.locator('.note-item', { hasText: title })).toBeVisible({ timeout: 10_000 });
    await page.getByRole('button', { name: '搜索视图' }).click();
    await page.getByRole('menuitem', { name: '保存当前搜索/筛选' }).click();
    await page.locator('#save-view-name').fill(`视图 ${stamp}`);
    await page.getByRole('button', { name: '保存视图' }).click();
    await expect(page.locator('.list-context-bar')).toContainText(`视图：视图 ${stamp}`);
    // Leave the view, then restore it from the saved views menu.
    await input.fill('');
    await page.getByRole('button', { name: '搜索视图' }).click();
    await page.getByRole('menuitem', { name: new RegExp(`^视图 ${stamp}( ✓)?$`) }).click();
    await expect(input).toHaveValue(token);
    await expect(page.locator('.note-item', { hasText: title })).toBeVisible({ timeout: 10_000 });
    await page.getByRole('button', { name: '搜索视图' }).click();
    await page.getByRole('menuitem', { name: `删除视图“视图 ${stamp}”` }).click();
    await expect(page.locator('.list-context-bar')).not.toContainText(`视图：视图 ${stamp}`);
  } finally {
    await cleanupCreatedNote(page.request, noteId);
  }
});

test('batch replace preview, apply and undo only touches selected notes', async ({ page }) => {
  const stamp = Date.now();
  const workspaceId = (await (await page.request.get('/api/auth/me')).json()).workspaces.find((entry: { kind: string }) => entry.kind === 'personal')?.id
    ?? (await (await page.request.get('/api/auth/me')).json()).workspaces[0].id;
  const create = (title: string, body: string) => page.request.post('/api/notes', {
    headers: { 'x-360note-csrf': '1' },
    data: { workspaceId, title, contentMd: `# ${title}\n\n${body}` },
  }).then(async (response) => {
    expect(response.ok()).toBe(true);
    return (await response.json()).note.id as string;
  });
  const token = `BATCHTOKEN${stamp}`;
  const replacement = `REPLACED${stamp}`;
  const titleA = `Batch A ${stamp}`;
  const titleB = `Batch B ${stamp}`;
  const noteA = await create(titleA, `First ${token} paragraph`);
  const noteB = await create(titleB, `Second ${token} paragraph`);
  try {
    await page.goto('/app');
    await page.getByRole('button', { name: '批量选择' }).click();
    await page.locator('.note-item', { hasText: titleA }).click();
    await page.locator('.note-item', { hasText: titleB }).click();
    await expect(page.locator('.selection-count')).toContainText('已选择 2 项');
    await page.getByRole('button', { name: '批量操作' }).click();
    await page.getByRole('menuitem', { name: '查找并替换' }).click();
    await page.locator('#batch-find').fill(token);
    await page.locator('#batch-replace-with').fill(replacement);
    const previewResponse = page.waitForResponse((response) => response.url().includes('/api/notes/batch-replace/preview'));
    await page.getByRole('button', { name: '预览替换' }).click();
    const preview = await previewResponse;
    expect(preview.status(), await preview.text()).toBe(200);
    const previewBody = await preview.json();
    expect(previewBody.totalNotes).toBe(2);
    expect(previewBody.totalMatches).toBe(2);
    await expect(page.getByText(/将在\s*2\s*篇笔记中替换\s*2\s*处/)).toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: '应用替换' }).click();
    await expect(page.getByText(`已替换 2 篇笔记中的 2 处内容。`)).toBeVisible({ timeout: 10_000 });
    const updatedA = await (await page.request.get(`/api/notes/${noteA}`)).json();
    expect(updatedA.note.contentMd).toContain(replacement);
    await page.getByRole('button', { name: '撤销本次替换' }).click();
    await expect(page.getByText(`已替换 2 篇笔记中的 2 处内容。`)).not.toBeVisible({ timeout: 10_000 });
    const restoredA = await (await page.request.get(`/api/notes/${noteA}`)).json();
    expect(restoredA.note.contentMd).toContain(token);
  } finally {
    await deleteNoteViaApi(page.request, noteA).catch(() => {});
    await deleteNoteViaApi(page.request, noteB).catch(() => {});
  }
});

test('snapshot share stays fixed until explicitly updated', async ({ page }) => {
  const stamp = Date.now();
  const workspaceId = (await (await page.request.get('/api/auth/me')).json()).workspaces.find((entry: { kind: string }) => entry.kind === 'personal')?.id
    ?? (await (await page.request.get('/api/auth/me')).json()).workspaces[0].id;
  const title = `Snapshot note ${stamp}`;
  const created = await page.request.post('/api/notes', {
    headers: { 'x-360note-csrf': '1' },
    data: { workspaceId, title, contentMd: `# ${title}\n\nSNAP-ORIGINAL-${stamp}` },
  });
  expect(created.ok()).toBe(true);
  const note = (await created.json()).note;
  try {
    await page.goto(`/app/note/${note.id}`);
    await expect(page.locator('.note-title-input')).toHaveValue(title);
    await page.getByTitle(/^(分享|Share)$/).click();
    await expect(page.getByRole('checkbox')).toBeChecked();
    await page.getByRole('button', { name: '创建分享链接' }).click();
    const linkInput = page.locator('.share-link-box input');
    await expect(linkInput).toBeVisible({ timeout: 10_000 });
    const shareUrl = await linkInput.inputValue();
    expect(shareUrl).toContain('/s/');
    const initial = await page.request.get(shareUrl);
    expect(await initial.text()).toContain(`SNAP-ORIGINAL-${stamp}`);

    const current = await (await page.request.get(`/api/notes/${note.id}`)).json();
    const patched = await page.request.patch(`/api/notes/${note.id}`, {
      headers: { 'x-360note-csrf': '1' },
      data: { baseVersion: current.note.version, contentMd: `# ${title}\n\nSNAP-EDITED-${stamp}` },
    });
    expect(patched.ok()).toBe(true);
    const stillOriginal = await page.request.get(shareUrl);
    expect(await stillOriginal.text()).toContain(`SNAP-ORIGINAL-${stamp}`);
    expect(await stillOriginal.text()).not.toContain(`SNAP-EDITED-${stamp}`);

    await page.getByRole('button', { name: '更新快照' }).first().click();
    await page.getByRole('button', { name: '更新快照' }).last().click();
    await expect.poll(async () => (await (await page.request.get(shareUrl)).text()).includes(`SNAP-EDITED-${stamp}`), { timeout: 10_000 }).toBe(true);
  } finally {
    const shares = await (await page.request.get(`/api/notes/${note.id}/shares`)).json().catch(() => ({ shares: [] }));
    for (const share of shares.shares ?? []) {
      await page.request.delete(`/api/shares/${share.id}`, { headers: { 'x-360note-csrf': '1' } }).catch(() => {});
      await page.request.delete(`/api/shares/${share.id}/permanent`, { headers: { 'x-360note-csrf': '1' } }).catch(() => {});
    }
    await deleteNoteViaApi(page.request, note.id).catch(() => {});
  }
});

test('PWA offline shell loads cached note without network', async ({ page, context }) => {
  const stamp = Date.now();
  const title = `Offline note ${stamp}`;
  const body = `OFFLINE-BODY-${stamp}`;
  await page.goto('/app/new');
  await page.waitForURL(/\/app\/note\/[0-9a-f-]+$/);
  const noteId = page.url().split('/').pop()!;
  try {
    await page.locator('.note-title-input').fill(title);
    await page.locator('.ProseMirror').click();
    const savedBody = page.waitForResponse((response) => (
      response.url().includes(`/api/notes/${noteId}`)
      && response.request().method() === 'PATCH'
      && (response.request().postData() ?? '').includes(body)
    ));
    await page.keyboard.type(body);
    await savedBody;
    await expect(page.locator('.topbar-save')).toHaveAttribute('aria-label', /已保存|Saved/, { timeout: 10_000 });
    await page.waitForTimeout(300);
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) {
        await new Promise<void>((resolve) => {
          navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true });
          setTimeout(resolve, 3000);
        });
      }
    });
    if (!(await page.evaluate(() => Boolean(navigator.serviceWorker.controller)))) {
      await page.reload();
      await expect(page.locator('.note-title-input')).toHaveValue(title);
    }
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), undefined, { timeout: 15_000 });
    // Reload once online so the shell and assets are served through the SW.
    await page.reload();
    await expect(page.locator('.note-title-input')).toHaveValue(title);
    await context.setOffline(true);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.locator('.note-title-input')).toHaveValue(title, { timeout: 15_000 });
    await expect(page.locator('.ProseMirror')).toContainText(body);
  } finally {
    await context.setOffline(false).catch(() => {});
    await deleteNoteViaApi(page.request, noteId).catch(() => {});
  }
});
