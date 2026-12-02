import { describe, expect, it } from 'vitest';
import {
  buildDayKwSeries,
  buildDayProfile,
  buildDataQualityReport,
  derivePvIntervalFlow,
  simulatePvBatteryScenario,
  buildPvAdviceChartsData,
  BATTERY_OPTIONS,
  buildSizingResultFromPvSelfConsumptionAdvice,
  computePvSelfConsumptionAdvice,
  computePvSizing,
  computePvStorageFormulaAdvice,
  computeSizing,
  findMaxObserved,
  groupPeakEvents,
  listPeakMoments,
  processIntervals,
  selectMinimumCostBatteryOptions,
  selectTopExceededIntervals
} from '@/lib/calculations';
import { defaultAnalysisSettings } from '@/lib/analysis';
import { runAnalysis } from '@/lib/clientAnalysis';
import { autoDetectColumns, mapRows } from '@/lib/parsing';

const rows = Array.from({ length: 12 }, (_, idx) => ({
  timestamp: new Date(Date.UTC(2024, 0, 1, 0, idx * 15)).toISOString(),
  consumptionKwh: idx >= 2 && idx <= 4 ? 200 : idx >= 8 && idx <= 10 ? 160 : 100
}));

describe('calculations', () => {
  it('groups peak events correctly', () => {
    const intervals = processIntervals(rows, 500);
    const events = groupPeakEvents(intervals);
    expect(events).toHaveLength(2);
    expect(events[0].durationIntervals).toBe(3);
    expect(events[1].durationIntervals).toBe(3);
  });

  it('P95 falls back to MAX_PEAK when fewer than 20 events', () => {
    const intervals = processIntervals(rows, 500);
    const events = groupPeakEvents(intervals);
    const result = computeSizing({
      intervals,
      events,
      method: 'P95',
      compliance: 1,
      safetyFactor: 1,
      efficiency: 1
    });
    const max = computeSizing({
      intervals,
      events,
      method: 'MAX_PEAK',
      compliance: 1,
      safetyFactor: 1,
      efficiency: 1
    });

    expect(result.kWhNeededRaw).toBe(max.kWhNeededRaw);
    expect(result.kWNeededRaw).toBe(max.kWNeededRaw);
  });

  it('applies compliance to raw sizing', () => {
    const intervals = processIntervals(rows, 500);
    const events = groupPeakEvents(intervals);
    const full = computeSizing({
      intervals,
      events,
      method: 'MAX_PEAK',
      compliance: 1,
      safetyFactor: 1,
      efficiency: 1
    });
    const partial = computeSizing({
      intervals,
      events,
      method: 'MAX_PEAK',
      compliance: 0.8,
      safetyFactor: 1,
      efficiency: 1
    });

    expect(partial.kWhNeededRaw).toBeCloseTo(full.kWhNeededRaw * 0.8, 5);
    expect(partial.kWNeededRaw).toBeCloseTo(full.kWNeededRaw * 0.8, 5);
  });

  it('computes PV sizing from surplus energy and peak mismatch power', () => {
    const pvRows = [
      { timestamp: '2024-01-01T10:00:00.000Z', consumptionKwh: 5, pvKwh: 25 },
      { timestamp: '2024-01-01T10:15:00.000Z', consumptionKwh: 20, pvKwh: 5 },
      { timestamp: '2024-01-01T18:00:00.000Z', consumptionKwh: 12, pvKwh: 0 }
    ];
    const intervals = processIntervals(pvRows, 500);
    const result = computePvSizing({
      intervals,
      settings: { compliance: 1, safetyFactor: 1, efficiency: 1, strategy: 'SELF_CONSUMPTION_ONLY' }
    });

    expect(result.kWhNeededRaw).toBeGreaterThan(0);
    expect(result.kWNeededRaw).toBeGreaterThan(0);
    expect(result.recommendedProduct?.capacityKwh).toBeLessThanOrEqual(40);
    expect(result.pvFormulaAdvice).toBeTruthy();
  });

  it('uses measured export_kwh when available for PV sizing surplus', () => {
    const pvRows = [
      { timestamp: '2024-01-01T10:00:00.000Z', consumptionKwh: 10, pvKwh: 30, exportKwh: 12 },
      { timestamp: '2024-01-01T10:15:00.000Z', consumptionKwh: 8, pvKwh: 6 },
      { timestamp: '2024-01-01T19:00:00.000Z', consumptionKwh: 9, pvKwh: 0 }
    ];
    const intervals = processIntervals(pvRows, 500);
    const result = computePvSizing({
      intervals,
      settings: { compliance: 1, safetyFactor: 1, efficiency: 1, strategy: 'SELF_CONSUMPTION_ONLY' }
    });

    expect(result.kWhNeededRaw).toBeGreaterThan(0);
    expect(result.kWNeededRaw).toBeGreaterThan(0);
  });

  it('recommends a practical home PV option and keeps a larger useful alternative', () => {
    const pvRows = Array.from({ length: 8 }, (_, idx) => ({
      timestamp: new Date(Date.UTC(2024, 0, 1, 10, idx * 15)).toISOString(),
      consumptionKwh: idx < 4 ? 5 : 18,
      pvKwh: idx < 4 ? 22 : 2
    }));
    const intervals = processIntervals(pvRows, 500);
    const result = computePvSizing({
      intervals,
      settings: { compliance: 0.95, safetyFactor: 1.2, efficiency: 0.9, strategy: 'SELF_CONSUMPTION_ONLY' }
    });

    expect(result.recommendedProduct?.capacityKwh).toBeLessThanOrEqual(40);
    expect([5, 10, 15, 20, 25, 30, 40]).toContain(result.recommendedProduct?.capacityKwh);
    expect(
      result.alternativeProduct == null ||
      result.alternativeProduct.capacityKwh >= (result.recommendedProduct?.capacityKwh ?? 0)
    ).toBe(true);
    expect(result.pvFormulaAdvice?.roundedAdvice.conservativeKwh).toBeLessThanOrEqual(result.recommendedProduct?.capacityKwh ?? Infinity);
  });

  it('can size PV + trading from scenario outcomes without ignoring later grid export', () => {
    const pvRows = [
      { timestamp: '2024-01-01T10:00:00.000Z', consumptionKwh: 2, pvKwh: 20 },
      { timestamp: '2024-01-01T17:00:00.000Z', consumptionKwh: 1, pvKwh: 0 }
    ];
    const intervals = processIntervals(pvRows, 500);
    const result = computePvSizing({
      intervals,
      settings: { compliance: 0.95, safetyFactor: 1.1, efficiency: 0.9, strategy: 'PV_WITH_TRADING' }
    });

    expect(result.recommendedProduct?.capacityKwh).toBeLessThanOrEqual(40);
    expect(result.kWNeededRaw).toBeGreaterThan(0);
  });

  it('does not size export-only PV from annual captured throughput', () => {
    const pvRows = Array.from({ length: 120 }, (_, dayIndex) => {
      const base = Date.UTC(2024, 0, 1 + dayIndex, 0, 0);
      return [
        { timestamp: new Date(base + 10 * 60 * 60 * 1000).toISOString(), consumptionKwh: 0, exportKwh: 5 },
        { timestamp: new Date(base + 10.25 * 60 * 60 * 1000).toISOString(), consumptionKwh: 0, exportKwh: 5 },
        { timestamp: new Date(base + 10.5 * 60 * 60 * 1000).toISOString(), consumptionKwh: 0, exportKwh: 5 },
        { timestamp: new Date(base + 10.75 * 60 * 60 * 1000).toISOString(), consumptionKwh: 0, exportKwh: 5 },
        { timestamp: new Date(base + 11 * 60 * 60 * 1000).toISOString(), consumptionKwh: 0, exportKwh: 5 },
        { timestamp: new Date(base + 11.25 * 60 * 60 * 1000).toISOString(), consumptionKwh: 0, exportKwh: 5 },
        { timestamp: new Date(base + 11.5 * 60 * 60 * 1000).toISOString(), consumptionKwh: 0, exportKwh: 5 },
        { timestamp: new Date(base + 11.75 * 60 * 60 * 1000).toISOString(), consumptionKwh: 0, exportKwh: 5 },
        { timestamp: new Date(base + 18 * 60 * 60 * 1000).toISOString(), consumptionKwh: 5, exportKwh: 0 },
        { timestamp: new Date(base + 18.25 * 60 * 60 * 1000).toISOString(), consumptionKwh: 5, exportKwh: 0 },
        { timestamp: new Date(base + 18.5 * 60 * 60 * 1000).toISOString(), consumptionKwh: 5, exportKwh: 0 },
        { timestamp: new Date(base + 18.75 * 60 * 60 * 1000).toISOString(), consumptionKwh: 5, exportKwh: 0 },
        { timestamp: new Date(base + 19 * 60 * 60 * 1000).toISOString(), consumptionKwh: 5, exportKwh: 0 },
        { timestamp: new Date(base + 19.25 * 60 * 60 * 1000).toISOString(), consumptionKwh: 5, exportKwh: 0 },
        { timestamp: new Date(base + 19.5 * 60 * 60 * 1000).toISOString(), consumptionKwh: 5, exportKwh: 0 },
        { timestamp: new Date(base + 19.75 * 60 * 60 * 1000).toISOString(), consumptionKwh: 5, exportKwh: 0 }
      ];
    }).flat();
    const intervals = processIntervals(pvRows, 500);
    const result = computePvSizing({
      intervals,
      settings: { compliance: 0.95, safetyFactor: 1.2, efficiency: 0.9, strategy: 'SELF_CONSUMPTION_ONLY' }
    });

    expect(result.kWhNeededRaw).toBeLessThan(64);
    expect(result.recommendedProduct?.capacityKwh).toBe(40);
    const pvScenarios = result.pvSelfConsumptionAdvice!.simulationAdvice.allScenarios;
    const bestReduction = Math.max(...pvScenarios.filter((scenario) => scenario.isEligible).map((scenario) => scenario.importReductionKwhAnnualized));
    const smallerOption = pvScenarios.find((scenario) => scenario.capacityKwh === 30)!;
    const recommendedOption = pvScenarios.find((scenario) => scenario.capacityKwh === result.recommendedProduct?.capacityKwh)!;
    expect(smallerOption.isEligible).toBe(true);
    expect(smallerOption.importReductionKwhAnnualized / bestReduction).toBeGreaterThanOrEqual(0.7);
    expect(smallerOption.importReductionKwhAnnualized / bestReduction).toBeLessThan(0.9);
    expect(recommendedOption.importReductionKwhAnnualized).toBeGreaterThanOrEqual(bestReduction * 0.9);
    expect(result.pvSelfConsumptionAdvice?.simulationAdvice.recommended.recommendationReason).toContain('90%');
    expect(result.pvSelfConsumptionAdvice?.simulationAdvice.recommended.recommendationReason).toContain('cycli/jaar');
    expect(result.pvSelfConsumptionAdvice?.simulationAdvice.recommended.recommendationReason).toContain('marginale meeropbrengst');
    expect(result.pvFormulaAdvice?.rawAdvice.capReason).toContain('particuliere');
  });

  it('computes daily PV storage formula percentiles from export and evening-night import', () => {
    const pvRows = [
      { timestamp: '2024-01-01T01:00:00.000Z', consumptionKwh: 2, exportKwh: 0 },
      { timestamp: '2024-01-01T12:00:00.000Z', consumptionKwh: 0, exportKwh: 6 },
      { timestamp: '2024-01-01T18:00:00.000Z', consumptionKwh: 3, exportKwh: 0 },
      { timestamp: '2024-01-02T01:00:00.000Z', consumptionKwh: 1, exportKwh: 0 },
      { timestamp: '2024-01-02T12:00:00.000Z', consumptionKwh: 0, exportKwh: 10 },
      { timestamp: '2024-01-02T18:00:00.000Z', consumptionKwh: 5, exportKwh: 0 }
    ];
    const intervals = processIntervals(pvRows, 500);
    const result = computePvStorageFormulaAdvice(intervals, {
      customerType: 'home',
      minActiveDays: 1
    });

    expect(result.dailyRows.map((row) => row.dailyStorageNeedKwh)).toEqual([5, 6]);
    expect(result.percentiles.p50StorageNeedKwh).toBeCloseTo(5.5, 5);
    expect(result.percentiles.p75StorageNeedKwh).toBeGreaterThanOrEqual(result.percentiles.p50StorageNeedKwh);
    expect(result.roundedAdvice.recommendedKwh).toBeGreaterThan(0);
  });

  it('does not reduce morning import with PV produced later when there is no later demand', () => {
    const intervals = processIntervals([
      { timestamp: '2024-01-01T05:00:00.000Z', consumptionKwh: 8, exportKwh: 0 }, // 06:00 Amsterdam
      { timestamp: '2024-01-01T12:00:00.000Z', consumptionKwh: 0, exportKwh: 10 }, // 13:00 Amsterdam
      { timestamp: '2024-01-01T18:00:00.000Z', consumptionKwh: 0, exportKwh: 0 }
    ], 500);
    const advice = computePvStorageFormulaAdvice(intervals, { customerType: 'home', minActiveDays: 1 });

    expect(advice.dailyRows[0].dailyStorageNeedKwh).toBe(8); // theoretical window overlap, not physical dispatch
    expect(advice.explanation.join(' ')).toContain('geen batterijcapaciteit');
    const simulation = computePvSelfConsumptionAdvice(intervals, { customerType: 'home' });
    expect(simulation.simulationAdvice.recommended.gridImportReductionKwh).toBe(0);
  });

  it('keeps simulated home battery SOC across midnight by default', () => {
    const intervals = processIntervals([
      { timestamp: '2024-01-01T12:00:00.000Z', consumptionKwh: 0, exportKwh: 8 },
      { timestamp: '2024-01-02T05:00:00.000Z', consumptionKwh: 4, exportKwh: 0 }
    ], 500);
    const advice = computePvSelfConsumptionAdvice(intervals, { customerType: 'home' });
    expect(advice.configUsed.resetSocDaily).toBe(false);
    expect(advice.simulationAdvice.recommended.gridImportReductionKwh).toBeGreaterThan(0);
  });

  it('detects business PV datasets and rounds up to business options', () => {
    const businessRows = Array.from({ length: 40 }, (_, dayIndex) => {
      const base = Date.UTC(2024, 0, 1 + dayIndex, 0, 0);
      return [
        { timestamp: new Date(base + 1 * 60 * 60 * 1000).toISOString(), consumptionKwh: 30, exportKwh: 0 },
        { timestamp: new Date(base + 12 * 60 * 60 * 1000).toISOString(), consumptionKwh: 0, exportKwh: 220 },
        { timestamp: new Date(base + 18 * 60 * 60 * 1000).toISOString(), consumptionKwh: 180, exportKwh: 0 }
      ];
    }).flat();
    const intervals = processIntervals(businessRows, 500);
    const result = computePvStorageFormulaAdvice(intervals, { minActiveDays: 1 });

    expect(result.customerTypeDetected).toBe('business');
    expect(result.usedCustomerType).toBe('business');
    expect([232, 261, 464, 522, 696, 783, 928, 1044, 1160, 1305, 1392, 1566, 1624, 1827, 1856, 2090, 5015]).toContain(result.roundedAdvice.recommendedKwh);
    expect(result.roundedAdvice.recommendedKwh).toBeGreaterThan(40);
  });

  it('builds PV advice charts from the same daily formula values', () => {
    const rows = [
      { timestamp: '2024-01-01T01:00:00.000Z', consumptionKwh: 2, exportKwh: 0 },
      { timestamp: '2024-01-01T12:00:00.000Z', consumptionKwh: 0, exportKwh: 8 },
      { timestamp: '2024-01-01T18:00:00.000Z', consumptionKwh: 4, exportKwh: 0 },
      { timestamp: '2024-01-02T01:00:00.000Z', consumptionKwh: 1, exportKwh: 0 },
      { timestamp: '2024-01-02T12:00:00.000Z', consumptionKwh: 0, exportKwh: 12 },
      { timestamp: '2024-01-02T18:00:00.000Z', consumptionKwh: 6, exportKwh: 0 }
    ];
    const intervals = processIntervals(rows, 500);
    const advice = computePvStorageFormulaAdvice(intervals, { customerType: 'home', minActiveDays: 1 });
    const charts = buildPvAdviceChartsData(advice, intervals);

    expect(charts.dailyStorageChart).toHaveLength(2);
    expect(charts.dailyStorageChart.map((row) => row.dailyStorageNeedKwh)).toEqual(
      advice.dailyRows.map((row) => row.dailyStorageNeedKwh)
    );
    expect(charts.dailyStorageChart.every((row) => row.p50 === advice.percentiles.p50StorageNeedKwh)).toBe(true);
    expect(charts.monthlyStorageChart[0].monthlyUsefulStorageNeedKwh).toBeCloseTo(
      advice.dailyRows.reduce((sum, row) => sum + row.dailyStorageNeedKwh, 0),
      2
    );
    expect(charts.storageDistributionChart.length).toBeGreaterThan(0);
    expect(charts.adviceComparisonChart.find((item) => item.label === 'Aanbevolen')?.emphasis).toBe(true);
    expect(charts.marginalGainChart[0].capacityKwh).toBe(5);
    expect(charts.coverageByCapacityChart[0].fullyCoveredDaysPercentage).toBeGreaterThanOrEqual(0);
    expect(charts.monthlyStorageChart).toHaveLength(1);
  });

  it('builds an example day chart even when no day passes the active PV threshold', () => {
    const rows = [
      { timestamp: '2024-01-01T12:00:00.000Z', consumptionKwh: 0, exportKwh: 0.01 },
      { timestamp: '2024-01-01T18:00:00.000Z', consumptionKwh: 0.01, exportKwh: 0 },
      { timestamp: '2024-01-02T12:00:00.000Z', consumptionKwh: 0, exportKwh: 0.02 },
      { timestamp: '2024-01-02T18:00:00.000Z', consumptionKwh: 0.02, exportKwh: 0 }
    ];
    const intervals = processIntervals(rows, 500);
    const advice = computePvStorageFormulaAdvice(intervals, {
      customerType: 'home',
      homeActiveDayThresholdKwh: 1,
      minActiveDays: 1
    });
    const charts = buildPvAdviceChartsData(advice, intervals);

    expect(advice.dailyRows.every((row) => !row.isPvActiveDay)).toBe(true);
    expect(charts.exampleDayChart.length).toBeGreaterThan(0);
    expect(charts.exampleDayChart.some((point) => point.batterySocKwh > 0)).toBe(true);
  });

  it('adds simulated recommended battery impact to the formula basis chart', () => {
    const rows = Array.from({ length: 10 }, (_, dayIndex) => {
      const base = Date.UTC(2024, 0, 1 + dayIndex, 0, 0);
      return [
        { timestamp: new Date(base + 12 * 60 * 60 * 1000).toISOString(), consumptionKwh: 0, exportKwh: 4 },
        { timestamp: new Date(base + 19 * 60 * 60 * 1000).toISOString(), consumptionKwh: 4, exportKwh: 0 }
      ];
    }).flat();
    const intervals = processIntervals(rows, 500);
    const advice = computePvStorageFormulaAdvice(intervals, { customerType: 'home', minActiveDays: 1 });
    const hybrid = computePvSelfConsumptionAdvice(intervals, { customerType: 'home' });
    const charts = buildPvAdviceChartsData(advice, intervals, hybrid);

    expect(charts.dailyStorageChart.length).toBeGreaterThan(0);
    expect(
      charts.dailyStorageChart.some((point) => (point.simulatedRecommendedImpactKwh ?? 0) > 0)
    ).toBe(true);
  });

  it('only shows annual value chart after financial assumptions are applied', () => {
    const rows = Array.from({ length: 40 }, (_, dayIndex) => {
      const base = Date.UTC(2024, 0, 1 + dayIndex, 0, 0);
      return [
        { timestamp: new Date(base + 12 * 60 * 60 * 1000).toISOString(), consumptionKwh: 0, exportKwh: 4 },
        { timestamp: new Date(base + 12.25 * 60 * 60 * 1000).toISOString(), consumptionKwh: 0, exportKwh: 4 },
        { timestamp: new Date(base + 19 * 60 * 60 * 1000).toISOString(), consumptionKwh: 4, exportKwh: 0 },
        { timestamp: new Date(base + 19.25 * 60 * 60 * 1000).toISOString(), consumptionKwh: 4, exportKwh: 0 }
      ];
    }).flat();
    const intervals = processIntervals(rows, 500);
    const advice = computePvStorageFormulaAdvice(intervals, { customerType: 'home', minActiveDays: 1 });
    const technicalHybrid = computePvSelfConsumptionAdvice(intervals, { customerType: 'home' });
    const technicalCharts = buildPvAdviceChartsData(advice, intervals, technicalHybrid);

    const financialHybrid = computePvSelfConsumptionAdvice(intervals, {
      customerType: 'home',
      economics: {
        pricingMode: 'average',
        importPriceEurPerKwh: 0.35,
        exportCompensationEurPerKwh: 0.05,
        feedInCostEurPerKwh: 0
      }
    });
    const financialCharts = buildPvAdviceChartsData(advice, intervals, financialHybrid);

    expect(technicalCharts.annualValueByCapacityChart).toHaveLength(0);
    expect(financialCharts.annualValueByCapacityChart.length).toBeGreaterThan(0);
    expect(financialCharts.annualValueByCapacityChart.some((item) => item.annualValueEur !== 0)).toBe(true);
  });

  it('builds monthly value chart from unrounded interval economics', () => {
    const rows = Array.from({ length: 40 }, (_, dayIndex) => {
      const base = Date.UTC(2024, 1, 1 + dayIndex, 0, 0);
      return [
        { timestamp: new Date(base + 12 * 60 * 60 * 1000).toISOString(), consumptionKwh: 0, exportKwh: 0.01 },
        { timestamp: new Date(base + 19 * 60 * 60 * 1000).toISOString(), consumptionKwh: 0.01, exportKwh: 0 }
      ];
    }).flat();
    const intervals = processIntervals(rows, 500);
    const advice = computePvStorageFormulaAdvice(intervals, { customerType: 'home', minActiveDays: 1 });
    const financialHybrid = computePvSelfConsumptionAdvice(intervals, {
      customerType: 'home',
      economics: {
        pricingMode: 'average',
        importPriceEurPerKwh: 0.3,
        exportCompensationEurPerKwh: 0.05,
        feedInCostEurPerKwh: 0
      }
    });
    const charts = buildPvAdviceChartsData(advice, intervals, financialHybrid);

    expect(charts.monthlyValueChart.length).toBeGreaterThan(0);
    expect(charts.monthlyValueChart.some((item) => item.baselineCostEur !== 0 || item.valueEur !== 0)).toBe(true);
  });

  it('computes hybrid PV self-consumption advice with simulated recommendations', () => {
    const rows = Array.from({ length: 40 }, (_, dayIndex) => {
      const base = Date.UTC(2024, 4, 1 + dayIndex, 0, 0);
      return [
        { timestamp: new Date(base + 12 * 60 * 60 * 1000).toISOString(), consumptionKwh: 0, exportKwh: 4 },
        { timestamp: new Date(base + 12.25 * 60 * 60 * 1000).toISOString(), consumptionKwh: 0, exportKwh: 4 },
        { timestamp: new Date(base + 19 * 60 * 60 * 1000).toISOString(), consumptionKwh: 4, exportKwh: 0 },
        { timestamp: new Date(base + 19.25 * 60 * 60 * 1000).toISOString(), consumptionKwh: 4, exportKwh: 0 }
      ];
    }).flat();
    const intervals = processIntervals(rows, 500);
    const hybrid = computePvSelfConsumptionAdvice(intervals, { customerType: 'home' });
    const sizing = buildSizingResultFromPvSelfConsumptionAdvice(
      computePvStorageFormulaAdvice(intervals, { customerType: 'home', minActiveDays: 1 }),
      hybrid
    );

    expect(hybrid.usedCustomerType).toBe('home');
    expect(hybrid.simulationAdvice.recommended.capacityKwh).toBeLessThanOrEqual(40);
    expect(hybrid.simulationAdvice.recommended.cyclesPerYear).toBeGreaterThan(80);
    expect(hybrid.simulationAdvice.recommended.importReductionKwhAnnualized).toBeGreaterThan(0);
    expect(sizing.pvSelfConsumptionAdvice?.simulationAdvice.recommended.capacityKwh).toBe(
      hybrid.simulationAdvice.recommended.capacityKwh
    );
  });

  it('does not allow 2090 or 5015 kWh as home recommendations in hybrid PV advice', () => {
    const rows = Array.from({ length: 60 }, (_, dayIndex) => {
      const base = Date.UTC(2024, 5, 1 + dayIndex, 0, 0);
      return [
        { timestamp: new Date(base + 11 * 60 * 60 * 1000).toISOString(), consumptionKwh: 0, exportKwh: 20 },
        { timestamp: new Date(base + 19 * 60 * 60 * 1000).toISOString(), consumptionKwh: 10, exportKwh: 0 }
      ];
    }).flat();
    const intervals = processIntervals(rows, 500);
    const hybrid = computePvSelfConsumptionAdvice(intervals, { customerType: 'home' });

    expect([2090, 5015]).not.toContain(hybrid.simulationAdvice.recommended.capacityKwh);
    expect(hybrid.simulationAdvice.allScenarios.some((scenario) => scenario.capacityKwh === 2090)).toBe(false);
  });

  it('does not select 5015 kWh in business mode when the practical need stays below 2090 kWh', () => {
    const rows = Array.from({ length: 45 }, (_, dayIndex) => {
      const base = Date.UTC(2024, 6, 1 + dayIndex, 0, 0);
      return [
        { timestamp: new Date(base + 12 * 60 * 60 * 1000).toISOString(), consumptionKwh: 0, exportKwh: 140 },
        { timestamp: new Date(base + 18 * 60 * 60 * 1000).toISOString(), consumptionKwh: 120, exportKwh: 0 }
      ];
    }).flat();
    const intervals = processIntervals(rows, 500);
    const hybrid = computePvSelfConsumptionAdvice(intervals, { customerType: 'business' });

    expect(hybrid.usedCustomerType).toBe('business');
    expect(hybrid.simulationAdvice.recommended.capacityKwh).not.toBe(5015);
    expect(
      hybrid.simulationAdvice.allScenarios.find((scenario) => scenario.capacityKwh === 5015)?.isEligible
    ).toBe(false);
  });

  it('anchors business PV recommendation near the P75 storage need instead of selecting the smallest high-cycle option', () => {
    const rows = Array.from({ length: 60 }, (_, dayIndex) => {
      const base = Date.UTC(2024, 6, 1 + dayIndex, 0, 0);
      return [
        { timestamp: new Date(base + 12 * 60 * 60 * 1000).toISOString(), consumptionKwh: 0, exportKwh: 1500 },
        { timestamp: new Date(base + 19 * 60 * 60 * 1000).toISOString(), consumptionKwh: 1500, exportKwh: 0 }
      ];
    }).flat();
    const intervals = processIntervals(rows, 5000);
    const hybrid = computePvSelfConsumptionAdvice(intervals, { customerType: 'business' });
    expect(hybrid.formulaAdvice.p75StorageNeedKwh).toBe(1500);
    expect(hybrid.simulationAdvice.recommended.capacityKwh).not.toBe(64);
    expect(hybrid.simulationAdvice.allScenarios.find((scenario) => scenario.capacityKwh === 64)?.excludedReason).toBeUndefined();
  });

  it('selects earliest timestamp when max observed kW ties', () => {
    const tieRows = [
      { timestamp: '2024-01-01T00:00:00.000Z', consumptionKwh: 200 },
      { timestamp: '2024-01-01T00:15:00.000Z', consumptionKwh: 200 },
      { timestamp: '2024-01-01T00:30:00.000Z', consumptionKwh: 100 }
    ];
    const intervals = processIntervals(tieRows, 500);
    const result = findMaxObserved(intervals);

    expect(result.maxObservedKw).toBeCloseTo(800, 5);
    expect(result.maxObservedTimestamp).toBe('2024-01-01T00:00:00.000Z');
  });

  it('returns top 20 exceeded intervals sorted by excess desc then timestamp asc', () => {
    const manyRows = Array.from({ length: 25 }, (_, idx) => {
      const consumptionKw = 510 + idx;
      return {
        timestamp: new Date(Date.UTC(2024, 0, 2, 0, idx * 15)).toISOString(),
        consumptionKwh: consumptionKw * 0.25
      };
    });
    manyRows[20].consumptionKwh = manyRows[21].consumptionKwh;

    const intervals = processIntervals(manyRows, 500);
    const top20 = selectTopExceededIntervals(intervals, '2024-01-02', 20);

    expect(top20).toHaveLength(20);
    expect(top20[0].excess_kW).toBeGreaterThanOrEqual(top20[1].excess_kW);
    const tsA = new Date(Date.UTC(2024, 0, 2, 5, 0)).toISOString();
    const tsB = new Date(Date.UTC(2024, 0, 2, 5, 15)).toISOString();
    expect(top20.findIndex((interval) => interval.timestamp === tsA)).toBeLessThan(
      top20.findIndex((interval) => interval.timestamp === tsB)
    );
  });

  it('stores one peak timestamp per event based on max excess and earliest tie', () => {
    const eventRows = [
      { timestamp: '2024-01-01T00:00:00.000Z', consumptionKwh: 140 },
      { timestamp: '2024-01-01T00:15:00.000Z', consumptionKwh: 180 },
      { timestamp: '2024-01-01T00:30:00.000Z', consumptionKwh: 180 },
      { timestamp: '2024-01-01T00:45:00.000Z', consumptionKwh: 100 }
    ];
    const intervals = processIntervals(eventRows, 500);
    const events = groupPeakEvents(intervals);

    expect(events).toHaveLength(1);
    expect(events[0].maxExcessKw).toBeCloseTo(220, 5);
    expect(events[0].peakTimestamp).toBe('2024-01-01T00:15:00.000Z');
  });

  it('lists individual exceedance intervals as separate peak moments (no duration clustering in table source)', () => {
    const rows = [
      { timestamp: '2024-01-01T00:00:00.000Z', consumptionKwh: 100 }, // no exceed
      { timestamp: '2024-01-01T00:15:00.000Z', consumptionKwh: 140 }, // exceed
      { timestamp: '2024-01-01T00:30:00.000Z', consumptionKwh: 140 }, // exceed (same event, duration=2)
      { timestamp: '2024-01-01T00:45:00.000Z', consumptionKwh: 100 }, // no exceed
      { timestamp: '2024-01-01T01:00:00.000Z', consumptionKwh: 140 } // exceed (second event, duration=1)
    ];
    const intervals = processIntervals(rows, 500);
    const events = groupPeakEvents(intervals);
    const peakMoments = listPeakMoments(intervals);

    expect(events).toHaveLength(2);
    expect(events.map((event) => event.durationIntervals)).toEqual([2, 1]);
    expect(peakMoments).toHaveLength(3);
    expect(peakMoments.map((moment) => moment.timestamp)).toEqual([
      '2024-01-01T00:15:00.000Z',
      '2024-01-01T00:30:00.000Z',
      '2024-01-01T01:00:00.000Z'
    ]);
  });

  it('builds a full 96-point day profile and fills missing quarters with 0', () => {
    const sparseRows = [
      { timestamp: '2024-01-03T00:15:00+01:00', consumptionKwh: 25 },
      { timestamp: '2024-01-03T12:30:00+01:00', consumptionKwh: 50 },
      { timestamp: '2024-01-03T23:45:00+01:00', consumptionKwh: 75 },
      { timestamp: '2024-01-04T00:00:00+01:00', consumptionKwh: 100 }
    ];
    const intervals = processIntervals(sparseRows, 500);
    const profile = buildDayProfile(intervals, '2024-01-03');

    expect(profile).toHaveLength(96);
    expect(profile[0]).toEqual({
      timestampLabel: '00:00',
      timestampIso: new Date(2024, 0, 3, 0, 0, 0, 0).toISOString(),
      observedKw: 0
    });
    expect(profile[1].observedKw).toBeCloseTo(100, 5);
    expect(profile[50].observedKw).toBeCloseTo(200, 5);
    expect(profile[95]).toEqual({
      timestampLabel: '23:45',
      timestampIso: new Date(2024, 0, 3, 23, 45, 0, 0).toISOString(),
      observedKw: 300
    });
  });

  it('maps local winter midnight interval to slot 0 for Amsterdam day profile', () => {
    const winterRows = [{ timestamp: '2024-11-20T00:00:00+01:00', consumptionKwh: 25 }];
    const intervals = processIntervals(winterRows, 500);
    const profile = buildDayProfile(intervals, '2024-11-20');

    expect(profile).toHaveLength(96);
    expect(profile[0].observedKw).toBe(100);
    expect(profile.slice(1).every((point) => point.observedKw === 0)).toBe(true);
  });

  it('maps 22:00Z to slot 0 of next Amsterdam day during DST', () => {
    const dstRows = [{ timestamp: '2024-09-12T22:00:00.000Z', consumptionKwh: 25 }];
    const intervals = processIntervals(dstRows, 500);
    const profile = buildDayProfile(intervals, '2024-09-13', 15, 'Europe/Amsterdam');

    expect(profile).toHaveLength(96);
    expect(profile[0].timestampLabel).toBe('00:00');
    expect(profile[0].observedKw).toBe(100);
    expect(profile.slice(1).every((point) => point.observedKw === 0)).toBe(true);
  });

  it('buildDayKwSeries aligns with buildDayProfile on 96 HH:mm slots', () => {
    const rows = [
      { timestamp: '2024-09-12T22:00:00.000Z', consumptionKwh: 25 },
      { timestamp: '2024-09-13T10:15:00+02:00', consumptionKwh: 30 }
    ];
    const intervals = processIntervals(rows, 500);
    const dayIso = '2024-09-13';
    const profile = buildDayProfile(intervals, dayIso, 15, 'Europe/Amsterdam');
    const daySeries = buildDayKwSeries(
      intervals.map((interval) => ({ timestamp: interval.timestamp, consumptionKw: interval.consumptionKw })),
      dayIso,
      15,
      'Europe/Amsterdam'
    );

    expect(daySeries).toHaveLength(96);
    expect(daySeries[0].timeLabel).toBe('00:00');
    expect(daySeries[0].consumptionKw).toBe(profile[0].observedKw);
    expect(daySeries[0].timeLabel).toBe(profile[0].timestampLabel);
    expect(daySeries[41].timeLabel).toBe('10:15');
    expect(daySeries[41].consumptionKw).toBe(profile[41].observedKw);
  });

  it('chooses 2x261 kWh for R=500 as lowest cost valid configuration', () => {
    const result = selectMinimumCostBatteryOptions(500);
    expect(result.recommendedProduct?.label).toBe('2x 261 kWh (modulair)');
    expect(result.recommendedProduct?.capacityKwh).toBe(522);
    expect(result.recommendedProduct?.totalPriceEur).toBeCloseTo(87991.92, 2);
  });

  it('chooses 2.09 MWh for R=2000 when cheaper than modular alternatives', () => {
    const result = selectMinimumCostBatteryOptions(2000);
    expect(result.recommendedProduct?.label).toBe('WattsNext All-in-one Container 2.09 MWh');
    expect(result.recommendedProduct?.capacityKwh).toBe(2090);
    expect(result.recommendedProduct?.totalPriceEur).toBeCloseTo(318658.06, 2);
  });

  it('chooses modular 261 kWh stack for R=2600 because it is cheaper than 5.015 MWh', () => {
    const result = selectMinimumCostBatteryOptions(2600);
    expect(result.recommendedProduct?.label).toBe('10x 261 kWh (modulair)');
    expect(result.recommendedProduct?.capacityKwh).toBe(2610);
    expect(result.recommendedProduct?.totalPriceEur).toBeCloseTo(439959.6, 2);
  });

  it('handles very large modular sizing needs without exhaustive combination search', () => {
    const result = selectMinimumCostBatteryOptions(10000, 5000);

    expect(result.noFeasibleBatteryByPower).toBe(false);
    expect(result.recommendedProduct?.capacityKwh).toBeGreaterThanOrEqual(10000);
    expect(result.recommendedProduct?.powerKw).toBeGreaterThanOrEqual(5000);
    expect(result.recommendedProduct?.label).toBe('40x 261 kWh (modulair)');
  });

  it('does not return an empty modular label when no battery capacity is required', () => {
    const result = selectMinimumCostBatteryOptions(0, 0);

    expect(result.recommendedProduct).toBeNull();
    expect(result.alternativeProduct).toBeNull();
    expect(result.noFeasibleBatteryByPower).toBe(false);
  });

  it('chooses 1x96 over 2x64 for R=70 by total price', () => {
    const result = selectMinimumCostBatteryOptions(70);
    expect(result.recommendedProduct?.label).toBe('1x 96 kWh (modulair)');
    expect(result.recommendedProduct?.capacityKwh).toBe(96);
    expect(result.recommendedProduct?.totalPriceEur).toBeCloseTo(27335, 2);
  });

  it('chooses 261 kWh when it is cheaper than the 232 kWh module', () => {
    const result = selectMinimumCostBatteryOptions(200, 100);

    expect(result.noFeasibleBatteryByPower).toBe(false);
    expect(result.recommendedProduct?.label).toBe('1x 261 kWh (modulair)');
    expect(result.recommendedProduct?.capacityKwh).toBe(261);
    expect(result.recommendedProduct?.powerKw).toBe(125);
    expect(result.recommendedProduct?.totalPriceEur).toBeCloseTo(43995.96, 2);
  });

  it('uses the updated backend prices for 64, 96 and 232 kWh modules', () => {
    const result64 = selectMinimumCostBatteryOptions(60, 20);
    const result96 = selectMinimumCostBatteryOptions(70, 40);

    expect(result64.recommendedProduct?.totalPriceEur).toBeCloseTo(19309, 2);
    expect(result96.recommendedProduct?.totalPriceEur).toBeCloseTo(27335, 2);
    expect(BATTERY_OPTIONS.find((option) => option.capacityKwh === 232)?.unitPriceEur).toBe(46247);
  });

  it('selects cheapest modular mix instead of only repeating one battery type', () => {
    const result = selectMinimumCostBatteryOptions(300, 145);

    expect(result.noFeasibleBatteryByPower).toBe(false);
    expect(result.recommendedProduct?.label).toBe('1x 64 kWh + 1x 261 kWh (modulair)');
    expect(result.recommendedProduct?.capacityKwh).toBe(325);
    expect(result.recommendedProduct?.powerKw).toBe(155);
    expect(result.recommendedProduct?.totalPriceEur).toBeCloseTo(63304.96, 2);
    expect(result.recommendedProduct?.breakdown).toEqual([
      {
        type: '64 kWh',
        count: 1,
        unitCapacityKwh: 64,
        unitPriceEur: 19309,
        totalPriceEur: 19309
      },
      {
        type: '261 kWh',
        count: 1,
        unitCapacityKwh: 261,
        unitPriceEur: 43995.96,
        totalPriceEur: 43995.96
      }
    ]);
  });

  it('selects the cheapest purchase option for 74.67 kWh and 62.02 kW sizing need', () => {
    const result = selectMinimumCostBatteryOptions(74.67, 62.02);

    expect(result.noFeasibleBatteryByPower).toBe(false);
    expect(result.recommendedProduct?.label).toBe('1x 261 kWh (modulair)');
    expect(result.recommendedProduct?.capacityKwh).toBe(261);
    expect(result.recommendedProduct?.powerKw).toBe(125);
    expect(result.recommendedProduct?.totalPriceEur).toBeCloseTo(43995.96, 2);
  });

  it('filters out candidates that meet kWh but not kW and selects a power-feasible option', () => {
    const result = selectMinimumCostBatteryOptions(70, 60);

    expect(result.noFeasibleBatteryByPower).toBe(false);
    expect(result.recommendedProduct?.label).toBe('2x 64 kWh (modulair)');
    expect(result.recommendedProduct?.capacityKwh).toBe(128);
    expect(result.recommendedProduct?.powerKw).toBe(60);
  });

  it('chooses the cheapest candidate that satisfies both kWh and kW', () => {
    const result = selectMinimumCostBatteryOptions(240, 120);

    expect(result.noFeasibleBatteryByPower).toBe(false);
    expect(result.recommendedProduct?.label).toBe('1x 261 kWh (modulair)');
    expect(result.recommendedProduct?.capacityKwh).toBe(261);
    expect(result.recommendedProduct?.powerKw).toBe(125);
  });

  it('treats near-15-minute timestamp deltas as valid in data quality report', () => {
    const startMs = Date.UTC(2024, 0, 1, 0, 0, 0, 0);
    const rows = [
      { timestamp: new Date(startMs).toISOString(), consumptionKwh: 1 },
      { timestamp: new Date(startMs + 899_999).toISOString(), consumptionKwh: 1 }, // 14.999983 min
      { timestamp: new Date(startMs + 1_800_000).toISOString(), consumptionKwh: 1 }, // +15.000017 min
    ];

    const report = buildDataQualityReport(rows);

    expect(report.non15MinIntervals).toBe(0);
    expect(report.missingIntervalsCount).toBe(0);
  });

  it('keeps PV charging power per quarter-hour despite an initial 30-minute gap', () => {
    const intervals = processIntervals([
      { timestamp: '2024-01-01T10:00:00.000Z', consumptionKwh: 0, pvKwh: 0 },
      { timestamp: '2024-01-01T10:30:00.000Z', consumptionKwh: 0, pvKwh: 0 },
      { timestamp: '2024-01-01T10:45:00.000Z', consumptionKwh: 0, pvKwh: 0 },
      { timestamp: '2024-01-01T11:00:00.000Z', consumptionKwh: 0, pvKwh: 40 }
    ], 500);
    const result = simulatePvBatteryScenario(
      intervals,
      { capacityKwh: 64, usableFraction: 1, chargePowerKw: 32, dischargePowerKw: 32, roundTripEfficiency: 1 },
      { intervalMinutesFallback: 15, startSocFraction: 0, minSocFraction: 0, maxSocFraction: 1, resetSocDaily: false, allowCarryOver: true }
    );

    expect(result.chargedFromPvKwh).toBeCloseTo(8, 5);
  });

  it('reports missing and duplicate quarter-hour measurements', () => {
    const start = Date.UTC(2024, 0, 1, 0, 0);
    const report = buildDataQualityReport([
      { timestamp: new Date(start).toISOString(), consumptionKwh: 1 },
      { timestamp: new Date(start).toISOString(), consumptionKwh: 1 },
      { timestamp: new Date(start + 30 * 60_000).toISOString(), consumptionKwh: 1 }
    ]);

    expect(report.missingIntervalsCount).toBe(1);
    expect(report.duplicateCount).toBe(1);
    expect(report.warnings.join(' ')).toContain('duplicate timestamps');
    expect(report.warnings.join(' ')).toContain('non-15-minute interval transitions');
  });

  it('uses measured import and export as the PV battery net flow while preserving both totals', () => {
    const mapping = autoDetectColumns(['Tijdstip', 'P1 import (kWh)', 'P1 export (kWh)', 'PV opwek (kWh)'])!;
    const mapped = mapRows([
      { Tijdstip: '2025-06-01 12:00', 'P1 import (kWh)': 2, 'P1 export (kWh)': 3, 'PV opwek (kWh)': 4 }
    ], mapping);
    const result = runAnalysis(mapped, {
      ...defaultAnalysisSettings,
      analysisType: 'PV_SELF_CONSUMPTION',
      interpretationMode: 'INTERVAL'
    })!;

    expect(result.intervals[0]).toMatchObject({ consumptionKwh: 3, importKwh: 2, exportKwh: 3, pvKwh: 4 });
    const flow = derivePvIntervalFlow(result.intervals[0]);
    expect(flow.surplusKwh).toBe(1);
    expect(flow.loadDeficitKwh).toBe(0);
  });

  it('derives 5 kWh total use from 2 kWh P1 import and 3 kWh PV with no export', () => {
    const mapping = autoDetectColumns(['Tijdstip', 'P1 import (kWh)', 'P1 export (kWh)', 'PV opwek (kWh)'])!;
    const mapped = mapRows([
      { Tijdstip: '2025-06-01 12:00', 'P1 import (kWh)': 2, 'P1 export (kWh)': 0, 'PV opwek (kWh)': 3 }
    ], mapping);
    const result = runAnalysis(mapped, {
      ...defaultAnalysisSettings,
      analysisType: 'PV_SELF_CONSUMPTION',
      interpretationMode: 'INTERVAL'
    })!;

    expect(result.intervals[0]).toMatchObject({ consumptionKwh: 5, importKwh: 2, exportKwh: 0, pvKwh: 3 });
    const flow = derivePvIntervalFlow(result.intervals[0]);
    expect(flow.loadDeficitKwh).toBe(2);
    expect(flow.surplusKwh).toBe(0);
  });
});
