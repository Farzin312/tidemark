'use client';

import type { ActivityItemDto } from '@cadence/contracts';
import { Loader2, Plus, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { api, notifyDataChanged, type ProgressOverviewDto } from '../../lib/client/api';
import { useUnits, type Units, cmToDisplay, displayToCm, kgToDisplay, displayToKg } from '../../lib/client/units';
import { fmtDate, fmtTrim, localDate, titleCase } from '../../lib/client/format';
import { useApi } from '../../lib/client/hooks';
import { ChannelBadge } from '../activity/Receipts';
import { TideMascot } from '../mascot/TideMascot';
import { Num } from '../ui/Num';
import { useToast } from '../ui/Toast';
import { EmptyState, Segmented } from '../ui/kit';

type SourceChannel = ActivityItemDto['source_channel'];
type FilterKind = 'all' | 'body_weight' | 'body_fat_pct' | 'other';

type ObservationMaybeMeta = ProgressOverviewDto['weight']['observations'][number] & {
  id?: string;
  source_channel?: string | null;
  source?: string | null;
};

type MeasurementMaybeMeta = ProgressOverviewDto['measurements'][number] & {
  id?: string;
  measured_at?: string;
  source_channel?: string | null;
  source?: string | null;
};

export interface MeasurementHistoryRow {
  key: string;
  id: string | null;
  metric: string;
  value: number;
  unit: string;
  local_date: string;
  measured_at: string;
  source: string | null;
  excluded_from_trend?: boolean;
}

const METRIC_LABEL: Record<string, string> = {
  body_weight: 'Weight',
  body_fat_pct: 'Body fat',
  waist: 'Waist',
  hips: 'Hips',
  chest: 'Chest',
  neck: 'Neck',
  upper_arm: 'Upper arm',
  forearm: 'Forearm',
  thigh: 'Thigh',
  calf: 'Calf',
  resting_heart_rate: 'Resting HR',
};

const KNOWN_CHANNELS = new Set<SourceChannel>(['manual', 'agent', 'mcp', 'system']);

function isKnownChannel(value: string | null | undefined): value is SourceChannel {
  return typeof value === 'string' && KNOWN_CHANNELS.has(value as SourceChannel);
}

/** Convert readings at render time so deletion and receipt matching keep the original values. */
export function measurementDisplay(value: number, unit: string, units: Units) {
  if (unit === 'kg' || unit === 'lb' || unit === 'st') {
    return { value: kgToDisplay(displayToKg(value, unit), units.body_weight_unit), unit: units.body_weight_unit };
  }
  if (unit === 'cm' || unit === 'in') {
    return { value: cmToDisplay(displayToCm(value, unit), units.length_unit), unit: units.length_unit };
  }
  return { value, unit: unit === 'pct' ? '%' : unit };
}

function parseMeasurementActivity(
  item: ActivityItemDto,
  weightUnit: 'kg' | 'lb',
): { id: string; metric: string; value: number; unit: string; local_date: string; measured_at: string; source: SourceChannel } | null {
  if (item.action !== 'body_measurement.log' || !item.entity_id || item.outcome !== 'success') return null;
  const rawMetric = item.title.replace(/^Logged\s+/i, '').trim().toLowerCase().replace(/\s+/g, '_');
  const detailMatch = /^(\d+(?:\.\d+)?)\s*([a-z%]+)?/i.exec((item.detail ?? '').trim());
  if (!rawMetric || !detailMatch) return null;
  const rawValue = Number(detailMatch[1]);
  if (!Number.isFinite(rawValue)) return null;
  let unit = (detailMatch[2] ?? '').toLowerCase();
  let value = rawValue;
  if (rawMetric === 'body_weight') {
    const source = unit || 'kg';
    if (source === 'kg' || source === 'lb' || source === 'st') {
      value = kgToDisplay(displayToKg(rawValue, source), weightUnit);
      unit = weightUnit;
    }
  } else if (rawMetric === 'body_fat_pct') {
    unit = 'pct';
  }
  return {
    id: item.entity_id,
    metric: rawMetric,
    value,
    unit,
    local_date: localDate(new Date(item.occurred_at)),
    measured_at: item.occurred_at,
    source: item.source_channel,
  };
}

/** Chronological history of recorded weights, body fat %, and body measurements with 1-click delete. */
export function MeasurementHistory({
  data,
  onRemoved,
  onOpenLog,
}: {
  data: ProgressOverviewDto;
  onRemoved?: (row: MeasurementHistoryRow) => void;
  onOpenLog?: () => void;
}) {
  const units = useUnits();
  const toast = useToast();
  const activity = useApi('progress-measurement-activity', (signal) => api.activity.list({ limit: 200 }, signal));
  const [filter, setFilter] = useState<FilterKind>('all');
  const [removedKeys, setRemovedKeys] = useState<Set<string>>(() => new Set());
  const [deletingKey, setDeletingKey] = useState<string | null>(null);

  const rows = useMemo<MeasurementHistoryRow[]>(() => {
    const activityItems = activity.data ?? [];
    const voidedIds = new Set<string>();
    for (const item of activityItems) {
      if (item.action === 'body_measurement.void' && item.entity_id && item.outcome === 'success') {
        voidedIds.add(item.entity_id);
      }
    }

    const parsedLogs = activityItems
      .map((item) => parseMeasurementActivity(item, data.weight.unit))
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null && !voidedIds.has(entry.id));

    const usedLogIds = new Set<string>();
    const out: MeasurementHistoryRow[] = [];

    // 1. Weight observations from ProgressOverviewDto (enriched with id & source_channel when available)
    const observations = data.weight.observations as ObservationMaybeMeta[];
    for (const obs of observations) {
      if (obs.id && voidedIds.has(obs.id)) continue;
      let matchedId = obs.id ?? null;
      let matchedSource = obs.source_channel ?? obs.source ?? null;

      if (!matchedId) {
        const match = parsedLogs.find(
          (log) =>
            !usedLogIds.has(log.id) &&
            log.metric === 'body_weight' &&
            Math.abs(log.value - obs.value) <= 0.15 &&
            (log.local_date === obs.local_date || Math.abs(new Date(log.measured_at).getTime() - new Date(obs.measured_at).getTime()) < 86_400_000 * 2),
        );
        if (match) {
          usedLogIds.add(match.id);
          matchedId = match.id;
          matchedSource = matchedSource ?? match.source;
        }
      } else {
        usedLogIds.add(matchedId);
      }

      out.push({
        key: matchedId ?? `body_weight:${obs.measured_at}:${obs.value}`,
        id: matchedId,
        metric: 'body_weight',
        value: obs.value,
        unit: data.weight.unit,
        local_date: obs.local_date,
        measured_at: obs.measured_at,
        source: matchedSource,
        excluded_from_trend: obs.excluded_from_trend,
      });
    }

    // 2. Non-weight body measurements (body fat %, waist, resting HR, etc.) from activity receipts
    const representedMetrics = new Set<string>();
    for (const log of parsedLogs) {
      if (usedLogIds.has(log.id) || log.metric === 'body_weight') continue;
      if (log.local_date < data.range.from || log.local_date > data.range.to) continue;
      usedLogIds.add(log.id);
      representedMetrics.add(`${log.metric}:${log.local_date}`);
      out.push({
        key: log.id,
        id: log.id,
        metric: log.metric,
        value: log.value,
        unit: log.unit,
        local_date: log.local_date,
        measured_at: log.measured_at,
        source: log.source,
      });
    }

    // 3. Fallback latest non-weight measurements from overview (e.g. seeded entries without an audit event)
    const summaries = data.measurements as MeasurementMaybeMeta[];
    for (const m of summaries) {
      if (m.id && (voidedIds.has(m.id) || usedLogIds.has(m.id))) continue;
      if (representedMetrics.has(`${m.metric}:${m.local_date}`)) continue;
      out.push({
        key: m.id ?? `${m.metric}:${m.local_date}:${m.latest_value}`,
        id: m.id ?? null,
        metric: m.metric,
        value: m.latest_value,
        unit: m.unit,
        local_date: m.local_date,
        measured_at: m.measured_at ?? `${m.local_date}T07:00:00.000Z`,
        source: m.source_channel ?? m.source ?? null,
      });
    }

    return out
      .filter((row) => !removedKeys.has(row.key) && !(row.id && removedKeys.has(row.id)))
      .sort((a, b) => b.local_date.localeCompare(a.local_date) || b.measured_at.localeCompare(a.measured_at));
  }, [activity.data, data.measurements, data.range.from, data.range.to, data.weight.observations, data.weight.unit, removedKeys]);

  const hasWeight = rows.some((r) => r.metric === 'body_weight');
  const hasBodyFat = rows.some((r) => r.metric === 'body_fat_pct');
  const hasOther = rows.some((r) => r.metric !== 'body_weight' && r.metric !== 'body_fat_pct');
  const categoryCount = [hasWeight, hasBodyFat, hasOther].filter(Boolean).length;

  const visible = useMemo(() => {
    if (filter === 'all') return rows;
    if (filter === 'other') return rows.filter((r) => r.metric !== 'body_weight' && r.metric !== 'body_fat_pct');
    return rows.filter((r) => r.metric === filter);
  }, [rows, filter]);

  const handleRemove = async (row: MeasurementHistoryRow) => {
    if (!row.id || deletingKey !== null) return;
    const id = row.id;
    const label = METRIC_LABEL[row.metric] ?? titleCase(row.metric);
    const display = measurementDisplay(row.value, row.unit, units);

    setDeletingKey(row.key);
    setRemovedKeys((prev) => new Set([...prev, row.key, id]));
    try {
      await api.body.remove(id);
      onRemoved?.(row);
      notifyDataChanged();
      toast.push({
        title: 'Measurement removed',
        detail: `${label} · ${fmtTrim(display.value, row.unit === 'bpm' ? 0 : 1)} ${display.unit} (${fmtDate(row.local_date)})`,
        tone: 'ok',
      });
    } catch (error) {
      setRemovedKeys((prev) => {
        const next = new Set(prev);
        next.delete(row.key);
        next.delete(id);
        return next;
      });
      toast.fail("Couldn't remove measurement", error);
    } finally {
      setDeletingKey(null);
    }
  };

  if (rows.length === 0) {
    return (
      <EmptyState
        title="No measurements recorded in this range"
        art={<TideMascot stage="steady" mood="idle" size={88} />}
        action={
          onOpenLog ? (
            <button type="button" className="btn btn-primary btn-sm tactile" onClick={onOpenLog}>
              <Plus size={14} /> Log measurement
            </button>
          ) : undefined
        }
      >
        Weigh-ins, body fat %, and girth measurements logged in this range appear here.
      </EmptyState>
    );
  }

  const filterOptions: { value: FilterKind; label: string }[] = [
    { value: 'all', label: `All (${rows.length})` },
    ...(hasWeight ? [{ value: 'body_weight' as const, label: 'Weight' }] : []),
    ...(hasBodyFat ? [{ value: 'body_fat_pct' as const, label: 'Body fat' }] : []),
    ...(hasOther ? [{ value: 'other' as const, label: 'Other' }] : []),
  ];

  const currentYear = localDate().slice(0, 4);

  return (
    <div>
      {categoryCount > 1 ? (
        <div className="mb-4">
          <Segmented label="Filter measurements" size="sm" value={filter} onChange={setFilter} options={filterOptions} />
        </div>
      ) : null}

      <ul className="divide-y divide-line border-t border-line">
        {visible.map((row) => {
          const label = METRIC_LABEL[row.metric] ?? titleCase(row.metric);
          const display = measurementDisplay(row.value, row.unit, units);
          const decimals = row.unit === 'bpm' ? 0 : 1;
          const isDeleting = deletingKey === row.key;
          return (
            <li key={row.key} className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto_44px] items-center gap-x-3 py-3">
              <div className="min-w-0">
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="truncate text-[14px] font-semibold text-ink">{label}</span>
                  {row.excluded_from_trend ? (
                    <span className="chip chip-attn" title="Excluded from Kalman trend">
                      spike
                    </span>
                  ) : null}
                  {isKnownChannel(row.source) ? (
                    <ChannelBadge channel={row.source} />
                  ) : row.source ? (
                    <span className="chip">{titleCase(row.source)}</span>
                  ) : null}
                </div>
                <span className="num mt-0.5 block text-[12px] text-ink-3">
                  {fmtDate(row.local_date, { year: row.local_date.slice(0, 4) !== currentYear })}
                </span>
              </div>
              <span className="num num-display text-right text-[18px] font-semibold text-ink">
                <Num value={display.value} decimals={decimals} unit={display.unit} />
              </span>
              {row.id ? (
                <button
                  type="button"
                  className="btn btn-quiet btn-icon tactile min-h-11 min-w-11 text-ink-3 hover:text-err"
                  aria-label={`Remove ${label.toLowerCase()} measurement from ${fmtDate(row.local_date)}`}
                  disabled={isDeleting || deletingKey !== null}
                  onClick={() => void handleRemove(row)}
                >
                  {isDeleting ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
                </button>
              ) : (
                <span className="w-11" aria-hidden />
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
