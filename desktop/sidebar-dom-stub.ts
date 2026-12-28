// Server rendering has no window; the sidebar frame reads one at load.
const g = globalThis as Record<string, unknown>;
g.document ??= { documentElement: { style: { setProperty() {}, removeProperty() {} }, dataset: {} }, querySelector: () => null };
