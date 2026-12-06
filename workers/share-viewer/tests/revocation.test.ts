import assert from 'node:assert/strict';
import { createShareViewer } from '../src/index';
import { BENCHMARK_PROJECT } from '../../../src/engine/referenceCase';
import { calculateProjectFinancialSummary } from '../../../src/engine/financeEngine';

async function main() {
  const rows = new Map<string, string>();
  const kv = {
    get: async (key: string) => rows.get(key) ?? null,
    put: async (key: string, value: string) => { rows.set(key, value); },
    delete: async (key: string) => { rows.delete(key); },
    list: async ({ prefix, cursor }: { prefix: string; cursor?: string }) => {
      const all = [...rows.keys()].filter((k) => k.startsWith(prefix)).sort();
      const offset = cursor ? Number(cursor) : 0;
      const end = Math.min(offset + 50, all.length);
      return {
        keys: all.slice(offset, end).map((name) => ({ name })),
        list_complete: end === all.length,
        cursor: String(end),
      };
    },
  };
  const env: any = { AUTH_API_URL: 'https://auth.example.test', PROPOSALS_KV: kv };

  type AuthMode =
    | { ok: true; userId: string; userName: string; organizationId: string }
    | { ok: false; status: 401 | 403 };
  let authState: AuthMode = { ok: true, userId: 'editor-a', userName: 'Ana', organizationId: 'org-a' };

  const app = createShareViewer(async (input) => {
    const url = String(input);
    assert.ok(url.startsWith('https://auth.example.test/api/auth/'), `unexpected auth URL ${url}`);
    if (!authState.ok) {
      return Response.json({ error: 'Denegado' }, { status: authState.status });
    }
    return Response.json({
      success: true,
      userId: authState.userId,
      userName: authState.userName,
      organizationId: authState.organizationId,
      authors: [{ id: 'editor-a', name: 'Ana' }],
      featurePolicy: { version: 1, settings: { selfConsumptionProjection: false } },
    });
  });

  const authReq = (path: string, method = 'GET', body?: unknown, token = 'signed.session.test') =>
    app.request(`https://worker.example.test${path}`, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }, env);

  const anonReq = (path: string, method = 'GET', body?: unknown) =>
    app.request(`https://worker.example.test${path}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      ...(body ? { body: JSON.stringify(body) } : {}),
    }, env);

  const summary = calculateProjectFinancialSummary(BENCHMARK_PROJECT);
  const makePayload = (clientName: string, companyName = 'Organización Sintética A') => ({
    project: {
      ...BENCHMARK_PROJECT,
      client: { ...BENCHMARK_PROJECT.client, name: clientName },
      customization: {
        ...BENCHMARK_PROJECT.customization,
        companyName,
        companyPhone: '+1 (809) 555-0100',
      },
    },
    summary,
    validityDays: 7,
    calculationSnapshot: {
      mode: 'legacy' as const,
      organizationId: 'org-a',
      policyVersion: 1,
      capturedAt: new Date().toISOString(),
    },
  });

  // 1. Publicar dos enlaces para org-a: uno se revocará y otro quedará vigente (compatibilidad).
  const pub1Res = await authReq('/api/share', 'POST', makePayload('Cliente Revocable QA'));
  assert.equal(pub1Res.status, 200);
  const link1: any = await pub1Res.json();
  assert.ok(link1.success && typeof link1.id === 'string');

  const pub2Res = await authReq('/api/share', 'POST', makePayload('Cliente Vigente QA'));
  assert.equal(pub2Res.status, 200);
  const link2: any = await pub2Res.json();
  assert.ok(link2.success && typeof link2.id === 'string');

  // Enlace heredado (sin calculationSnapshot ni revokedAt, ni entrada previa de historial) para compatibilidad.
  const legacyId = 'legacycompat01';
  rows.set(`proposal:${legacyId}`, JSON.stringify({
    id: legacyId,
    createdAt: new Date(Date.now() - 3600_000).toISOString(),
    expiresAt: new Date(Date.now() + 86400_000).toISOString(),
    validityDays: 1,
    project: { ...BENCHMARK_PROJECT, client: { ...BENCHMARK_PROJECT.client, name: 'Cliente Heredado QA' } },
    summary,
  }));

  // 2. Lectura anónima (sin cookies ni Authorization) del enlace publicado y cabeceras anti-caché.
  const anonPageBefore = await anonReq(`/p/${link1.id}`);
  assert.equal(anonPageBefore.status, 200);
  assert.match(anonPageBefore.headers.get('cache-control') || '', /no-store/i);
  assert.equal(anonPageBefore.headers.get('cdn-cache-control'), 'no-store');
  const htmlBefore = await anonPageBefore.text();
  assert.ok(htmlBefore.includes('Cliente Revocable QA'));

  const anonMetaBefore = await anonReq(`/api/share/${link1.id}`);
  assert.equal(anonMetaBefore.status, 200);

  // 3. CORS preflight incluye DELETE.
  const preflight = await app.request(`https://worker.example.test/api/share/${link1.id}`, {
    method: 'OPTIONS',
    headers: { Origin: 'https://staging.example.test', 'Access-Control-Request-Method': 'DELETE' },
  }, env);
  assert.match(preflight.headers.get('access-control-allow-methods') || '', /DELETE/);

  // 4. Sin autenticación → 401; el enlace sigue sirviéndose.
  const unauthDel = await anonReq(`/api/share/${link1.id}`, 'DELETE');
  assert.equal(unauthDel.status, 401);
  assert.equal((await anonReq(`/p/${link1.id}`)).status, 200);

  // 5. Rol LECTOR (share-authorization devuelve 403) → 403; el enlace sigue sirviéndose.
  authState = { ok: false, status: 403 };
  const viewerDel = await authReq(`/api/share/${link1.id}`, 'DELETE');
  assert.equal(viewerDel.status, 403);
  assert.equal((await anonReq(`/p/${link1.id}`)).status, 200);

  // 6. Otra organización (org-b con permiso de escritura) → 403; no borra ni altera el enlace de org-a.
  authState = { ok: true, userId: 'admin-b', userName: 'Beto', organizationId: 'org-b' };
  const crossOrgDel = await authReq(`/api/share/${link1.id}`, 'DELETE');
  assert.equal(crossOrgDel.status, 403);
  assert.ok(rows.has(`proposal:${link1.id}`), 'cross-org revoke must never delete KV entry');
  assert.equal((await anonReq(`/p/${link1.id}`)).status, 200);

  // Enlace heredado sin propietario de organización no puede ser revocado por un tercero.
  const legacyDel = await authReq(`/api/share/${legacyId}`, 'DELETE');
  assert.equal(legacyDel.status, 403);
  assert.equal((await anonReq(`/p/${legacyId}`)).status, 200);

  // 7. Identificador inválido → 400; inexistente → 404; AUTH_API_URL HTTP (inseguro) → 503.
  authState = { ok: true, userId: 'editor-a', userName: 'Ana', organizationId: 'org-a' };
  assert.equal((await authReq('/api/share/bad!id', 'DELETE')).status, 400);
  assert.equal((await authReq('/api/share/00000000000000000000000000000000', 'DELETE')).status, 404);
  const httpAuthRes = await app.request(`https://worker.example.test/api/share/${link1.id}`, {
    method: 'DELETE',
    headers: { Authorization: 'Bearer signed.session.test' },
  }, { ...env, AUTH_API_URL: 'http://insecure.example.test' });
  assert.equal(httpAuthRes.status, 503, 'HTTPS validation on AUTH_API_URL must remain strict');
  assert.equal((await anonReq(`/p/${link1.id}`)).status, 200);

  // 8. Revocación real por miembro autorizado de org-a → 200, elimina KV, bloquea lecturas posteriores.
  const revokeRes = await authReq(`/api/share/${link1.id}`, 'DELETE');
  assert.equal(revokeRes.status, 200);
  const revokeBody: any = await revokeRes.json();
  assert.equal(revokeBody.success, true);
  assert.equal(revokeBody.id, link1.id);
  assert.equal(revokeBody.revoked, true);
  assert.equal(revokeBody.alreadyRevoked, false);
  assert.ok(Number.isFinite(Date.parse(revokeBody.revokedAt)));
  assert.equal(revokeBody.revokedById, 'editor-a');
  assert.equal(revokeBody.revokedByName, 'Ana');
  assert.ok(!rows.has(`proposal:${link1.id}`), 'servable KV entry must be removed immediately');

  // 9. Rechazo posterior en todas las rutas públicas + anti-caché + estado neutro (sin marca/contacto de otra organización).
  const assertNeutralUnavailableHtml = (html: string, label: string) => {
    assert.ok(html.includes('Propuesta No Disponible'), `${label}: debe mostrar estado neutro`);
    assert.ok(!html.includes('Cliente Revocable QA'), `${label}: no debe filtrar datos de la propuesta`);
    assert.ok(!/electsun/i.test(html), `${label}: no debe mostrar marca de Electsun`);
    assert.ok(!/Organización Sintética A/i.test(html), `${label}: no debe filtrar nombre de la organización`);
    assert.ok(!/378-6590|809|555-0100/.test(html), `${label}: no debe incluir teléfonos`);
    assert.ok(!/wa\.me/i.test(html), `${label}: no debe incluir enlace de contacto externo`);
    assert.ok(!/<img\b/i.test(html), `${label}: no debe incluir logos de otra organización`);
  };

  const anonPageAfter = await anonReq(`/p/${link1.id}`);
  assert.equal(anonPageAfter.status, 404);
  assert.match(anonPageAfter.headers.get('cache-control') || '', /no-store/i);
  assert.equal(anonPageAfter.headers.get('cdn-cache-control'), 'no-store');
  assertNeutralUnavailableHtml(await anonPageAfter.text(), 'revocado');

  // Enlace vencido en KV → también 404 neutro.
  const expiredId = 'expiredneutral01';
  rows.set(`proposal:${expiredId}`, JSON.stringify({
    id: expiredId,
    createdAt: new Date(Date.now() - 10 * 86400_000).toISOString(),
    expiresAt: new Date(Date.now() - 3600_000).toISOString(),
    validityDays: 7,
    project: makePayload('Cliente Vencido QA').project,
    summary,
    publishedBy: { userId: 'editor-a', userName: 'Ana', organizationId: 'org-a' },
  }));
  const expiredPage = await anonReq(`/p/${expiredId}`);
  assert.equal(expiredPage.status, 404);
  assertNeutralUnavailableHtml(await expiredPage.text(), 'vencido');

  // Enlace inexistente e identificador inválido → también 404 neutro.
  const missingPage = await anonReq('/p/00000000000000000000000000000000');
  assert.equal(missingPage.status, 404);
  assertNeutralUnavailableHtml(await missingPage.text(), 'inexistente');

  const invalidPage = await anonReq('/p/bad!id');
  assert.equal(invalidPage.status, 404);
  assertNeutralUnavailableHtml(await invalidPage.text(), 'inválido');

  assert.equal((await anonReq(`/api/share/${link1.id}`)).status, 404);
  const hydrateAfter: any = await (await anonReq('/api/share/hydrate', 'POST', { ids: [link1.id, link2.id, legacyId] })).json();
  assert.equal(hydrateAfter.success, true);
  assert.deepEqual(hydrateAfter.proposals.map((p: any) => p.id).sort(), [legacyId, link2.id].sort());

  // 10. Idempotencia: segunda revocación por la misma organización devuelve 200 con alreadyRevoked: true y conserva revokedAt.
  const revokeAgainRes = await authReq(`/api/share/${link1.id}`, 'DELETE');
  assert.equal(revokeAgainRes.status, 200);
  const revokeAgain: any = await revokeAgainRes.json();
  assert.equal(revokeAgain.success, true);
  assert.equal(revokeAgain.revoked, true);
  assert.equal(revokeAgain.alreadyRevoked, true);
  assert.equal(revokeAgain.revokedAt, revokeBody.revokedAt);

  // 11. Historial de la organización registra revokedAt y no se resucita con history-recover; otra org sigue aislada.
  const historyRes: any = await (await authReq('/api/share/history')).json();
  const entry1 = historyRes.proposals.find((p: any) => p.id === link1.id);
  const entry2 = historyRes.proposals.find((p: any) => p.id === link2.id);
  assert.ok(entry1 && entry1.revokedAt === revokeBody.revokedAt && entry1.revokedByName === 'Ana');
  assert.ok(entry2 && !entry2.revokedAt);

  await authReq('/api/share/history-recover');
  const historyAfterRecover: any = await (await authReq('/api/share/history')).json();
  assert.equal(historyAfterRecover.proposals.find((p: any) => p.id === link1.id)?.revokedAt, revokeBody.revokedAt);

  authState = { ok: true, userId: 'admin-b', userName: 'Beto', organizationId: 'org-b' };
  const foreignHistory: any = await (await authReq('/api/share/history')).json();
  assert.equal(foreignHistory.proposals.length, 0);

  // 12. Compatibilidad con enlaces existentes no revocados (vigente + heredado sin snapshot).
  const activePage = await anonReq(`/p/${link2.id}`);
  assert.equal(activePage.status, 200);
  assert.ok((await activePage.text()).includes('Cliente Vigente QA'));

  const legacyPage = await anonReq(`/p/${legacyId}`);
  assert.equal(legacyPage.status, 200);
  assert.ok((await legacyPage.text()).includes('Cliente Heredado QA'));

  console.log('PASS: publicación, lectura anónima, revocación autenticada e idempotente, rechazo 404/no-store, aislamiento entre organizaciones y compatibilidad con enlaces existentes.');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
