/** What Settings → Admin → AI models reads from and sends to `/api/admin/models`. */
export type ModelSlotId = 'standard' | 'premium' | 'platinum' | 'enhancer';

/** USD per million tokens, as billed. */
export interface ModelPrice {
  input: number;
  output: number;
  cachedInput: number;

  /** The model whose price is borrowed, or null when this model has its own. */
  estimatedFrom: string | null;
}

export interface ModelSlotView {
  slot: ModelSlotId;
  label: string;

  /** The model picked in Admin, or null when the server setting decides. */
  chosen: string | null;

  /** What runs with nothing picked in Admin. */
  serverModel: string;

  /** The environment variable behind `serverModel`; null when it is a default. */
  serverSetting: string | null;

  /** What runs now. */
  model: string;
  price: ModelPrice | null;

  /** Anthropic does not list this model, so turns on it will fail. */
  isUnknown: boolean;
}

export interface ModelSelectionView {
  slots: ModelSlotView[];
  options: Array<{ id: string; name: string }>;
  warning: string | null;
}
