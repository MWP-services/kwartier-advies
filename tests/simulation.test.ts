import { describe, expect, it } from 'vitest';
import { processIntervals, selectMinimumCostBatteryOptions } from '@/lib/calculations';
import { defaultAnalysisSettings } from '@/lib/analysis';
import { runAnalysis } from '@/lib/clientAnalysis';
import { resolveBatteryPhysics } from '@/lib/batteryPhysics';
import {
  generateScenarioOptions,
  orderScenariosForRecommendationDisplay,
  simulateAllScenarios,
  simulateAllPvScenarios,
  simulateBatteryProductScenario,
  simulatePvScenario,
  simulateSingleScenario
} from '@/lib/simulation';

const rows = Array.from({ length: 32 }, (_, idx) => ({
  timestamp: new Date(Date.UTC(2024, 0, 1, 0, idx * 15)).toISOString(),
  consumptionKwh: idx % 8 === 0 || idx % 8 === 1 ? 180 : 60
}));

describe('simulation', () => {
  it('recharges and discharges repeatedly instead of only once', () => {
    const intervals = processIntervals(rows, 500);
    const result = simulateSingleScenario(intervals, 64, 300, 300, { initialSocRatio: 0 });

    expect(result.exceedanceEnergyKwhAfter).toBeLessThan(result.exceedanceEnergyKwhBefore);
    expect(result.achievedComplianceDataset).toBeGreaterThan(0);
    expect(result.exceedanceIntervalsAfter).toBeLessThanOrEqual(result.exceedanceIntervalsBefore);
  });

  it('returns a compact relevant scenario set including fixed jumps', () => {
    const intervals = processIntervals(rows, 500);
    const scenarios = simulateAllScenarios(intervals, 200, 500);
    expect(scenarios.length).toBeLessThanOrEqual(12);
    expect(scenarios.find((scenario) => scenario.capacityKwh === 2090)).toBeTruthy();
    expect(scenarios.find((scenario) => scenario.capacityKwh === 5015)).toBeTruthy();
  });

  it('reports dataset and daily average compliance separately', () => {
    const unevenRows = [
      ...Array.from({ length: 8 }, (_, idx) => ({
        timestamp: new Date(Date.UTC(2024, 0, 1, 0, idx * 15)).toISOString(),
        consumptionKwh: idx < 2 ? 220 : 50
      })),
      ...Array.from({ length: 8 }, (_, idx) => ({
        timestamp: new Date(Date.UTC(2024, 0, 2, 0, idx * 15)).toISOString(),
        consumptionKwh: idx < 4 ? 140 : 60
      }))
    ];

    const intervals = processIntervals(unevenRows, 500);
    const result = simulateSingleScenario(intervals, 64, 300, 380, { initialSocRatio: 0.25 });

    expect(result.achievedComplianceDataset).toBeGreaterThanOrEqual(0);
    expect(result.achievedComplianceDataset).toBeLessThanOrEqual(1);
    expect(result.achievedComplianceDailyAverage).toBeGreaterThanOrEqual(0);
    expect(result.achievedComplianceDailyAverage).toBeLessThanOrEqual(1);
  });

  it('larger battery achieves equal or better compliance than smaller battery', () => {
    const intervals = processIntervals(rows, 500);
    const small = simulateSingleScenario(intervals, 64, 300, 300, { initialSocRatio: 0 });
    const large = simulateSingleScenario(intervals, 261, 300, 300, { initialSocRatio: 0 });

    expect(large.achievedComplianceDataset).toBeGreaterThanOrEqual(small.achievedComplianceDataset);
  });

  it('target=500 includes nearby modular 2x261 (522 kWh)', () => {
    const options = generateScenarioOptions({ targetKwh: 500, maxTotalOptions: 12 });
    expect(options.find((option) => option.label === '2x261 (522 kWh)')).toBeTruthy();
  });

  it('target=500 includes nearby modular 2x232 (464 kWh)', () => {
    const options = generateScenarioOptions({ targetKwh: 500, maxTotalOptions: 12 });
    expect(options.find((option) => option.label === '2x232 (464 kWh)')).toBeTruthy();
  });

  it('includes smaller-than-target options so impact progression remains visible', () => {
    const options = generateScenarioOptions({ targetKwh: 500, maxTotalOptions: 12 });

    expect(options.some((option) => option.capacityKwh < 500)).toBe(true);
    expect(options.some((option) => option.capacityKwh >= 500)).toBe(true);
  });

  it('target=70 includes close modular options around 64/96', () => {
    const options = generateScenarioOptions({ targetKwh: 70, maxTotalOptions: 12 });
    const has1x96 = options.some((option) => option.label === '1x96 (96 kWh)');
    const has2x64 = options.some((option) => option.label === '2x64 (128 kWh)');
    expect(has1x96 || has2x64).toBe(true);
  });

  it('scenario options are deduplicated by capacity', () => {
    const options = generateScenarioOptions({ targetKwh: 500, maxTotalOptions: 12 });
    const uniqueCapacities = new Set(options.map((option) => option.capacityKwh));
    expect(uniqueCapacities.size).toBe(options.length);
  });

  it('simulates and displays exact mixed-module products by product mix identity', () => {
    const products = selectMinimumCostBatteryOptions(300, 145);
    const recommended = products.recommendedProduct!;
    const alternative = products.alternativeProduct!;
    const intervals = processIntervals([
      { timestamp: '2024-01-01T00:00:00.000Z', consumptionKwh: 25 },
      { timestamp: '2024-01-01T00:15:00.000Z', consumptionKwh: 60 }
    ], 100);
    const recommendedScenario = simulateBatteryProductScenario(intervals, recommended, 145);
    const alternativeScenario = simulateBatteryProductScenario(intervals, alternative, 145);
    const displayed = orderScenariosForRecommendationDisplay(
      [recommendedScenario, alternativeScenario], recommended.capacityKwh, 9,
      [recommended.productKey!, alternative.productKey!]
    );

    expect(recommended.capacityKwh).toBe(325);
    expect(recommended.powerKw).toBe(155);
    expect(recommendedScenario.optionLabel).toBe(recommended.label);
    expect(recommendedScenario.productKey).toBe(recommended.productKey);
    expect(recommendedScenario.maxDischargeKw).toBe(155);
    expect(recommendedScenario.maxChargeKw).toBe(157);
    expect(recommendedScenario.usableCapacityKwh).toBeCloseTo((64.3 + 261.24) * 0.9, 5);
    expect(recommendedScenario.chargeEfficiency).toBeCloseTo(Math.sqrt(0.9), 5);
    expect(recommendedScenario.dischargeEfficiency).toBeCloseTo(Math.sqrt(0.9), 5);
    expect(displayed.map((scenario) => scenario.productKey)).toEqual([recommended.productKey, alternative.productKey]);
  });

  it('includes exact recommended and alternative product simulations in peak-shaving analysis', () => {
    const rows = Array.from({ length: 7 }, (_, index) => ({
      timestamp: new Date(Date.UTC(2024, 0, 1, 0, index * 15)).toISOString(),
      consumptionKwh: 157.5
    }));
    const result = runAnalysis(rows, {
      ...defaultAnalysisSettings,
      analysisType: 'PEAK_SHAVING',
      contractedPowerKw: 500,
      method: 'MAX_PEAK',
      compliance: 0.95,
      safetyFactor: 1.2,
      efficiency: 0.9,
      interpretationMode: 'INTERVAL'
    })!;
    const mixed = selectMinimumCostBatteryOptions(300, 145).recommendedProduct!;
    const recommendedScenario = result.scenarios.find((scenario) => scenario.productKey === mixed.productKey)!;
    const alternativeScenario = result.scenarios.find((scenario) => scenario.productKey === result.sizing.alternativeProduct?.productKey);

    expect(mixed.capacityKwh).toBe(325);
    expect(mixed.powerKw).toBe(155);
    expect(recommendedScenario.optionLabel).toBe(mixed.label);
    expect(recommendedScenario?.maxDischargeKw).toBe(155);
    expect(alternativeScenario?.optionLabel).toBe(result.sizing.alternativeProduct?.label);
    expect(alternativeScenario).toBeDefined();
  });

  it('chooses the cheapest simulated option meeting a lower energy-reduction target across long and short peaks', () => {
    const rows = [
      ...Array.from({ length: 12 }, (_, index) => ({
        timestamp: new Date(Date.UTC(2024, 0, 1, 0, index * 15)).toISOString(),
        consumptionKwh: 127.5
      })),
      { timestamp: '2024-01-02T00:00:00.000Z', consumptionKwh: 145 },
      { timestamp: '2024-01-02T00:15:00.000Z', consumptionKwh: 125 }
    ];
    const result = runAnalysis(rows, {
      ...defaultAnalysisSettings,
      analysisType: 'PEAK_SHAVING', contractedPowerKw: 500, method: 'MAX_PEAK',
      compliance: 0.5, safetyFactor: 1.2, efficiency: 0.9, interpretationMode: 'INTERVAL'
    })!;
    const selected = result.scenarios.find((scenario) => scenario.productKey === result.sizing.recommendedProduct?.productKey)!;
    const cheaper = result.scenarios.filter((scenario) => scenario.productPriceEur! < selected.productPriceEur!)
      .filter((scenario) => scenario.achievedComplianceDataset >= 0.5);

    expect(result.sizing.noScenarioMeetsCompliance).toBe(false);
    expect(selected.achievedComplianceDataset).toBeGreaterThanOrEqual(0.5);
    expect(cheaper).toHaveLength(0);
    expect(selected.exceedanceIntervalsAfter).toBeGreaterThan(0);
    expect(selected.maxRemainingExcessKw).toBeGreaterThan(0);
  });

  it('does not choose a battery that only works on initial charge when several days have no charging headroom', () => {
    const rows = Array.from({ length: 3 }, (_, day) => [
      ...Array.from({ length: 28 }, (_, quarter) => ({
        timestamp: new Date(Date.UTC(2024, 0, day + 1, 0, quarter * 15)).toISOString(),
        consumptionKwh: 127.5
      })),
      { timestamp: new Date(Date.UTC(2024, 0, day + 1, 7, 0)).toISOString(), consumptionKwh: 125 }
    ]).flat();
    const result = runAnalysis(rows, {
      ...defaultAnalysisSettings,
      analysisType: 'PEAK_SHAVING', contractedPowerKw: 500, method: 'MAX_PEAK',
      compliance: 1, safetyFactor: 1, efficiency: 0.9, interpretationMode: 'INTERVAL'
    })!;
    const selected = result.scenarios.find((scenario) => scenario.productKey === result.sizing.recommendedProduct?.productKey)!;
    const smallestOption = result.scenarios.find((scenario) => scenario.capacityKwh === 64)!;

    expect(result.sizing.noScenarioMeetsCompliance).toBe(false);
    expect(selected.exceedanceIntervalsAfter).toBe(0);
    expect(selected.capacityKwh).toBeGreaterThan(64);
    expect(smallestOption.exceedanceIntervalsAfter).toBeGreaterThan(0);
  });

  it('clears the recommendation when no simulated option reaches 100 percent coverage', () => {
    const rows = Array.from({ length: 16 }, (_, index) => ({
      timestamp: new Date(Date.UTC(2024, 0, 1, 0, index * 15)).toISOString(),
      consumptionKwh: 375
    }));
    const result = runAnalysis(rows, {
      ...defaultAnalysisSettings,
      analysisType: 'PEAK_SHAVING', contractedPowerKw: 500, method: 'MAX_PEAK',
      compliance: 1, safetyFactor: 1, efficiency: 0.9, interpretationMode: 'INTERVAL'
    })!;

    expect(result.sizing.noScenarioMeetsCompliance).toBe(true);
    expect(result.sizing.recommendedProduct).toBeNull();
    expect(result.scenarios.every((scenario) => scenario.exceedanceIntervalsAfter > 0)).toBe(true);
  });

  it('orders peak-shaving display scenarios with the recommendation near the middle', () => {
    const intervals = processIntervals(rows, 500);
    const scenarios = simulateAllScenarios(intervals, 62.02, 232, { initialSocRatio: 0 });
    const ordered = orderScenariosForRecommendationDisplay(scenarios, 232, 5);
    const recommendedIndex = ordered.findIndex((scenario) => scenario.capacityKwh === 232);

    expect(ordered).toHaveLength(5);
    expect(recommendedIndex).toBe(2);
    expect(ordered.slice(0, recommendedIndex).some((scenario) => scenario.exceedanceEnergyKwhAfter > 0)).toBe(true);
  });

  it('charges 64 kWh battery with its own max charge limit (32 kW)', () => {
    const chargeRows = [
      { timestamp: '2024-01-01T00:00:00.000Z', consumptionKwh: 43 * 0.25 },
      { timestamp: '2024-01-01T00:15:00.000Z', consumptionKwh: 2 * 0.25 }
    ];
    const intervals = processIntervals(chargeRows, 43);
    const result = simulateSingleScenario(intervals, 64, 300, 300, { initialSocRatio: 0 });

    expect(result.maxChargeKw).toBe(32);
    expect(result.endingSocKwh).toBeCloseTo(6.43 + 32 * 0.25 * Math.sqrt(0.9), 5);
    expect(result.shavedSeries[1].originalKw).toBeCloseTo(2, 5);
    expect(result.shavedSeries[1].shavedKw).toBeCloseTo(34, 5);
  });

  it('charges 96 kWh battery up to headroom when headroom is below max charge', () => {
    const chargeRows = [
      { timestamp: '2024-01-01T00:00:00.000Z', consumptionKwh: 43 * 0.25 },
      { timestamp: '2024-01-01T00:15:00.000Z', consumptionKwh: 2 * 0.25 }
    ];
    const intervals = processIntervals(chargeRows, 43);
    const result = simulateSingleScenario(intervals, 96, 300, 300, { initialSocRatio: 0 });

    expect(result.maxChargeKw).toBe(48);
    expect(result.endingSocKwh).toBeCloseTo(9.646 + 41 * 0.25 * Math.sqrt(0.9), 5);
  });

  it('limits discharge by battery maxDischargeKw (64 kWh => 30 kW)', () => {
    const dischargeRows = [{ timestamp: '2024-01-01T00:00:00.000Z', consumptionKwh: 143 * 0.25 }];
    const intervals = processIntervals(dischargeRows, 43);
    const result = simulateSingleScenario(intervals, 64, 300, 300, { initialSocRatio: 1 });

    expect(result.maxDischargeKw).toBe(30);
    expect(result.exceedanceEnergyKwhBefore).toBeCloseTo(25, 5);
    expect(result.exceedanceEnergyKwhAfter).toBeCloseTo(17.5, 5);
  });

  it('uses each scenario battery power capability by default (no fixed residual across all batteries)', () => {
    const onePeakRows = [{ timestamp: '2024-01-01T00:00:00.000Z', consumptionKwh: 143 * 0.25 }];
    const intervals = processIntervals(onePeakRows, 43); // excess = 100 kW => 25 kWh in one interval

    const small = simulateSingleScenario(intervals, 64, 60, 100, { initialSocRatio: 1 });
    const large = simulateSingleScenario(intervals, 261, 60, 100, { initialSocRatio: 1 });

    expect(small.exceedanceEnergyKwhAfter).toBeCloseTo(17.5, 5); // 30 kW discharge limit => 7.5 kWh shaved
    expect(large.exceedanceEnergyKwhAfter).toBeCloseTo(0, 5); // 125 kW discharge limit can shave full 100 kW interval
    expect(large.exceedanceEnergyKwhAfter).toBeLessThan(small.exceedanceEnergyKwhAfter);
  });

  it('plots only the charging power actually accepted by a nearly full battery', () => {
    const intervals = processIntervals([
      { timestamp: '2024-01-01T00:00:00.000Z', consumptionKwh: 60 }
    ], 500);
    const { maxSocKwh } = resolveBatteryPhysics(64);
    const result = simulateSingleScenario(intervals, 64, 300, 0, {
      initialSocRatio: (maxSocKwh - 0.01) / (maxSocKwh - resolveBatteryPhysics(64).minSocKwh)
    });
    expect(result.shavedSeries[0].shavedKw - result.shavedSeries[0].originalKw).toBeLessThanOrEqual(0.04 + 1e-8);
  });

  it('uses sizing discharge efficiency consistently so safetyFactor=1 can fully eliminate a matching exceedance', () => {
    const beforeExcessKwh = 5.72;
    const efficiency = 0.84;
    const kWhNeeded = beforeExcessKwh / efficiency;
    const { minSocKwh, maxSocKwh } = resolveBatteryPhysics(64);
    const rows = [{ timestamp: '2024-01-01T00:00:00.000Z', consumptionKwh: (43 + beforeExcessKwh / 0.25) * 0.25 }];
    const intervals = processIntervals(rows, 43);

    const result = simulateSingleScenario(intervals, 64, 100, 100, {
      initialSocRatio: kWhNeeded / (maxSocKwh - minSocKwh),
      dischargeEfficiency: efficiency
    });

    expect(result.exceedanceEnergyKwhBefore).toBeCloseTo(beforeExcessKwh, 6);
    expect(result.exceedanceEnergyKwhAfter).toBeLessThan(1e-6);
  });

  it('clamps after exceedance to zero when safety factor makes battery-side budget larger than before energy', () => {
    const beforeExcessKwh = 5.72;
    const efficiency = 0.84;
    const safetyFactor = 1.2;
    const kWhNeeded = (beforeExcessKwh / efficiency) * safetyFactor;
    const rows = [{ timestamp: '2024-01-01T00:00:00.000Z', consumptionKwh: (43 + beforeExcessKwh / 0.25) * 0.25 }];
    const intervals = processIntervals(rows, 43);

    const result = simulateSingleScenario(intervals, 64, 100, 100, {
      initialSocRatio: kWhNeeded / 64,
      dischargeEfficiency: efficiency
    });

    expect(result.exceedanceEnergyKwhBefore).toBeCloseTo(beforeExcessKwh, 6);
    expect(result.exceedanceEnergyKwhAfter).toBeLessThan(1e-6);
  });

  it('simulates PV charging first and then discharging to cover load', () => {
    const pvRows = [
      { timestamp: '2024-01-01T10:00:00.000Z', consumptionKwh: 5, pvKwh: 25 },
      { timestamp: '2024-01-01T10:15:00.000Z', consumptionKwh: 20, pvKwh: 5 }
    ];
    const intervals = processIntervals(pvRows, 500);
    const result = simulatePvScenario(intervals, 64, { initialSocRatio: 0, dischargeEfficiency: 1 });

    expect(result.exportedEnergyAfterKwh).toBeLessThan(result.exportedEnergyBeforeKwh ?? Infinity);
    expect(result.importedEnergyAfterKwh).toBeLessThan(result.importedEnergyBeforeKwh ?? Infinity);
    expect(result.selfConsumptionAfterKwh).toBeGreaterThan(result.selfConsumptionBeforeKwh ?? 0);
    expect(result.achievedSelfConsumption).toBeGreaterThan(0);
    expect(result.socSeries?.length).toBe(intervals.length);
  });

  it('treats export-only PV datasets as limited mode without inventing PV totals', () => {
    const exportOnlyRows = [
      { timestamp: '2024-01-01T10:00:00.000Z', consumptionKwh: 8, exportKwh: 20 },
      { timestamp: '2024-01-01T10:15:00.000Z', consumptionKwh: 12, exportKwh: 4 }
    ];
    const intervals = processIntervals(exportOnlyRows, 500);
    const result = simulatePvScenario(intervals, 64, { initialSocRatio: 0, dischargeEfficiency: 1 });

    expect(result.pvAnalysisMode).toBe('EXPORT_ONLY');
    expect(result.totalPvKwh).toBeNull();
    expect(result.achievedSelfConsumption).toBeNull();
    expect(result.exportedEnergyAfterKwh).toBeLessThan(result.exportedEnergyBeforeKwh ?? Infinity);
    expect(result.capturedExportEnergyKwh).toBeGreaterThan(0);
    expect(result.limitations ?? []).toEqual([]);
  });

  it('respects PV charging and discharging power limits within a 15-minute interval', () => {
    const pvRows = [
      { timestamp: '2024-01-01T10:00:00.000Z', consumptionKwh: 0, pvKwh: 40 },
      { timestamp: '2024-01-01T10:15:00.000Z', consumptionKwh: 30, pvKwh: 0 }
    ];
    const intervals = processIntervals(pvRows, 500);
    const result = simulatePvScenario(intervals, 64, { initialSocRatio: 0, dischargeEfficiency: 1 });

    expect(result.capturedExportEnergyKwh).toBeCloseTo(8, 5); // 32 kW charge limit -> 8 kWh
    expect(result.importedEnergyAfterKwh).toBeCloseTo(22.5, 5); // 30 kW discharge limit -> 7.5 kWh served
    expect(result.maxChargeKw).toBe(32);
    expect(result.maxDischargeKw).toBe(30);
  });

  it('returns home-focused PV scenario sets without industrial capacities', () => {
    const pvRows = Array.from({ length: 8 }, (_, idx) => ({
      timestamp: new Date(Date.UTC(2024, 0, 1, 8, idx * 15)).toISOString(),
      consumptionKwh: 5,
      pvKwh: 20
    }));
    const intervals = processIntervals(pvRows, 500);
    const scenarios = simulateAllPvScenarios(intervals, 200);

    expect(scenarios.find((scenario) => scenario.capacityKwh === 5)).toBeTruthy();
    expect(scenarios.find((scenario) => scenario.capacityKwh === 40)).toBeTruthy();
    expect(scenarios.find((scenario) => scenario.capacityKwh === 2090)).toBeFalsy();
    expect(scenarios.find((scenario) => scenario.capacityKwh === 5015)).toBeFalsy();
  });

  it('can return business PV scenario sets including larger modular options', () => {
    const pvRows = Array.from({ length: 8 }, (_, idx) => ({
      timestamp: new Date(Date.UTC(2024, 0, 1, 8, idx * 15)).toISOString(),
      consumptionKwh: 10,
      exportKwh: 80
    }));
    const intervals = processIntervals(pvRows, 500);
    const scenarios = simulateAllPvScenarios(intervals, 1000, undefined, 'BUSINESS_PV');

    expect(scenarios.find((scenario) => scenario.capacityKwh === 522)).toBeTruthy();
    expect(scenarios.find((scenario) => scenario.capacityKwh === 2090)).toBeTruthy();
  });

  it('allows later battery-to-grid export in PV_WITH_TRADING mode within discharge limits', () => {
    const pvRows = [
      { timestamp: '2024-01-01T10:00:00.000Z', consumptionKwh: 0, pvKwh: 24 },
      { timestamp: '2024-01-01T17:00:00.000Z', consumptionKwh: 0, pvKwh: 0 }
    ];
    const intervals = processIntervals(pvRows, 500);
    const result = simulatePvScenario(intervals, 64, {
      initialSocRatio: 0,
      dischargeEfficiency: 1,
      strategy: 'PV_WITH_TRADING',
      trading: {
        intervalSignals: {
          '2024-01-01T17:00:00.000Z': { sellNow: true }
        },
        prioritizeLoadBeforeGrid: true
      }
    });

    expect(result.pvStrategy).toBe('PV_WITH_TRADING');
    expect(result.shiftedExportedLaterKwh).toBeGreaterThan(0);
    expect(result.shiftedExportedLaterKwh).toBeLessThanOrEqual(7.5); // 30 kW max discharge for 15 minutes
    expect(result.totalUsefulDischargedEnergyKwh).toBeCloseTo(result.shiftedExportedLaterKwh ?? 0, 5);
  });

  it('does not export stored energy later in SELF_CONSUMPTION_ONLY mode', () => {
    const pvRows = [
      { timestamp: '2024-01-01T10:00:00.000Z', consumptionKwh: 0, pvKwh: 24 },
      { timestamp: '2024-01-01T17:00:00.000Z', consumptionKwh: 0, pvKwh: 0 }
    ];
    const intervals = processIntervals(pvRows, 500);
    const result = simulatePvScenario(intervals, 64, {
      initialSocRatio: 0,
      dischargeEfficiency: 1,
      strategy: 'SELF_CONSUMPTION_ONLY'
    });

    expect(result.pvStrategy).toBe('SELF_CONSUMPTION_ONLY');
    expect(result.shiftedExportedLaterKwh ?? 0).toBe(0);
  });
});
