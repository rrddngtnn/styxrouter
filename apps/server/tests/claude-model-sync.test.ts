import { expect, test, mock } from 'bun:test';
import { createProviderConnection, getProviderConnectionById, updateProviderConnection } from '../src/lib/db/providers';
import { getSyncedAvailableModelsForConnection, replaceSyncedAvailableModelsForConnection } from '../src/lib/db/models';
import { isPanelModelDiscoveryEligible, resolveModelDiscoveryCapability } from '../server/modelDiscoveryCapability';

const refresh = mock(async (provider: string, credentials: { connectionId: string }, _log: unknown, _proxy: unknown, persist: (value: object) => Promise<void>) => {
  const updated = { accessToken: 'renewed-fixture', expiresIn: 3600 };
  await persist(updated);
  return updated;
});
const tokens = await import('../open-sse/services/tokenRefresh');
mock.module('../open-sse/services/tokenRefresh.ts', () => ({ ...tokens, getAccessToken: refresh }));
const { createModelSyncApi } = await import('../server/modelSync');
const base = 'claude-opus-5-5';
const create = (name: string, expired = false) => createProviderConnection({
  name, provider: 'claude', authType: 'oauth', isActive: true, accessToken: 'catalog-fixture',
  refreshToken: 'refresh-fixture', expiresAt: new Date(Date.now() + (expired ? -3600000 : 3600000)).toISOString(),
} as any);
const catalog = (id: string) => getSyncedAvailableModelsForConnection('claude', id);
const sync = (id: string, fetcher: (url: unknown, init?: RequestInit) => Promise<Response>) =>
  createModelSyncApi({ fetch: fetcher as typeof fetch }).request(`/providers/${id}/sync-models`, { method: 'POST' });

test('Claude discovery is available for active OAuth connections', async () => {
  expect(await resolveModelDiscoveryCapability('claude')).toBe('may-refresh-credentials');
  expect(isPanelModelDiscoveryEligible('claude', 'oauth', true)).toBe(true);
  expect(isPanelModelDiscoveryEligible('claude', 'oauth', false)).toBe(false);
  expect(isPanelModelDiscoveryEligible('claude', 'api_key', true)).toBe(false);
});

test('Claude sync keeps effort variants only for returned bases and refreshes display names', async () => {
  const { id } = await create('catalog');
  await replaceSyncedAvailableModelsForConnection('claude', id, [base, `${base}-medium`, 'removed', 'removed-high'].map(id => ({ id, name: id })));
  const result = await sync(id, async (url, init) => {
    expect(String(url)).toBe('https://api.anthropic.com/v1/models?limit=1000');
    const headers = new Headers(init?.headers);
    expect(headers.get('authorization')).toBe('Bearer catalog-fixture');
    expect(headers.has('anthropic-version')).toBe(true);
    expect(headers.has('anthropic-beta')).toBe(true);
    return Response.json({ data: [{ id: base, display_name: 'Opus' }, { id: 'new-model' }] });
  });
  expect(result.status).toBe(200);
  expect(refresh).not.toHaveBeenCalled();
  const models = await catalog(id);
  expect(models.map(m => m.id).sort()).toEqual([base, `${base}-medium`, 'new-model']);
  expect(models.find(m => m.id === base)?.name).toBe('Opus');
});

test('expired OAuth connection persists a refreshed token before listing models', async () => {
  const { id } = await create('expired', true);
  const result = await sync(id, async (_, init) => {
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer renewed-fixture');
    expect((await getProviderConnectionById(id))?.accessToken).toBe('renewed-fixture');
    return Response.json({ data: [{ id: base }] });
  });
  expect(result.status).toBe(200);
  expect(refresh.mock.calls.at(-1)?.[0]).toBe('claude');
  expect(refresh.mock.calls.at(-1)?.[1].connectionId).toBe(id);
});

test('failed, empty, malformed or partial Claude responses keep the last good catalog', async () => {
  const { id } = await create('failure');
  await replaceSyncedAvailableModelsForConnection('claude', id, [{ id: base, name: base }]);
  for (const response of [new Response('private detail', { status: 429 }), Response.json({ data: [] }),
    Response.json({ data: [{ id: 'other' }, { id: ' ' }] }), Response.json({ data: [{ id: 'other' }], has_more: true })]) {
    const result = await sync(id, async () => response);
    expect(result.status).toBe(502);
    expect(await result.text()).not.toContain('private detail');
    expect((await catalog(id)).map(m => m.id)).toEqual([base]);
  }
});

test('disabling Claude during discovery prevents publishing', async () => {
  const { id } = await create('race');
  const result = await sync(id, async () => {
    await updateProviderConnection(id, { isActive: false });
    return Response.json({ data: [{ id: base }] });
  });
  expect(result.status).toBe(409);
  expect(await catalog(id)).toEqual([]);
});
