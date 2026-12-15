import assert from 'node:assert/strict';
import 'dotenv/config';
import {
  computeOrderReservationPlan,
  computePOSSalePlan,
  DomainError,
  getDashboardMetrics,
  getSettings,
  listActiveSKUs,
  listPackViews,
  listPOSSales,
  matchesPackRule,
  planBulkSKUImport,
  toPackView,
  toSKUView,
} from '../server/repository.ts';
import {
  buildCriticalErrorEntry,
  listCriticalErrorLogs,
  sanitizePageUrl,
  scrubSensitiveText,
} from '../server/errorLogger.ts';
import {
  hashBotToken,
  maskBotToken,
  timingSafeEqualStrings,
} from '../server/botToken.ts';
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

  // 7. Grupo combinado multi-marca ("Entre Mizo y Tika") con reparto flexible de sabores
  const comboPack: PackRecord = {
    id: 'pack-combo-mt',
    packCode: 'PK-COMBO-15',
    name: '15 unidades entre Mizo y Tika',
    description: 'Grupo combinado multi-marca',
    salePriceCLP: 24990,
    active: true,
    createdAt: new Date().toISOString(),
    rules: [
      {
        id: 'rule-mt-15',
        ruleType: 'brand',
        label: '15 unidades entre Mizo y Tika',
        matchValue: 'Mizo + Tika',
        matchValues: ['Mizo', 'Tika'],
        allowedSkuIds: [],
        requiredQty: 15,
      },
    ],
  };
  const comboView = toPackView(comboPack, skus);
  assert.equal(comboView.resolvedRules[0].matchingSkus.length, 3);
  assert.equal(comboView.packsDisponibles, Math.floor((18 + 10 + 12) / 15));

  const comboPlan = computeOrderReservationPlan({
    allSkus: skus,
    allPacks: [comboPack],
    defaultReserveMinutes: 30,
    nextSequenceNumber: 11,
    input: {
      channel: 'manual',
      customerName: 'Cliente Combo',
      customerPhone: '+56933333333',
      shippingRegion: 'Metropolitana',
      items: [
        {
          itemType: 'pack',
          packId: comboPack.id,
          quantity: 1,
          autoFill: false,
          selections: [
            { ruleId: 'rule-mt-15', skuId: 'sku-mizo-nar', quantity: 10 },
            { ruleId: 'rule-mt-15', skuId: 'sku-tika-sal', quantity: 5 },
          ],
        },
      ],
    },
  });
  assert.equal(comboPlan.skuDemand.get('sku-mizo-nar'), 10);
  assert.equal(comboPlan.skuDemand.get('sku-tika-sal'), 5);

  // 8. Subconjunto explícito de SKUs (allowedSkuIds) rechaza sabor no habilitado aunque sea de la misma marca
  const restrictedPack: PackRecord = {
    id: 'pack-subset',
    packCode: 'PK-SUB-4',
    name: 'Pack subconjunto específico',
    description: 'Solo Frutilla y Tika Sal',
    salePriceCLP: 8990,
    active: true,
    createdAt: new Date().toISOString(),
    rules: [
      {
        id: 'rule-custom-4',
        ruleType: 'custom',
        label: 'Sabores habilitados',
        matchValue: '2 SKUs habilitados',
        allowedSkuIds: ['sku-mizo-frut', 'sku-tika-sal'],
        requiredQty: 4,
      },
    ],
  };
  assert.equal(matchesPackRule(skus[0], restrictedPack.rules[0]), false); // sku-mizo-nar excluido
  assert.equal(matchesPackRule(skus[1], restrictedPack.rules[0]), true);
  assert.throws(
    () =>
      computeOrderReservationPlan({
        allSkus: skus,
        allPacks: [restrictedPack],
        defaultReserveMinutes: 30,
        nextSequenceNumber: 12,
        input: {
          channel: 'manual',
          customerName: 'Sabor Excluido',
          customerPhone: '+56944444444',
          shippingRegion: 'Metropolitana',
          items: [
            {
              itemType: 'pack',
              packId: restrictedPack.id,
              quantity: 1,
              autoFill: false,
              selections: [{ ruleId: 'rule-custom-4', skuId: 'sku-mizo-nar', quantity: 4 }],
            },
          ],
        },
      }),
    (err: unknown) => err instanceof DomainError && err.status === 400
  );

  // 9. Error Logger: sanitización de tokens/URLs y detección de dispositivo iPhone
  const scrubbed = scrubSensitiveText(
    'Failed with Bearer secret-abc.token and jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig1234567890',
    500
  );
  assert.equal(scrubbed.includes('secret-abc'), false);
  assert.equal(scrubbed.includes('sig1234567890'), false);
  assert.equal(
    sanitizePageUrl('https://melivilu.app/login?token=secret#access_token=xyz'),
    'https://melivilu.app/login'
  );
  const builtLog = buildCriticalErrorEntry(
    {
      category: 'auth',
      source: 'AuthScreen',
      message: 'Error Safari iPhone',
      stackTrace: 'Error: test\n  at AuthScreen.tsx:10',
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
      affectedUser: 'bodeguita@gmail.com',
    },
    {}
  );
  assert.equal(builtLog.deviceType, 'iPhone · Safari');
  assert.equal(builtLog.affectedUser, 'bodeguita@gmail.com');

  // 10. Importación masiva Excel: crear nuevos + sumar stock + sanitización de fórmulas + rechazo por stock bloqueado
  const bulkPlan = planBulkSKUImport({
    existingActiveSkus: skus,
    mode: 'upsert_add',
    actorEmail: 'carlos.nosk@gmail.com',
    fileName: 'reposicion-nov.xlsx',
    rows: [
      {
        rowNumber: 2,
        skuCode: 'MIZ-NAR-100',
        brand: 'Mizo',
        name: 'Barra Proteica',
        flavor: 'Choco Naranja',
        weightGrams: 100,
        category: 'Barras',
        stockFisico: 10,
        minStock: 5,
        unitCostCLP: 1150,
        salePriceCLP: 2290,
        expiresAt: '2027-01-15',
      },
      {
        rowNumber: 3,
        skuCode: '=UND-CRU-45',
        brand: 'Underfive',
        name: '+Crujiente Prot',
        flavor: 'Cacao',
        weightGrams: 45,
        category: 'Colación dulce',
        stockFisico: 24,
        minStock: 8,
        unitCostCLP: 890,
        salePriceCLP: 1790,
        expiresAt: '2027-03-20',
      },
    ],
  });
  assert.equal(bulkPlan.updates.length, 1);
  assert.equal(bulkPlan.updates[0].nextRecord.stockFisico, 30); // 20 + 10
  assert.equal(bulkPlan.inserts.length, 1);
  assert.equal(bulkPlan.inserts[0].skuCode, 'UND-CRU-45'); // '=' formula prefix stripped
  assert.equal(bulkPlan.inserts[0].name, 'Crujiente Prot'); // '+' formula prefix stripped
  assert.equal(bulkPlan.totalUnitsDelta, 34);

  assert.throws(
    () =>
      planBulkSKUImport({
        existingActiveSkus: skus,
        mode: 'upsert_replace',
        actorEmail: 'carlos.nosk@gmail.com',
        rows: [
          {
            rowNumber: 2,
            skuCode: 'MIZ-FRU-100', // tiene 5 bloqueados en feria
            brand: 'Mizo',
            name: 'Barra Proteica',
            stockFisico: 3,
            salePriceCLP: 2200,
          },
        ],
      }),
    (err: unknown) => err instanceof DomainError && err.status === 409
  );

  // 11. Token del Bot WhatsApp: hash SHA-256, enmascarado y comparación en tiempo constante
  const sampleToken = 'mlv_bot_exampleTokenValue1234567890';
  const h1 = hashBotToken(sampleToken);
  const h2 = hashBotToken(`  ${sampleToken}  `);
  assert.equal(h1.length, 64);
  assert.equal(h1, h2);
  assert.equal(timingSafeEqualStrings(h1, h2), true);
  assert.equal(timingSafeEqualStrings(h1, hashBotToken('mlv_bot_wrong')), false);
  const masked = maskBotToken(sampleToken);
  assert.ok(masked.startsWith('mlv_bot_exa'));
  assert.ok(masked.endsWith('7890'));
  assert.equal(masked.includes('TokenValue'), false);

  // 12. Punto de Venta (POS tipo Bsale): descuento físico directo, vuelto efectivo y protección de stock bloqueado
  const posPlan = computePOSSalePlan({
    allSkus: skus,
    allPacks: [pack],
    nextSequenceNumber: 1,
    actorEmail: 'cajera@melivilu.cl',
    input: {
      documentType: 'boleta',
      paymentMethod: 'efectivo',
      customerName: 'Cliente Mesón',
      discountCLP: 500,
      amountPaidCLP: 25000,
      items: [
        { itemType: 'sku', skuId: 'sku-tika-sal', quantity: 2 }, // 2 * 1990 = 3980
        { itemType: 'pack', packId: pack.id, quantity: 1, autoFill: true }, // 18990 -> subtotal 22970
      ],
    },
  });
  assert.equal(posPlan.sale.subtotalCLP, 22970);
  assert.equal(posPlan.sale.totalCLP, 22470); // 22970 - 500
  assert.equal(posPlan.sale.changeCLP, 2530); // 25000 - 22470
  assert.equal(posPlan.sale.status, 'completada');
  assert.equal(posPlan.skuDemand.get('sku-tika-sal'), 2);
  assert.equal(posPlan.skuDemand.get('sku-mizo-nar'), 10); // 4 fijos + 6 FEFO de Mizo
  const tikaMov = posPlan.movements.find((m) => m.skuId === 'sku-tika-sal');
  assert.equal(tikaMov?.movementType, 'pos_sale');
  assert.equal(tikaMov?.deltaFisico, -2);
  assert.equal(tikaMov?.deltaOnline, 0);
  assert.equal(tikaMov?.deltaFeria, 0);

  // Rechaza venta POS que invada stock reservado online (sku-mizo-nar tiene 20 físico - 2 online = 18 disp.)
  assert.throws(
    () =>
      computePOSSalePlan({
        allSkus: skus,
        allPacks: [pack],
        nextSequenceNumber: 2,
        input: {
          paymentMethod: 'tarjeta',
          items: [{ itemType: 'sku', skuId: 'sku-mizo-nar', quantity: 19 }],
        },
      }),
    (err: unknown) => err instanceof DomainError && err.status === 409
  );

  // Rechaza pago en efectivo insuficiente
  assert.throws(
    () =>
      computePOSSalePlan({
        allSkus: skus,
        allPacks: [pack],
        nextSequenceNumber: 3,
        input: {
          paymentMethod: 'efectivo',
          amountPaidCLP: 1000,
          items: [{ itemType: 'sku', skuId: 'sku-tika-sal', quantity: 1 }],
        },
      }),
    (err: unknown) => err instanceof DomainError && err.status === 400
  );

  // 13. Ajuste manual de precio en POS: permitido solo para admin (rechaza operador con 403)
  const adminDiscountPlan = computePOSSalePlan({
    allSkus: skus,
    allPacks: [pack],
    nextSequenceNumber: 4,
    actorEmail: 'carlos.nosk@gmail.com',
    actorRole: 'admin',
    input: {
      paymentMethod: 'efectivo',
      amountPaidCLP: 20000,
      items: [
        { itemType: 'sku', skuId: 'sku-tika-sal', quantity: 2, unitPriceCLP: 1500 }, // lista 1990 -> 1500
        { itemType: 'pack', packId: pack.id, quantity: 1, autoFill: true, unitPriceCLP: 16500 }, // lista 18990 -> 16500
      ],
    },
  });
  assert.equal(adminDiscountPlan.sale.subtotalCLP, 19500); // 2*1500 + 16500
  assert.equal(adminDiscountPlan.sale.totalCLP, 19500);
  assert.equal(adminDiscountPlan.sale.changeCLP, 500);
  assert.equal(adminDiscountPlan.sale.items[0].unitPriceCLP, 1500);
  assert.equal(adminDiscountPlan.sale.items[1].unitPriceCLP, 16500);

  // Operador puede enviar el mismo precio de catálogo sin error, pero no modificarlo
  const operatorSamePricePlan = computePOSSalePlan({
    allSkus: skus,
    allPacks: [pack],
    nextSequenceNumber: 5,
    actorEmail: 'operador@melivilu.cl',
    actorRole: 'operador',
    input: {
      paymentMethod: 'tarjeta',
      items: [{ itemType: 'sku', skuId: 'sku-tika-sal', quantity: 1, unitPriceCLP: 1990 }],
    },
  });
  assert.equal(operatorSamePricePlan.sale.totalCLP, 1990);

  assert.throws(
    () =>
      computePOSSalePlan({
        allSkus: skus,
        allPacks: [pack],
        nextSequenceNumber: 6,
        actorEmail: 'operador@melivilu.cl',
        actorRole: 'operador',
        input: {
          paymentMethod: 'efectivo',
          amountPaidCLP: 1500,
          items: [{ itemType: 'sku', skuId: 'sku-tika-sal', quantity: 1, unitPriceCLP: 1500 }],
        },
      }),
    (err: unknown) => err instanceof DomainError && err.status === 403
  );

  // Rechaza precio unitario negativo incluso siendo admin
  assert.throws(
    () =>
      computePOSSalePlan({
        allSkus: skus,
        allPacks: [pack],
        nextSequenceNumber: 7,
        actorEmail: 'carlos.nosk@gmail.com',
        actorRole: 'admin',
        input: {
          paymentMethod: 'tarjeta',
          items: [{ itemType: 'sku', skuId: 'sku-tika-sal', quantity: 1, unitPriceCLP: -100 }],
        },
      }),
    (err: unknown) => err instanceof DomainError && err.status === 400
  );

  console.log('✓ Unit & Domain tests passed (13/13)');
}

