/** Error types shared by the engine and the Zotero adapters. */

export class CancelledError extends Error {
  constructor() {
    super('cancelled');
    this.name = 'CancelledError';
  }
}

/** A problem that prevents planning/applying, carrying an i18n key and args. */
export class PlanError extends Error {
  code: string;
  args?: Record<string, string | number>;

  constructor(code: string, args?: Record<string, string | number>) {
    super(code);
    this.name = 'PlanError';
    this.code = code;
    this.args = args;
  }
}
