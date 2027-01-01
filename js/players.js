import { buildCandidates, patternCode } from './rules.js';

/** 参赛方基类：持有当前猜测与最近一次判定 */
export class Player {
  constructor(length) {
    this.length = length;
    this.marks = [];
  }

  get digits() {
    return [];
  }

  get guess() {
    return '';
  }

  reset() {
    this.marks = [];
  }
}

/** 玩家：手动输入的数字缓冲区，并保留上一次提交的数字用于展示 */
export class HumanPlayer extends Player {
  constructor(length) {
    super(length);
    this.buffer = [];
    this.lastGuess = '';
  }

  get digits() {
    return this.buffer;
  }

  get guess() {
    return this.buffer.join('');
  }

  get isFull() {
    return this.buffer.length === this.length;
  }

  /** 卡牌要展示的数字：正在输入时用缓冲区，否则展示上一手 */
  get displayDigits() {
    return this.buffer.length > 0 ? this.buffer : this.lastGuess.split('');
  }

  push(digit) {
    if (this.isFull) return false;
    this.buffer.push(digit);
    return true;
  }

  pop() {
    return this.buffer.pop();
  }

  /** 进入下一回合：清空输入，但保留上一手数字与判定 */
  beginRound() {
    this.buffer = [];
  }

  reset() {
    super.reset();
    this.buffer = [];
    this.lastGuess = '';
  }
}

/** 机器：用候选集排除法逼近答案 */
export class AiPlayer extends Player {
  constructor(length, visibility) {
    super(length);
    this.visibility = visibility;
    this.pool = buildCandidates(length);
    this.candidates = [...this.pool];
    this.lastGuess = '';
  }

  get digits() {
    return this.lastGuess.split('');
  }

  get guess() {
    return this.lastGuess;
  }

  think() {
    const pool = this.candidates.length > 0 ? this.candidates : this.pool;
    this.lastGuess = pool[Math.floor(Math.random() * pool.length)];
    return this.lastGuess;
  }

  learn(guess, feedback) {
    this.candidates = this.candidates.filter(
      (item) => patternCode(item, guess, this.visibility) === feedback.code
    );
  }

  reset() {
    super.reset();
    this.candidates = this.pool.slice();
    this.lastGuess = '';
  }
}
