import { AiPlayer, HumanPlayer } from './players.js';
import { Judge, randomNumber } from './rules.js';

/** 对局：双方各自持有一个数字——你要猜对方的，对方要猜你的。
 * 只管理状态，不接触 DOM 与计时。
 */
export class Game {
  constructor(cardCount, feedback) {
    this.cardCount = cardCount;
    // 由 config.json 的 feedback 决定裁判能给哪些提示，也就是难度
    this.visibility = {
      exact: true,
      present: feedback ? feedback.present.enabled : true,
      absent: feedback ? feedback.absent.enabled : true,
    };
    this.human = new HumanPlayer(cardCount);
    this.ai = new AiPlayer(cardCount, this.visibility);
    this.start();
  }

  start() {
    // 我的数字：机器需要猜中的那个
    this.humanSecret = randomNumber(this.cardCount);
    // 对方的数字：我需要猜中的那个
    this.aiSecret = randomNumber(this.cardCount);

    this.humanJudge = new Judge(this.aiSecret, this.visibility);
    this.aiJudge = new Judge(this.humanSecret, this.visibility);

    this.round = 1;
    this.over = false;
    this.winner = null;
    this.history = [];
    this.human.reset();
    this.ai.reset();
  }

  get canSubmit() {
    return !this.over && this.human.isFull;
  }

  /** 玩家提交本回合猜测，判定的是「对方的数字」 */
  submitHumanGuess() {
    if (!this.canSubmit) return null;

    const round = this.round;
    const guess = this.human.guess;
    const feedback = this.humanJudge.evaluate(guess);

    this.human.lastGuess = guess;
    this.human.marks = feedback.marks;
    this.history.push({ round, side: 'human', guess, feedback });

    if (feedback.isWin) {
      this.over = true;
      this.winner = 'human';
    }

    return { round, side: 'human', guess, feedback };
  }

  /** 机器出牌猜「我的数字」，未分出胜负则进入下一回合 */
  playAiTurn() {
    if (this.over) return null;

    const round = this.round;
    const guess = this.ai.think();
    const feedback = this.aiJudge.evaluate(guess);

    this.ai.marks = feedback.marks;
    this.ai.learn(guess, feedback);
    this.history.push({ round, side: 'ai', guess, feedback });

    if (feedback.isWin) {
      this.over = true;
      this.winner = 'ai';
    } else {
      this.round += 1;
      this.human.beginRound();
    }

    return { round, side: 'ai', guess, feedback };
  }
}
