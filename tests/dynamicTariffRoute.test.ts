import { afterEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/financial-analysis/route';
import { defaultAnalysisSettings } from '@/lib/analysis';
import { processIntervals, type PvSelfConsumptionAdviceResult } from '@/lib/calculations';
import type { DynamicTariffDetails } from '@/src/lib/dynamicPrices';
import * as dynamicPrices from '@/src/lib/dynamicPrices';

afterEach(() => vi.restoreAllMocks());

describe('dynamic tariff API input handling', () => {
  it('uses uploaded all-in tariffs as final prices without applying VAT again', async () => {
    const timestamp = '2025-01-01T19:00:00.000Z';
    const intervals = processIntervals(
      [{ timestamp, consumptionKwh: 1, importKwh: 1, exportKwh: 0, pvKwh: 0 }],
      500
    );
    const response = await POST(
      new Request('http://localhost/api/financial-analysis', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          intervals,
          settings: {
            ...defaultAnalysisSettings,
            analysisType: 'PV_SELF_CONSUMPTION',
            pvCustomerType: 'home',
            pvPricingMode: 'dynamic',
            pvFallbackToAveragePrices: false,
            pvDynamicImportMarkupEurPerKwh: 0.02,
            pvDynamicEnergyTaxEurPerKwh: 0.03,
            pvDynamicEnergyTaxVatTreatment: 'excluded',
            pvDynamicExportDeductionEurPerKwh: 0.01,
            pvDynamicVatPercent: 21
          },
          priceIntervals: [{
            ts: timestamp,
            importPriceEurPerKwh: 0.5,
            exportPriceEurPerKwh: 0.12,
            fixedEnergyTaxEurPerKwh: 0.03,
            source: 'dynamic_exact'
          }]
        })
      })
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      financialAdvice: PvSelfConsumptionAdviceResult;
      dynamicTariffDetails: DynamicTariffDetails;
    };
    const zeroBattery = payload.financialAdvice.simulationAdvice.allScenarios.find((scenario) => scenario.capacityKwh === 0)!;
    expect(zeroBattery.baselineEnergyCostEur).toBe(0.5);
    expect(payload.dynamicTariffDetails).toMatchObject({
      source: 'upload',
      marketPriceBasis: 'uploaded_customer_final',
      missingComponents: []
    });
  });

  it('returns missing automatic tariff components with the calculated result', async () => {
    const fetchPrices = vi.spyOn(dynamicPrices, 'fetchHistoricalDynamicPricesForRange').mockResolvedValue([
      {
        source: 'energyzero',
        zone: 'NL',
        start: '2025-01-01T19:00:00.000Z',
        end: '2025-01-01T20:00:00.000Z',
        marketPriceEurPerKwh: 0.1,
        importPriceEurPerKwh: 0.1,
        exportPriceEurPerKwh: 0.1
      }
    ]);
    const timestamp = '2025-01-01T19:00:00.000Z';
    const intervals = processIntervals(
      [{ timestamp, consumptionKwh: 1, importKwh: 1, exportKwh: 0, pvKwh: 0 }],
      500
    );
    const response = await POST(
      new Request('http://localhost/api/financial-analysis', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          intervals,
          settings: {
            ...defaultAnalysisSettings,
            analysisType: 'PV_SELF_CONSUMPTION',
            pvCustomerType: 'home',
            pvPricingMode: 'dynamic',
            pvFallbackToAveragePrices: false
          }
        })
      })
    );

    expect(response.status).toBe(200);
    expect(fetchPrices).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      expect.objectContaining({ fixedEnergyTaxEurPerKwh: undefined, vatPercent: undefined })
    );
    const payload = (await response.json()) as { dynamicTariffDetails: DynamicTariffDetails };
    expect(payload.dynamicTariffDetails.source).toBe('automatic');
    expect(payload.dynamicTariffDetails.averageMarketPriceEurPerKwh).toBe(0.1);
    expect(payload.dynamicTariffDetails.missingComponents).toEqual([
      'Inkoopopslag',
      'Energiebelasting',
      'Btw-behandeling energiebelasting',
      'Terugleverinhouding',
      'Btw-percentage'
    ]);
  });
});
