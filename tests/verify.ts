import assert from 'node:assert/strict';
import 'dotenv/config';
import {
  computeOrderReservationPlan,
  DomainError,
  getDashboardMetrics,
  getSettings,
  listActiveSKUs,
  listPackViews,
  matchesPackRule,
  toPackView,
  toSKUView,
} from '../server/repository.ts';
import type { PackRecord, SKURecord } from '../server/types.ts';

function makeFixtureSKUs(): SKURecord[] {
  const now = new Date().toISOString();
  return [
    {
      id: 'sku-mizo-nar',
      skuCode: 'MIZ-NAR-100',
      brand: 'Mizo',
      name: 'Barra Proteica',
      flavor: 'Choco Naranja',
      weightGrams: 100,
      category: 'Barras',
      stockFisico: 20,
      stockReservadoOnline: 2,
      stockEnFeria: 0,
      minStock: 5,
      unitCostCLP: 1100,
      salePriceCLP: 2200,
      expiresAt: '2026-06-01', // Earliest (FEFO #1)
      active: true,
      updatedAt: now,
    },
    {
      id: 'sku-mizo-frut',
      skuCode: 'MIZ-FRU-100',
      brand: 'Mizo',
      name: 'Barra Proteica',
      flavor: 'Frutilla',
      weightGrams: 100,
      category: 'Barras',
      stockFisico: 15,
      stockReservadoOnline: 0,
      stockEnFeria: 5,
      minStock: 5,
      unitCostCLP: 1100,
      salePriceCLP: 2200,
      expiresAt: '2026-09-15', // Later (FEFO #2)
      active: true,
      updatedAt: now,
    },
    {
      id: 'sku-tika-sal',
      skuCode: 'TIK-SAL-90',
      brand: 'Tika',
      name: 'Chips Nativos',
      flavor: 'Sal de Mar',
      weightGrams: 90,
      category: 'Snacks Salados',
      stockFisico: 12,
      stockReservadoOnline: 0,
      stockEnFeria: 0,
      minStock: 4,
      unitCostCLP: 950,
      salePriceCLP: 1990,
      expiresAt: '2026-08-01',
      active: true,
      updatedAt: now,
    },
  ];
}

function makeFixturePack(): PackRecord {
  return {
    id: 'pack-mixto',
    packCode: 'PK-MELI-10',
    name: 'Pack 4 Choco Naranja + 6 Mizo a elección',
    description: 'Mixto fijo + marca',
    salePriceCLP: 18990,
    active: true,
    createdAt: new Date().toISOString(),
    rules: [
      {
        id: 'rule-fixed-nar',
        ruleType: 'sku',
        skuId: 'sku-mizo-nar',
        matchValue: 'Mizo Barra Proteica · Choco Naranja 100g',
        requiredQty: 4,
      },
      {
        id: 'rule-brand-mizo',
        ruleType: 'brand',
        matchValue: 'Mizo',
        requiredQty: 6,
      },
    ],
  };
}

