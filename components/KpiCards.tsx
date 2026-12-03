import type { AnalysisType } from '@/lib/analysis';
import type { SizingResult } from '@/lib/calculations';
import { formatTimestamp } from '@/lib/datetime';
import type { PvSummary } from '@/lib/simulation';

interface KpiCardsProps {
  analysisType: AnalysisType;
  maxObservedKw: number;
  maxObservedTimestamp: string | null;
  exceedanceIntervals: number;
  sizing: SizingResult;
  pvSummary: PvSummary | null;
}

export function KpiCards({
  analysisType,
  maxObservedKw,
  maxObservedTimestamp,
  exceedanceIntervals,
  sizing
}: KpiCardsProps) {
  const cards =
    analysisType === 'PV_SELF_CONSUMPTION'
      ? [
          {
            label: 'Totale netafname',
            value: `${(sizing.pvFormulaAdvice?.totals.totalImportKwh ?? 0).toFixed(2)} kWh`
          },
          {
            label: 'Totale teruglevering',
            value: `${(sizing.pvFormulaAdvice?.totals.totalExportKwh ?? 0).toFixed(2)} kWh`
          },
          {
            label: 'P50 theoretisch/dag',
            value: `${(sizing.pvFormulaAdvice?.percentiles.p50StorageNeedKwh ?? 0).toFixed(2)} kWh`
          },
          {
            label: 'P75 theoretisch/dag',
            value: `${(sizing.pvFormulaAdvice?.percentiles.p75StorageNeedKwh ?? 0).toFixed(2)} kWh`
          },
          {
            label: 'Aanbevolen',
            value: sizing.recommendedProduct
              ? `${sizing.recommendedProduct.capacityKwh} kWh`
              : sizing.pvSelfConsumptionAdvice?.simulationAdvice.recommended.importReductionKwhAnnualized === 0
                ? 'Geen batterij aanbevolen'
                : 'Geen haalbare optie',
            subtext:
              sizing.pvSelfConsumptionAdvice != null
                ? `${sizing.pvSelfConsumptionAdvice.simulationAdvice.recommended.dischargePowerKw.toFixed(1)} kW / ${sizing.pvSelfConsumptionAdvice.simulationAdvice.recommended.cyclesPerYear.toFixed(0)} cycli/jaar`
                : undefined
          }
        ]
      : [
          {
            label: 'Maximaal gemeten kW',
            value: maxObservedKw.toFixed(2),
            subtext: maxObservedTimestamp ? formatTimestamp(maxObservedTimestamp) : '-'
          },
          { label: 'Overschrijdingsintervallen', value: String(exceedanceIntervals) },
          { label: 'Benodigd kWh', value: sizing.kWhNeeded.toFixed(2) },
          { label: 'Benodigd kW', value: sizing.kWNeeded.toFixed(2) },
          {
            label: 'Aanbevolen',
            value: sizing.recommendedProduct ? sizing.recommendedProduct.label : 'Geen haalbare optie',
            subtext: sizing.recommendedScenarioRemainingIntervals == null
              ? undefined
              : `Doel gehaald (${((sizing.recommendedScenarioAchievedCompliance ?? 0) * 100).toFixed(1)}%) · ${sizing.recommendedScenarioRemainingIntervals} kwartieren restoverschrijding · ${sizing.recommendedScenarioRemainingKw?.toFixed(1) ?? '0.0'} kW max.`
          }
        ];

  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
      {cards.map((card) => (
        <div key={card.label} className="wx-card p-3">
          <div className="text-xs uppercase tracking-wide text-slate-500">{card.label}</div>
          <div className="text-lg font-semibold text-slate-900">{card.value}</div>
          {'subtext' in card && card.subtext ? <div className="text-xs text-slate-500">{card.subtext}</div> : null}
        </div>
      ))}
    </div>
  );
}
