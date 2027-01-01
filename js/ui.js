import { Game } from './game.js';

const DIGITS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
const MARK_GLYPH = { exact: '✓', present: '~', absent: '×', unknown: '?' };

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const spaced = (text) => text.split('').join(' ');

/** 视图：负责主题、渲染、交互与回合节奏，所有状态都取自 Game */
export class GameView {
  constructor(config) {
    this.config = config;
    this.game = new Game(config.cardCount, config.feedback);
    this.busy = false;
    this.reveal = { human: false, ai: false };
    this.el = this.collectElements();
  }

  collectElements() {
    return {
      playerCards: document.getElementById('playerCards'),
      aiCards: document.getElementById('aiCards'),
      keypad: document.getElementById('keypad'),
      submit: document.getElementById('submitBtn'),
      backspace: document.getElementById('backspaceBtn'),
      newGame: document.getElementById('newGameBtn'),
      roundNum: document.getElementById('roundNum'),
      subtitle: document.getElementById('subtitle'),
      myNumber: document.getElementById('myNumber'),
      aiNumber: document.getElementById('aiNumber'),
      aiNumberWrap: document.getElementById('aiNumberWrap'),
      configWarn: document.getElementById('configWarn'),
      themeLink: document.getElementById('themeLink'),
      playerHint: document.getElementById('playerHint'),
      aiHint: document.getElementById('aiHint'),
      judgeText: document.getElementById('judgeText'),
      aiScore: document.getElementById('aiScore'),
      historyList: document.getElementById('historyList'),
      legend: document.getElementById('legend'),
      playerPanel: document.getElementById('playerPanel'),
      aiPanel: document.getElementById('aiPanel'),
    };
  }

  start() {
    this.applyTheme();
    this.applyConfig();
    this.buildKeypad();
    this.bindEvents();
    this.newGame();
  }

  /* ---------- 主题与配置 ---------- */

  applyTheme() {
    if (this.config.theme === 'light' && this.el.themeLink) {
      this.el.themeLink.setAttribute('href', 'light.css');
    }
    document.documentElement.dataset.theme = this.config.theme;
    if (this.config.loadFailed && this.el.configWarn) {
      this.el.configWarn.hidden = false;
    }
  }

  applyConfig() {
    const { cardCount } = this.config;
    document.documentElement.style.setProperty('--card-count', cardCount);
    this.el.subtitle.textContent = `${cardCount} 张卡牌 · ${cardCount} 位数字（可重复） · 你先手 · 机器当裁判`;
    this.buildLegend();
  }

  /** 图例由 config.json 的 feedback 决定：关掉的提示不显示 */
  buildLegend() {
    if (!this.el.legend) return;
    this.el.legend.textContent = '';

    ['exact', 'present', 'absent'].forEach((key) => {
      const item = this.config.feedback[key];
      if (!item || !item.enabled) return;

      const li = document.createElement('li');
      const dot = document.createElement('i');
      dot.className = `mark-dot mark-dot--${key}`;
      li.append(dot, document.createTextNode(item.label));
      this.el.legend.appendChild(li);
    });
  }

  /* ---------- 渲染 ---------- */

  createCard(digit, mark, active, animate, index) {
    const card = document.createElement('div');
    card.className = 'card';
    card.style.setProperty('--i', index);
    if (mark) card.classList.add(`is-${mark}`);
    if (!digit) card.classList.add('is-empty');
    if (active) card.classList.add('is-active');
    if (mark && animate) card.classList.add('is-reveal');

    const text = document.createElement('span');
    text.textContent = digit || '·';
    card.appendChild(text);

    if (mark) {
      const glyph = document.createElement('span');
      glyph.className = 'card__mark';
      glyph.textContent = MARK_GLYPH[mark];
      card.appendChild(glyph);
    }

    return card;
  }

  renderCards(container, digits, marks, activeIndex, animate) {
    container.textContent = '';
    for (let i = 0; i < this.game.cardCount; i += 1) {
      const digit = digits[i] || '';
      const mark = digit ? marks[i] : null;
      container.appendChild(this.createCard(digit, mark, i === activeIndex, animate, i));
    }
  }

  render() {
    const { game } = this;
    const human = game.human;
    const typing = human.digits.length > 0;
    const digits = human.displayDigits;
    const activeIndex = !this.busy && !game.over && typing ? human.digits.length : -1;

    this.renderCards(this.el.playerCards, digits, human.marks, activeIndex, this.reveal.human);
    this.renderCards(this.el.aiCards, game.ai.digits, game.ai.marks, -1, this.reveal.ai);
    this.reveal = { human: false, ai: false };

    this.el.myNumber.textContent = spaced(game.humanSecret);
    this.el.aiNumber.textContent = game.over
      ? spaced(game.aiSecret)
      : spaced('*'.repeat(game.cardCount));
    this.el.aiNumberWrap.classList.toggle('mine--locked', !game.over);

    this.el.submit.disabled = this.busy || !game.canSubmit;
    this.el.backspace.disabled = this.busy || game.over || human.digits.length === 0;
    this.el.keypad.querySelectorAll('.key').forEach((key) => {
      key.disabled = this.busy || game.over;
    });

    this.el.roundNum.textContent = game.round;
    this.el.playerPanel.classList.toggle('is-win', game.over && game.winner === 'human');
    this.el.aiPanel.classList.toggle('is-win', game.over && game.winner === 'ai');
  }

  setHint(text) {
    this.el.playerHint.textContent = text;
  }

  updateHint() {
    const left = this.game.cardCount - this.game.human.digits.length;
    this.setHint(
      left === 0
        ? '按「提交猜测」或回车，让裁判判定'
        : `输入你猜对方的数字（0-9，可重复），还差 ${left} 位`
    );
  }

