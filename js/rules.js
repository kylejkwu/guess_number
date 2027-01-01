/** 三种提示各自的默认可见性 */
export const FULL_VISIBILITY = { exact: true, present: true, absent: true };

/** 判定结果：每个位置的标记 + A/B 计数，按可见性配置裁剪 */
export class Feedback {
  constructor(marks, exact, present, visibility = FULL_VISIBILITY) {
    this.marks = marks.map((mark) => (visibility[mark] === false ? 'unknown' : mark));
    this.exact = exact;
    // present 为 null 表示这一项不对外提示
    this.present = visibility.present === false ? null : present;
  }

  /** 用于比较两次判定是否等价的编码 */
  get code() {
    return this.exact * 100 + (this.present || 0);
  }

  /** 记录里显示的 xAyB，未开启 present 提示时只显示 xA */
  get summary() {
    return this.present === null ? `${this.exact}A` : `${this.exact}A${this.present}B`;
  }

  get isWin() {
    return this.marks.every((mark) => mark === 'exact');
  }
}

/**
 * 逐位比较猜测与答案。
 * 采用多重集计分：先配位置完全相同的，再按每个数字在答案中的剩余数量配「数字对但位置错」，
 * 因此答案存在重复数字时也不会超发 B。
 */
function compare(guess, secret, withMarks) {
  const length = secret.length;
  const remaining = {};
  for (let i = 0; i < length; i += 1) {
    remaining[secret[i]] = (remaining[secret[i]] || 0) + 1;
  }

  const marks = withMarks ? new Array(length).fill('absent') : null;
  let exact = 0;
  for (let i = 0; i < length; i += 1) {
    if (guess[i] === secret[i]) {
      remaining[guess[i]] -= 1;
      exact += 1;
      if (marks) marks[i] = 'exact';
    }
  }

  let present = 0;
  for (let i = 0; i < length; i += 1) {
    if (guess[i] === secret[i]) continue;
    const digit = guess[i];
    if (remaining[digit] > 0) {
      remaining[digit] -= 1;
      present += 1;
      if (marks) marks[i] = 'present';
    }
  }

  return { marks, exact, present };
}

/** 只取可见的 A/B 编码，供机器筛选候选集时高频调用 */
export function patternCode(guess, secret, visibility = FULL_VISIBILITY) {
  const { exact, present } = compare(guess, secret, false);
  return exact * 100 + (visibility.present === false ? 0 : present);
}

/** 指定长度的全部数字组合（数字可重复，共 10^length 种） */
export function buildCandidates(length) {
  const total = 10 ** length;
  const candidates = new Array(total);
  for (let i = 0; i < total; i += 1) {
    candidates[i] = String(i).padStart(length, '0');
  }
  return candidates;
}

/** 随机生成一个 length 位的数字答案（可重复） */
export function randomNumber(length) {
  let text = '';
  for (let i = 0; i < length; i += 1) {
    text += Math.floor(Math.random() * 10);
  }
  return text;
}

/** 裁判：持有答案与提示可见性，回答每一次猜测的判定 */
export class Judge {
  constructor(secret, visibility = FULL_VISIBILITY) {
    this.secret = secret;
    this.visibility = visibility;
  }

  get length() {
    return this.secret.length;
  }

  evaluate(guess) {
    const { marks, exact, present } = compare(guess, this.secret, true);
    return new Feedback(marks, exact, present, this.visibility);
  }
}
