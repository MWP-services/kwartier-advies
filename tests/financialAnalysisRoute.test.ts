import { describe, expect, it } from 'vitest';
import { POST } from '@/app/api/financial-analysis/route';
import {
  computePvSelfConsumptionAdvice,
  computePvStorageFormulaAdvice,
  processIntervals,
  type PvSelfConsumptionAdviceResult
} from '@/lib/calculations';
import { defaultAnalysisSettings } from '@/lib/analysis';

function makeIntervals() {
  const rows = Array.from({ length: 40 }, (_, dayIndex) => {
    const day = Date.UTC(2025, 0, 1 + dayIndex);
    return [
      {
        timestamp: new Date(day + 12 * 60 * 60 * 1000).toISOString(),
        consumptionKwh: 0,
        importKwh: 0,
        exportKwh: 4,
        pvKwh: 4
      },
      {
        timestamp: new Date(day + 19 * 60 * 60 * 1000).toISOString(),
        consumptionKwh: 4,
        importKwh: 4,
        exportKwh: 0,
        pvKwh: 0
      }
    ];
  }).flat();
  return processIntervals(rows, 500);
}

const intervals = makeIntervals();
const formulaAdvice = computePvStorageFormulaAdvice(intervals, { customerType: 'home' });
const settings = {
  ...defaultAnalysisSettings,
  analysisType: 'PV_SELF_CONSUMPTION' as const,
  pvCustomerType: 'home' as const,
  emergencyPowerEnabled: true,
  emergencyPowerReservePercent: 50,
  pvPricingMode: 'variable' as const,
  pvFallbackToAveragePrices: false
};

function pricePeriods(eveningImportPrice: number) {
  return intervals.map((interval) => {
    const start = Date.parse(interval.timestamp);
    const isEvening = new Date(start).getUTCHours() === 19;
    return {
      startTs: interval.timestamp,
      endTs: new Date(start + 15 * 60 * 1000).toISOString(),
      importPriceEurPerKwh: isEvening ? eveningImportPrice : 0.3,
      exportPriceEurPerKwh: 0.05,
      source: 'variable_period' as const
    };
  });
}

async function postFinancialAnalysis(eveningImportPrice: number) {
  return POST(
    new Request('http://localhost/api/financial-analysis', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        intervals,
        formulaAdvice,
        settings,
        priceIntervals: pricePeriods(eveningImportPrice)
      })
    })
  );
}

describe('financial analysis API', () => {
  it('uses the same battery usable capacity and reserve as the technical PV simulation', async () => {
    const technical = computePvSelfConsumptionAdvice(intervals, {
      customerType: 'home',
      emergencyPowerEnabled: true,
      emergencyPowerReservePercent: 50
    });
    const response = await postFinancialAnalysis(0.4);
    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      financialAdvice: typeof technical;
    };
    const technicalFive = technical.simulationAdvice.allScenarios.find((scenario) => scenario.capacityKwh === 5)!;
    const financialFive = payload.financialAdvice.simulationAdvice.allScenarios.find((scenario) => scenario.capacityKwh === 5)!;

    expect(technicalFive.usableCapacityKwh).toBe(2);
    expect(financialFive.usableCapacityKwh).toBe(technicalFive.usableCapacityKwh);
    expect(financialFive.emergencyPowerReserveKwh).toBe(technicalFive.emergencyPowerReserveKwh);
    expect(financialFive.optionLabel).toBe(technicalFive.optionLabel);
  });

  it('uses applicable variable period tariffs for annual savings and its chart', async () => {
    const lowerRateResponse = await postFinancialAnalysis(0.4);
    const higherRateResponse = await postFinancialAnalysis(0.8);
    expect(lowerRateResponse.status).toBe(200);
    expect(higherRateResponse.status).toBe(200);
    const lower = (await lowerRateResponse.json()) as {
      financialAdvice: PvSelfConsumptionAdviceResult;
      charts: { annualValueByCapacityChart: Array<{ capacityKwh: number; annualValueEur: number }> };
    };
    const higher = (await higherRateResponse.json()) as typeof lower;
    const lowerRecommended = lower.financialAdvice.simulationAdvice.recommended;
    const higherRecommended = higher.financialAdvice.simulationAdvice.recommended;
    expect(higherRecommended.annualValueEur).not.toBe(lowerRecommended.annualValueEur);
    expect(lower.charts.annualValueByCapacityChart.find((row) => row.capacityKwh === lowerRecommended.capacityKwh)?.annualValueEur)
      .toBe(lowerRecommended.annualValueEur);
    expect(higher.charts.annualValueByCapacityChart.find((row) => row.capacityKwh === higherRecommended.capacityKwh)?.annualValueEur)
      .toBe(higherRecommended.annualValueEur);
  });
});