  setJudge(text, tone) {
    this.el.judgeText.textContent = text;
    this.el.judgeText.classList.toggle('is-win', tone === 'win');
    this.el.judgeText.classList.toggle('is-lose', tone === 'lose');
  }

  describe(feedback) {
    if (feedback.isWin) return '全部位置都正确！';
    const exactPart = `${feedback.exact} 个位置正确`;
    return feedback.present === null
      ? exactPart
      : `${exactPart}，${feedback.present} 个数字对但位置错`;
  }

  appendHistory({ round, side, guess, feedback }) {
    const isAi = side === 'ai';

    const item = document.createElement('li');
    item.className = 'hist';

    const roundEl = document.createElement('span');
    roundEl.className = 'hist__round';
    roundEl.textContent = `#${round}`;

    const whoEl = document.createElement('span');
    whoEl.className = `hist__who hist__who--${isAi ? 'ai' : 'you'}`;
    whoEl.textContent = isAi ? '机器' : '你';

    const guessEl = document.createElement('span');
    guessEl.className = 'hist__guess';
    guessEl.textContent = spaced(guess);

    const fbEl = document.createElement('span');
    fbEl.className = 'hist__fb';
    fbEl.textContent = feedback.summary;

    const marksEl = document.createElement('span');
    marksEl.className = 'hist__marks';
    feedback.marks.forEach((mark) => {
      const dot = document.createElement('i');
      dot.className = `mark-dot mark-dot--${mark}`;
      marksEl.appendChild(dot);
    });

    item.append(roundEl, whoEl, guessEl, fbEl, marksEl);
    this.el.historyList.appendChild(item);
    this.el.historyList.scrollTop = this.el.historyList.scrollHeight;
  }

  /* ---------- 操作 ---------- */

  pressDigit(digit) {
    if (this.busy || this.game.over) return;
    if (!this.game.human.push(digit)) return;
    this.game.human.marks = [];
    this.updateHint();
    this.render();
  }

  backspace() {
    if (this.busy || this.game.over) return;
    if (this.game.human.pop() === undefined) return;
    this.game.human.marks = [];
    this.updateHint();
    this.render();
  }

  async submit() {
    if (this.busy || !this.game.canSubmit) return;

    const result = this.game.submitHumanGuess();
    if (!result) return;

    this.busy = true;
    this.reveal.human = true;
    this.appendHistory(result);
    this.setJudge(`你报出 ${spaced(result.guess)} 猜对方的数字：${this.describe(result.feedback)}。`);
    this.render();

    if (this.game.over) {
      this.finish();
      return;
    }

    this.setHint('机器正在思考…');
    await sleep(850);
    await this.playAiTurn();
  }

  async playAiTurn() {
    this.el.aiHint.textContent = '正在推理…';
    await sleep(700);

    const result = this.game.playAiTurn();
    if (!result) return;

    this.reveal.ai = true;
    this.el.aiScore.textContent = `本次 ${result.feedback.summary}`;
    this.el.aiScore.classList.add('is-set');
    this.appendHistory(result);
    this.setJudge(`机器报出 ${spaced(result.guess)} 猜你的数字：${this.describe(result.feedback)}。`);
    if (this.game.over) {
      this.render();
      this.finish();
      return;
    }

    this.busy = false;
    this.el.aiHint.textContent = '等待你出牌';
    this.updateHint();
    this.render();
  }

  finish() {
    this.busy = true;
    const { game } = this;

    if (game.winner === 'human') {
      this.setJudge(
        `你赢了！第 ${game.round} 回合猜中对方的数字 ${spaced(game.aiSecret)}，机器还没猜中你的 ${spaced(game.humanSecret)}。`,
        'win'
      );
      this.setHint('你赢下了这一局，点「新游戏」再来一次');
      this.el.aiHint.textContent = '机器落败';
    } else {
      this.setJudge(
        `机器赢了。它第 ${game.round} 回合猜中了你的数字 ${spaced(game.humanSecret)}，对方的数字是 ${spaced(game.aiSecret)}。`,
        'lose'
      );
      this.setHint('这一局机器更快，点「新游戏」再来一次');
      this.el.aiHint.textContent = '机器猜中你的数字';
    }

    this.render();
  }

  newGame() {
    this.game.start();
    this.busy = false;
    this.reveal = { human: false, ai: false };

    this.el.aiScore.textContent = '暂无猜测';
    this.el.aiScore.classList.remove('is-set');
    this.el.aiHint.textContent = '等待你先出牌';
    this.el.historyList.textContent = '';
    this.setJudge(
      `游戏开始。你的数字是 ${spaced(this.game.humanSecret)}，机器要猜它；你要猜对方的数字。机器会告诉你猜对了几个位置。`
    );

    this.updateHint();
    this.render();
  }

  /* ---------- 事件绑定 ---------- */

  buildKeypad() {
    DIGITS.forEach((digit) => {
      const key = document.createElement('button');
      key.className = 'key';
      key.type = 'button';
      key.dataset.digit = digit;
      key.textContent = digit;
      key.addEventListener('click', () => this.pressDigit(digit));
      this.el.keypad.appendChild(key);
    });
  }

  bindEvents() {
    this.el.submit.addEventListener('click', () => this.submit());
    this.el.backspace.addEventListener('click', () => this.backspace());
    this.el.newGame.addEventListener('click', () => this.newGame());

    window.addEventListener('keydown', (event) => {
      if (event.key >= '0' && event.key <= '9') {
        this.pressDigit(event.key);
      } else if (event.key === 'Backspace') {
        event.preventDefault();
        this.backspace();
      } else if (event.key === 'Enter') {
        this.submit();
      }
    });
  }
}
