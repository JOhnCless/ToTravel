import type { FieldDiffItem } from '../../services/history-view';

Component({
  properties: {
    mode: { type: String, value: 'history' as 'history' | 'conflict' },
    rows: { type: Array, value: [] as FieldDiffItem[] },
  },
});