async function runHttpChecks() {
  const baseUrl = process.env.TEST_BASE_URL || 'http://localhost:3000';
  const healthRes = await fetch(`${baseUrl}/api/healthz`);
  assert.equal(healthRes.status, 200);
  const health = (await healthRes.json()) as { status: string; service: string };
  assert.equal(health.status, 'ok');
  assert.equal(health.service, 'melivilu-inventory-api');

  for (const protectedPath of [
    '/api/v1/bootstrap',
    '/api/skus',
    '/api/v1/team',
    '/api/v1/movements',
    '/api/pos/sales',
    '/api/bot/catalog',
    '/api/v1/error-logs',
    '/api/v1/bot-token',
  ]) {
    const res = await fetch(`${baseUrl}${protectedPath}`);
    assert.equal(res.status, 401, `Expected 401 on unauthenticated ${protectedPath}, got ${res.status}`);
  }

  const invalidBotKeyRes = await fetch(`${baseUrl}/api/bot/catalog`, {
    headers: { 'x-bot-api-key': 'mlv_bot_invalid_key_test' },
  });
  assert.equal(invalidBotKeyRes.status, 401);
  const invalidBotBody = (await invalidBotKeyRes.json()) as { error?: string };
  assert.ok(invalidBotBody.error?.includes('x-bot-api-key'));

  const missingHeaderLogRes = await fetch(`${baseUrl}/api/v1/error-logs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ category: 'auth', message: 'test' }),
  });
  assert.equal(missingHeaderLogRes.status, 403);

  const unauthImportRes = await fetch(`${baseUrl}/api/skus/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'upsert_add', rows: [] }),
  });
  assert.equal(unauthImportRes.status, 401);

  const unauthPosSaleRes = await fetch(`${baseUrl}/api/pos/sales`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ paymentMethod: 'efectivo', items: [] }),
  });
  assert.equal(unauthPosSaleRes.status, 401);

  const unauthPosVoidRes = await fetch(`${baseUrl}/api/pos/sales/pos-test/void`, {
    method: 'POST',
  });
  assert.equal(unauthPosVoidRes.status, 401);

  console.log('✓ Live HTTP & Auth boundary tests passed (14/14)');
}

async function runDbReadChecks() {
  const [skus, packs, posSales, settings, metrics, errorLogs] = await Promise.all([
    listActiveSKUs(),
    listPackViews(true),
    listPOSSales(5),
    getSettings(),
    getDashboardMetrics({ range: 'month', from: '', to: '' }),
    listCriticalErrorLogs({ limit: 5 }),
  ]);
  assert.ok(Array.isArray(skus));
  assert.ok(Array.isArray(packs));
  assert.ok(Array.isArray(posSales));
  assert.ok(Array.isArray(errorLogs));
  assert.ok(typeof settings.reserveExpirationMinutes === 'number');
  assert.ok(typeof metrics.capitalCostCLP === 'number');
  assert.ok(typeof metrics.monthlySalesTotalCLP === 'number');
  assert.ok(typeof metrics.currentAverageMarginPct === 'number');
  assert.ok(typeof metrics.activeOrdersCount === 'number');
  assert.equal(metrics.salesHistory7d?.length, 7);
  console.log(`✓ Cloud SQL read checks passed (${skus.length} SKUs, ${packs.length} packs, ${posSales.length} POS sales, ${errorLogs.length} error logs sampled)`);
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
