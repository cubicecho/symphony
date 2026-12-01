import { SegmentedButton, SegmentedGroup } from '@/components/ui/segmented';
import type { Graph } from './use-graphs.ts';

/** The value that stands for the unified API, which no graph may be named. */
export const UNIFIED_CHOICE = 'unified';

interface GraphPickerProps {
  graphs: readonly Graph[];
  /** The chosen graph's name, or UNIFIED_CHOICE. */
  value: string;
  onValueChange: (name: string) => void;
  /** Offer the unified API before the graphs. */
  withUnified?: boolean | undefined;
}

/** Picks which graph a screen shows, as a row of pills. */
export function GraphPicker({ graphs, value, onValueChange, withUnified = false }: GraphPickerProps) {
  return (
    <div className="overflow-x-auto">
      <SegmentedGroup aria-label="Graph" value={value} onValueChange={onValueChange}>
        {withUnified ? <SegmentedButton value={UNIFIED_CHOICE}>Unified API</SegmentedButton> : null}
        {graphs.map((graph) => (
          <SegmentedButton key={graph.id} value={graph.name}>
            {graph.name}
          </SegmentedButton>
        ))}
      </SegmentedGroup>
    </div>
  );
}
