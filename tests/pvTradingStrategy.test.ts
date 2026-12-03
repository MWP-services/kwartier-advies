import { describe, expect, it } from 'vitest';
import { defaultAnalysisSettings } from '@/lib/analysis';
import { runAnalysis } from '@/lib/clientAnalysis';
import {
  buildPvAdviceChartsData,
  buildSizingResultFromPvSelfConsumptionAdvice,
  computePvSelfConsumptionAdvice,
  computePvStorageFormulaAdvice,
  processIntervals,
  toScenarioResult
} from '@/lib/calculations';
import { generateInteractiveReportHtml } from '@/lib/reportHtml';
import type { PdfPayload } from '@/lib/pdf';
import { buildPvSummaryFromScenario } from '@/lib/simulation';

function makePricedIntervals() {
  const rows = Array.from({ length: 4 }, (_, index) => ({
    timestamp: new Date(Date.UTC(2025, 0, 1, 10, index * 15)).toISOString(),
    consumptionKwh: 0,
    pvKwh: 1,
    exportPriceEurPerKwh: 0.05,
    importPriceEurPerKwh: 0.3,
    priceSource: 'dynamic_exact' as const
  }));
  rows.push({
    timestamp: '2025-01-01T11:00:00.000Z',
    consumptionKwh: 0,
    pvKwh: 0,
    exportPriceEurPerKwh: 0.5,
    importPriceEurPerKwh: 0.3,
    priceSource: 'dynamic_exact'
  });
  return processIntervals(rows, 500);
}

describe('active PV trading strategy', () => {
  it('uses the same quarter series in both modes and exports stored PV only for a profitable trading interval', () => {
    const intervals = makePricedIntervals();
    const common = { customerType: 'home' as const, maxHomeBatteryKwh: 5, allowHome64AsSpacious: false };
    const selfConsumption = computePvSelfConsumptionAdvice(intervals, {
      ...common,
      strategy: 'SELF_CONSUMPTION_ONLY'
    });
    const trading = computePvSelfConsumptionAdvice(intervals, {
      ...common,
      strategy: 'PV_WITH_TRADING'
    });
    const selfScenario = selfConsumption.simulationAdvice.allScenarios.find((scenario) => scenario.capacityKwh === 5)!;
    const tradingScenario = trading.simulationAdvice.allScenarios.find((scenario) => scenario.capacityKwh === 5)!;

    expect(selfScenario.pvStrategy).toBe('SELF_CONSUMPTION_ONLY');
    expect(selfScenario.shiftedExportedLaterKwh).toBe(0);
    expect(tradingScenario.pvStrategy).toBe('PV_WITH_TRADING');
    expect(tradingScenario.shiftedExportedLaterKwh).toBeGreaterThan(0);
    expect(tradingScenario.shiftedExportedLaterKwh).toBeLessThanOrEqual(0.75);
    expect(tradingScenario.shiftedExportedLaterKwh).toBeLessThanOrEqual(tradingScenario.dischargePowerKw * 0.25);

    const roundTripEfficiency = trading.configUsed.roundTripEfficiency;
    const chargeEfficiency = Math.sqrt(roundTripEfficiency);
    const dischargeEfficiency = chargeEfficiency;
    const conversionLosses =
      tradingScenario.chargedFromPvKwh * (1 - chargeEfficiency) +
      tradingScenario.shiftedExportedLaterKwh! * (1 / dischargeEfficiency - 1);
    expect(
      tradingScenario.immediateExportedKwh! +
        tradingScenario.shiftedExportedLaterKwh! +
        tradingScenario.endingSocKwh +
        conversionLosses
    ).toBeCloseTo(tradingScenario.exportBeforeKwh, 2);
    expect(tradingScenario.exportAfterKwh).toBeCloseTo(
      tradingScenario.immediateExportedKwh! + tradingScenario.shiftedExportedLaterKwh!,
      2
    );

    const formula = computePvStorageFormulaAdvice(intervals, { customerType: 'home' });
    const reportScenario = toScenarioResult(tradingScenario);
    const report: PdfPayload = {
      analysisType: 'PV_SELF_CONSUMPTION',
      reportVariant: 'advice',
      contractedPowerKw: 500,
      maxObservedKw: 0,
      exceedanceCount: 0,
      compliance: 1,
      method: 'P95',
      efficiency: 0.9,
      safetyFactor: 1,
      sizing: buildSizingResultFromPvSelfConsumptionAdvice(formula, trading),
      quality: { rows: intervals.length, startDate: intervals[0].timestamp, endDate: intervals.at(-1)!.timestamp, missingIntervalsCount: 0, duplicateCount: 0, non15MinIntervals: 0, warnings: [] },
      topEvents: [],
      intervals,
      pvSummary: buildPvSummaryFromScenario(reportScenario),
      pvAdviceCharts: buildPvAdviceChartsData(formula, intervals, trading),
      scenarios: [reportScenario]
    };
    const reportHtml = generateInteractiveReportHtml(report);
    expect(reportHtml).toContain('Opgeslagen PV');
    expect(reportHtml).toContain('Nuttige ontlading');
  });

  it('passes the selected strategy through the active PV analysis and warns when price data is absent', () => {
    const result = runAnalysis(
      [
        { timestamp: '2025-01-01T10:00:00.000Z', consumptionKwh: 0, pvKwh: 1 },
        { timestamp: '2025-01-01T10:15:00.000Z', consumptionKwh: 0, pvKwh: 0 }
      ],
      {
        ...defaultAnalysisSettings,
        analysisType: 'PV_SELF_CONSUMPTION',
        interpretationMode: 'INTERVAL',
        pvStrategy: 'PV_WITH_TRADING'
      }
    );

    expect(result?.sizing.pvSelfConsumptionAdvice?.configUsed.strategy).toBe('PV_WITH_TRADING');
    expect(result?.pvSummary?.strategy).toBe('PV_WITH_TRADING');
    expect(result?.pvWarnings?.join(' ')).toContain('exportprijsdata ontbreekt volledig');
  });
});
