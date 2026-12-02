import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { defaultAnalysisSettings } from '@/lib/analysis';
import { runAnalysis } from '@/lib/clientAnalysis';
import { generateInteractiveReportHtml } from '@/lib/reportHtml';
import type { PdfPayload } from '@/lib/pdf';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach } from 'vitest';
import { KpiCards } from '@/components/KpiCards';

afterEach(cleanup);
vi.stubGlobal('React', React);

describe('PV quarterly 90% recommendation', () => {
  it('uses zero capacity and recommends no product when PV cannot lower grid import', () => {
    const result = runAnalysis([
      { timestamp: '2024-01-01T05:00:00.000Z', consumptionKwh: 8, pvKwh: 0 },
      { timestamp: '2024-01-01T12:00:00.000Z', consumptionKwh: 0, pvKwh: 10 },
      { timestamp: '2024-01-01T18:00:00.000Z', consumptionKwh: 0, pvKwh: 0 }
    ], {
      ...defaultAnalysisSettings,
      analysisType: 'PV_SELF_CONSUMPTION',
      interpretationMode: 'INTERVAL'
    })!;

    expect(result.sizing.pvSelfConsumptionAdvice?.simulationAdvice.recommended.capacityKwh).toBe(0);
    expect(result.sizing.kWhNeeded).toBe(0);
    expect(result.sizing.recommendedProduct).toBeNull();
    expect(result.sizing.alternativeProduct).toBeNull();
    render(<KpiCards analysisType="PV_SELF_CONSUMPTION" maxObservedKw={0} maxObservedTimestamp={null}
      exceedanceIntervals={0} sizing={result.sizing} pvSummary={result.pvSummary} />);
    expect(screen.getByText('Geen batterij aanbevolen')).toBeVisible();

    const payload = {
      analysisType: 'PV_SELF_CONSUMPTION', reportVariant: 'advice', contractedPowerKw: 0,
      maxObservedKw: result.maxObservedKw, exceedanceCount: 0, compliance: 1, method: 'P95',
      efficiency: 0.9, safetyFactor: 1, sizing: result.sizing, quality: result.quality,
      topEvents: [], peakMoments: [], intervals: result.intervals, pvSummary: result.pvSummary,
      pvAdviceCharts: result.pvAdviceCharts, scenarios: result.scenarios
    } as PdfPayload;
    const report = generateInteractiveReportHtml(payload);

    expect(report).toContain('<div class="advice-title">Geen batterij aanbevolen</div>');
    expect(report).toContain('<tr><th>Aanbevolen batterij</th><td>Geen batterij aanbevolen</td></tr>');
    expect(result.sizing.recommendedProduct).toBeNull();
  });
});
