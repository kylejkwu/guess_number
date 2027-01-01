const FEEDBACK_DEFAULTS = {
  exact: { enabled: true, label: '数字和位置都对' },
  present: { enabled: true, label: '数字对，位置错' },
  absent: { enabled: true, label: '没有这个数字' },
};

function parseFeedback(raw, key) {
  const fallback = FEEDBACK_DEFAULTS[key];
  if (typeof raw === 'boolean') {
    return { enabled: raw, label: fallback.label };
  }
  if (raw && typeof raw === 'object') {
    const label = typeof raw.label === 'string' && raw.label.trim() ? raw.label : fallback.label;
    return { enabled: raw.enabled !== false, label };
  }
  return { ...fallback };
}

/** config.json 的读取与规范化 */
export class GameConfig {
  static DEFAULT = { cardCount: 4, theme: 'dark' };

  static MAX_CARDS = 6;

  /** 读取失败（如 file:// 直开）时回退默认配置，并标记 loadFailed */
  static async load(url = 'config.json') {
    try {
      const response = await fetch(url, { cache: 'no-store' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return new GameConfig(await response.json());
    } catch (error) {
      console.warn('读取 config.json 失败，使用默认配置', error);
      return new GameConfig({}, true);
    }
  }

  constructor(raw = {}, loadFailed = false) {
    const count = Math.floor(Number(raw.cardCount));
    this.cardCount = Number.isFinite(count)
      ? Math.min(GameConfig.MAX_CARDS, Math.max(1, count))
      : GameConfig.DEFAULT.cardCount;

    this.theme = raw.theme === 'light' ? 'light' : 'dark';

    const feedback = raw.feedback || {};
    this.feedback = {
      // 只有「数字和位置都对」必须保留提示，否则游戏无法进行
      exact: { ...parseFeedback(feedback.exact, 'exact'), enabled: true },
      present: parseFeedback(feedback.present, 'present'),
      absent: parseFeedback(feedback.absent, 'absent'),
    };

    this.loadFailed = loadFailed;
  }
}