function runUnitTests() {
  const skus = makeFixtureSKUs();
  const pack = makeFixturePack();

  // 1. Disponibilidad real por canal
  const narView = toSKUView(skus[0]);
  const frutView = toSKUView(skus[1]);
  assert.equal(narView.stockDisponible, 18); // 20 - 2 - 0
  assert.equal(frutView.stockDisponible, 10); // 15 - 0 - 5

  // 2. Pack bottleneck & FEFO sort
  assert.equal(matchesPackRule(skus[0], pack.rules[0]), true);
  assert.equal(matchesPackRule(skus[1], pack.rules[0]), false);
  assert.equal(matchesPackRule(skus[1], pack.rules[1]), true);
  assert.equal(matchesPackRule(skus[2], pack.rules[1]), false);

  const packView = toPackView(pack, skus);
  assert.equal(packView.packsDisponibles, 4); // floor(18/4)=4, floor(28/6)=4
  assert.equal(packView.resolvedRules[1].matchingSkus[0].skuId, 'sku-mizo-nar');

  // 3. Reserva explícita válida + carrito multi-ítem + envío + descuento
  const plan = computeOrderReservationPlan({
    allSkus: skus,
    allPacks: [pack],
    defaultReserveMinutes: 30,
    nextSequenceNumber: 7,
    input: {
      channel: 'manual',
      customerName: 'Camila Rojas',
      customerPhone: '+56912345678',
      shippingRegion: 'Metropolitana',
      shippingAddress: 'Colina Centro 123',
      shippingCostCLP: 3990,
      discountCLP: 1000,
      items: [
        {
          itemType: 'pack',
          packId: pack.id,
          quantity: 1,
          autoFill: false,
          selections: [
            { ruleId: 'rule-fixed-nar', skuId: 'sku-mizo-nar', quantity: 4 },
            { ruleId: 'rule-brand-mizo', skuId: 'sku-mizo-nar', quantity: 2 },
            { ruleId: 'rule-brand-mizo', skuId: 'sku-mizo-frut', quantity: 4 },
          ],
        },
        {
          itemType: 'sku',
          skuId: 'sku-tika-sal',
          quantity: 3,
        },
      ],
    },
  });

  // 18990 + (3 * 1990 = 5970) + 3990 - 1000 = 27950
  assert.equal(plan.order.totalCLP, 27950);
  assert.equal(plan.order.shippingCostCLP, 3990);
  assert.equal(plan.order.discountCLP, 1000);
  assert.equal(plan.skuDemand.get('sku-mizo-nar'), 6);
  assert.equal(plan.skuDemand.get('sku-mizo-frut'), 4);
  assert.equal(plan.skuDemand.get('sku-tika-sal'), 3);

  // 4. Surtido automático FEFO: prioriza sku-mizo-nar (vence antes) y derrama a sku-mizo-frut
  const fefoPlan = computeOrderReservationPlan({
    allSkus: skus,
    allPacks: [pack],
    defaultReserveMinutes: 30,
    nextSequenceNumber: 8,
    input: {
      channel: 'whatsapp_bot',
      customerName: 'Bot Test',
      customerPhone: '+56999999999',
      shippingRegion: 'Valparaíso',
      items: [
        {
          itemType: 'pack',
          packId: pack.id,
          quantity: 2, // necesita 8 fijos de nar + 12 de Mizo (quedan 10 de nar + 10 de frut -> toma 10 nar + 2 frut)
          autoFill: true,
        },
      ],
    },
  });
  assert.equal(fefoPlan.skuDemand.get('sku-mizo-nar'), 18); // 8 fijos + 10 FEFO
  assert.equal(fefoPlan.skuDemand.get('sku-mizo-frut'), 2); // derrame exacto

  // 5. Rechazo por marca incorrecta en regla
  assert.throws(
    () =>
      computeOrderReservationPlan({
        allSkus: skus,
        allPacks: [pack],
        defaultReserveMinutes: 30,
        nextSequenceNumber: 9,
        input: {
          channel: 'manual',
          customerName: 'Error Marca',
          customerPhone: '+56911111111',
          shippingRegion: 'Metropolitana',
          items: [
            {
              itemType: 'pack',
              packId: pack.id,
              quantity: 1,
              autoFill: false,
              selections: [
                { ruleId: 'rule-fixed-nar', skuId: 'sku-mizo-nar', quantity: 4 },
                { ruleId: 'rule-brand-mizo', skuId: 'sku-tika-sal', quantity: 6 },
              ],
            },
          ],
        },
      }),
    (err: unknown) => err instanceof DomainError && err.status === 400
  );

  // 6. Rechazo por sobreventa acumulada en el carrito
  assert.throws(
    () =>
      computeOrderReservationPlan({
        allSkus: skus,
        allPacks: [pack],
        defaultReserveMinutes: 30,
        nextSequenceNumber: 10,
        input: {
          channel: 'manual',
          customerName: 'Sobreventa',
          customerPhone: '+56922222222',
          shippingRegion: 'Metropolitana',
          items: [
            { itemType: 'sku', skuId: 'sku-tika-sal', quantity: 8 },
            { itemType: 'sku', skuId: 'sku-tika-sal', quantity: 5 }, // total 13 > 12 disponibles
          ],
        },
      }),
    (err: unknown) => err instanceof DomainError && err.status === 409
  );

  console.log('✓ Unit & Domain tests passed (6/6)');
}

async function runHttpChecks() {
  const baseUrl = process.env.TEST_BASE_URL || 'http://localhost:3000';
  const healthRes = await fetch(`${baseUrl}/api/healthz`);
  assert.equal(healthRes.status, 200);
  const health = (await healthRes.json()) as { status: string; service: string };
  assert.equal(health.status, 'ok');
  assert.equal(health.service, 'melivilu-inventory-api');

  for (const protectedPath of ['/api/skus', '/api/v1/team', '/api/v1/movements', '/api/bot/catalog']) {
    const res = await fetch(`${baseUrl}${protectedPath}`);
    assert.equal(res.status, 401, `Expected 401 on unauthenticated ${protectedPath}, got ${res.status}`);
  }
  console.log('✓ Live HTTP & Auth boundary tests passed (5/5)');
}

async function runDbReadChecks() {
  const [skus, packs, settings, metrics] = await Promise.all([
    listActiveSKUs(),
    listPackViews(true),
    getSettings(),
    getDashboardMetrics({ range: 'month', from: '', to: '' }),
  ]);
  assert.ok(Array.isArray(skus));
  assert.ok(Array.isArray(packs));
  assert.ok(typeof settings.reserveExpirationMinutes === 'number');
  assert.ok(typeof metrics.capitalCostCLP === 'number');
  console.log(`✓ Cloud SQL read checks passed (${skus.length} SKUs, ${packs.length} packs)`);
}

async function main() {
  runUnitTests();
  if (process.env.VERIFY_DB === '1') {
    await runDbReadChecks();
  }
  if (process.env.VERIFY_HTTP === '1') {
    await runHttpChecks();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
