import { GameConfig } from './config.js';
import { Device } from './device.js';
import { OnlineGame } from './onlineGame.js';
import { PeerLink } from './net/peer.js';
import { MESSAGE, createMessage } from './net/protocol.js';

const DIGITS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
const MARK_GLYPH = { exact: '✓', present: '~', absent: '×', unknown: '?' };
const ROLE_LABEL = { A: 'A', B: 'B' };

const spaced = (text) => text.split('').join(' ');

/** 协议里只会传编码，这里负责翻译成人话 */
const REASON_TEXT = {
  config_mismatch: '双方的位数或提示配置不一致，请确认两台设备访问的是同一份 config.json',
  desync: '双方状态不同步，本局已中止，请点「重新连接」',
  peer_error: '对方报告了协议错误，本局已中止，请重新连接',
};

/** 联机视图：把 PeerLink 与 OnlineGame 接起来，并负责全部 DOM */
export class OnlineView {
  constructor(config) {
    this.config = config;
    this.link = null;
    this.game = null;
    this.role = null;
    this.buffer = [];
    this.resetting = false;
    this.revealTimer = null;
    this.el = this.collectElements();
  }

  collectElements() {
    return {
      playerCards: document.getElementById('playerCards'),
      peerCards: document.getElementById('peerCards'),
      keypad: document.getElementById('keypad'),
      submit: document.getElementById('submitBtn'),
      backspace: document.getElementById('backspaceBtn'),
      rematch: document.getElementById('rematchBtn'),
      reconnect: document.getElementById('reconnectBtn'),
      roundNum: document.getElementById('roundNum'),
      subtitle: document.getElementById('subtitle'),
      myNumber: document.getElementById('myNumber'),
      peerNumber: document.getElementById('peerNumber'),
      peerNumberWrap: document.getElementById('peerNumberWrap'),
      configWarn: document.getElementById('configWarn'),
      themeLink: document.getElementById('themeLink'),
      playerHint: document.getElementById('playerHint'),
      peerHint: document.getElementById('peerHint'),
      judgeText: document.getElementById('judgeText'),
      peerScore: document.getElementById('peerScore'),
      historyList: document.getElementById('historyList'),
      legend: document.getElementById('legend'),
      playerPanel: document.getElementById('playerPanel'),
      peerPanel: document.getElementById('peerPanel'),
      connectPanel: document.getElementById('connectPanel'),
      connectGrid: document.getElementById('connectGrid'),
      connStatus: document.getElementById('connStatus'),
      roleHint: document.getElementById('roleHint'),
      connectHint: document.getElementById('connectHint'),
      create: document.getElementById('createBtn'),
      join: document.getElementById('joinBtn'),
      apply: document.getElementById('applyBtn'),
      myCode: document.getElementById('myCode'),
      peerCode: document.getElementById('peerCode'),
      copy: document.getElementById('copyBtn'),
      verifyBadge: document.getElementById('verifyBadge'),
    };
  }

  start() {
    this.applyTheme();
    this.applyConfig();
    this.buildKeypad();
    this.bindEvents();
    this.render();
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
    this.el.subtitle.textContent = `${cardCount} 张卡牌 · ${cardCount} 位数字（可重复） · 局域网 P2P · 创建方先手`;
    this.buildLegend();
  }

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

  /* ---------- 连接向导 ---------- */

  async createRoom() {
    await this.resetLink();
    this.role = 'A';
    this.game = this.buildGame();
    this.link = this.buildLink();
    this.setStatus('正在生成本方连接码…', 'busy');
    this.el.roleHint.textContent = 'A · 创建房间方（先手）';
    this.toggleConnectButtons(true);

    try {
      const code = await this.link.createOffer();
      this.el.myCode.value = code;
      this.el.copy.disabled = false;
      this.setStatus('等待对方应答', 'busy');
      this.el.connectHint.textContent =
        '把上面的连接码发给对方；对方粘贴后会生成一段应答码，把它粘到右边文本框再点「完成连接」。';
    } catch (error) {
      this.failConnect(error);
    } finally {
      this.toggleConnectButtons(false);
    }
  }

  async joinRoom() {
    const text = this.el.peerCode.value.trim();
    if (!text) {
      this.notice('请先把对方发来的连接码粘贴到右边的文本框', 'error');
      return;
    }

    await this.resetLink();
    this.role = 'B';
    this.game = this.buildGame();
    this.link = this.buildLink();
    this.el.roleHint.textContent = 'B · 加入房间方（后手）';
    this.setStatus('正在生成应答码…', 'busy');
    this.toggleConnectButtons(true);

    try {
      const code = await this.link.acceptOffer(text);
      this.el.myCode.value = code;
      this.el.copy.disabled = false;
      this.setStatus('把应答码发回给对方', 'busy');
      this.el.connectHint.textContent = '把上面的应答码发回给创建方，等对方点「完成连接」即可开局。';
      await this.link.waitOpen();
    } catch (error) {
      this.failConnect(error);
    } finally {
      this.toggleConnectButtons(false);
    }
  }

  async applyAnswer() {
    const text = this.el.peerCode.value.trim();
    if (!text) {
      this.notice('请把对方的应答码粘贴到右边的文本框', 'error');
      return;
    }
    if (!this.link || this.role !== 'A') {
      this.notice('请先点「创建房间」生成本方连接码', 'error');
      return;
    }

    this.setStatus('正在建立直连…', 'busy');
    this.toggleConnectButtons(true);
    try {
      await this.link.acceptAnswer(text);
      await this.link.waitOpen();
    } catch (error) {
      this.failConnect(error);
    } finally {
      this.toggleConnectButtons(false);
    }
  }

  buildGame() {
    return new OnlineGame({
      cardCount: this.config.cardCount,
      feedback: this.config.feedback,
      role: this.role,
    });
  }

  buildLink() {
    return new PeerLink({
      onOpen: () => this.onChannelOpen(),
      onMessage: (message) => this.onPeerMessage(message),
      onState: (state) => this.onLinkState(state),
      onError: (text) => this.notice(text, 'error'),
    });
  }

  async resetLink() {
    this.resetting = true;
    clearTimeout(this.revealTimer);
    if (this.link) this.link.close();
    this.link = null;
    this.game = null;
    this.buffer = [];
    this.el.myCode.value = '';
    this.el.peerCode.value = '';
    this.el.copy.disabled = true;
    this.resetting = false;
  }

  onChannelOpen() {
    this.el.connectPanel.classList.add('is-connected');
    this.el.reconnect.hidden = true;
    this.setStatus('已连接', 'ok');
    this.el.roleHint.textContent = `${ROLE_LABEL[this.role]} · ${this.role === 'A' ? '先手' : '后手'}`;
    this.setJudge('已连上对手，正在核对规则参数…');
    this.link.send(this.game.hello());
  }

  onPeerMessage(message) {
    if (!this.game) return;
    const { send, effects } = this.game.handle(message);
    send.forEach((item) => this.link.send(item));
    effects.forEach((effect) => this.applyEffect(effect));
    this.render();
  }

  onLinkState(state) {
    if (this.resetting || state === 'connected' || state === 'connecting') return;

    if (state === 'disconnected') {
      this.setStatus('连接不稳定', 'busy');
      this.notice('与对方的连接中断了，正在等待恢复…', 'error');
      return;
    }

    this.setStatus('已断开', 'error');
    this.el.reconnect.hidden = false;
    this.el.connectPanel.classList.remove('is-connected');
    if (this.game && this.game.phase === 'over') {
      this.game.markRevealTimeout();
      this.renderVerify();
    }
    this.setJudge('连接已断开，点「重新连接」重开一局', 'error');
    this.render();
  }

  failConnect(error) {
    this.setStatus('连接失败', 'error');
    this.el.reconnect.hidden = false;
    this.el.connectPanel.classList.remove('is-connected');
    this.notice(error && error.message ? error.message : '连接失败，请重试', 'error');
  }

  setStatus(text, tone) {
    const pill = this.el.connStatus;
    pill.textContent = text;
    pill.classList.toggle('is-busy', tone === 'busy');
    pill.classList.toggle('is-ok', tone === 'ok');
    pill.classList.toggle('is-error', tone === 'error');
  }

  toggleConnectButtons(disabled) {
    this.el.create.disabled = disabled;
    this.el.join.disabled = disabled;
    this.el.apply.disabled = disabled;
  }

  /* ---------- 效果 ---------- */

  applyEffect(effect) {
    switch (effect.type) {
      case 'peer-ready':
        this.setJudge('规则参数一致，正在同步开局承诺…');
        break;

      case 'start':
        this.startMatch();
        break;

      case 'guess':
        this.el.peerScore.textContent = `本次 ${this.summary(effect.entry)}`;
        this.el.peerScore.classList.add('is-set');
        this.appendHistory(effect.entry);
        this.setJudge(`对手报出 ${spaced(effect.entry.digits)} 猜你的数字：${this.describe(effect.entry)}。`);
        break;

      case 'verdict':
        this.appendHistory(effect.entry);
        this.buffer = [];
        this.setJudge(`你报出 ${spaced(effect.entry.digits)} 猜对方的数字：${this.describe(effect.entry)}。`);
        break;

      case 'over':
        this.finish(effect.winner);
        break;

      case 'verify':
        this.renderVerify();
        break;

      case 'error':
        this.setJudge(REASON_TEXT[effect.reason] || '协议错误，本局已中止', 'error');
        this.setStatus('已中止', 'error');
        break;

      case 'rematch-request':
        this.askRematch();
        break;

      case 'rematch-result':
        if (effect.accepted) {
          this.resetMatchUI();
          this.setJudge('再来一局，已重新交换承诺');
        } else {
          this.notice('对方拒绝了再来一局');
        }
        break;

      default:
        break;
    }
  }

  startMatch() {
    this.buffer = [];
    this.resetMatchUI();
    const first = this.game.turn === this.role;
    this.setJudge(
      first ? '对局开始，你先猜对方的数字。' : '对局开始，等对手先出牌。'
    );
    this.render();
  }

  resetMatchUI() {
    clearTimeout(this.revealTimer);
    this.buffer = [];
    this.el.historyList.textContent = '';
    this.el.peerScore.textContent = '暂无猜测';
    this.el.peerScore.classList.remove('is-set');
    this.el.rematch.disabled = true;
    this.el.verifyBadge.className = 'verify';
    this.el.verifyBadge.textContent = '终局后双方公开数字，互相校验本局是否被改动';
  }

  finish(winner) {
    const mine = winner === this.role;
    this.el.rematch.disabled = false;
    if (mine) {
      this.setJudge(`你先猜中了对方的数字 ${spaced(this.game.peerSecret || this.game.myLastGuess)}，本局你获胜。`, 'win');
      this.setHint('你赢下了这一局，点「再来一局」继续');
      this.el.peerHint.textContent = '对手落败';
    } else {
      this.setJudge(`对手先猜中了你的数字 ${spaced(this.game.mySecret)}，本局你落败。`, 'lose');
      this.setHint('这一局对手更快，点「再来一局」继续');
      this.el.peerHint.textContent = '对手猜中了你的数字';
    }
    this.renderVerify();

    // 对方迟迟不公开数字，就把校验标记成无法进行，但不影响胜负展示
    clearTimeout(this.revealTimer);
    this.revealTimer = setTimeout(() => {
      if (!this.game) return;
      this.game.markRevealTimeout();
      this.renderVerify();
    }, 8000);
  }

  askRematch() {
    const accepted = window.confirm('对方想再来一局，同意吗？');
    if (accepted) {
      // 先回执，再走新一轮承诺，对方才知道可以一起重开
      this.link.send(createMessage(MESSAGE.REMATCH_ACCEPT));
      const result = this.game.acceptRematch();
      result.send.forEach((message) => this.link.send(message));
      result.effects.forEach((effect) => this.applyEffect(effect));
    } else {
      this.link.send(createMessage(MESSAGE.REMATCH_DECLINE));
    }
    this.render();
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

  renderCards(container, digits, marks, activeIndex) {
    container.textContent = '';
    for (let i = 0; i < this.config.cardCount; i += 1) {
      const digit = digits[i] || '';
      const mark = digit ? marks[i] : null;
      container.appendChild(this.createCard(digit, mark, i === activeIndex, true, i));
    }
  }

  lastEntryOf(side) {
    if (!this.game) return null;
    const list = this.game.history;
    for (let i = list.length - 1; i >= 0; i -= 1) {
      if (list[i].side === side) return list[i];
    }
    return null;
  }

  render() {
    const game = this.game;
    const count = this.config.cardCount;

    if (!game) {
      this.renderCards(this.el.playerCards, [], [], -1);
      this.renderCards(this.el.peerCards, [], [], -1);
      this.el.myNumber.textContent = '—';
      this.el.peerNumber.textContent = spaced('*'.repeat(count));
      this.el.peerNumberWrap.classList.add('mine--locked');
      this.setHint('等待连接');
      this.el.peerHint.textContent = '未连接';
      this.el.submit.disabled = true;
      this.el.backspace.disabled = true;
      this.setKeysDisabled(true);
      this.el.roundNum.textContent = '1';
      return;
    }

    const typing = this.buffer.length > 0;
    const mineLast = this.lastEntryOf(this.role);
    const digits = typing ? this.buffer : mineLast ? mineLast.digits.split('') : [];
    const marks = typing ? [] : mineLast ? mineLast.marks : [];
    const activeIndex = game.canGuess && typing ? this.buffer.length : -1;
    const peerLast = this.lastEntryOf(game.peerRole);

    this.renderCards(this.el.playerCards, digits, marks, activeIndex);
    this.renderCards(this.el.peerCards, peerLast ? peerLast.digits.split('') : [], peerLast ? peerLast.marks : [], -1);

    this.el.myNumber.textContent = spaced(game.mySecret);
    this.el.peerNumber.textContent = spaced(game.peerSecret || '*'.repeat(count));
    this.el.peerNumberWrap.classList.toggle('mine--locked', !game.peerSecret);

    const connected = game.phase === 'playing' || game.phase === 'handshake';
    this.el.submit.disabled = !game.canGuess || this.buffer.length !== count;
    this.el.backspace.disabled = !game.canGuess || this.buffer.length === 0;
    this.setKeysDisabled(!game.canGuess);
    this.el.rematch.disabled = game.phase !== 'over';

    this.el.roundNum.textContent = game.round;
    this.el.playerPanel.classList.toggle('is-win', game.phase === 'over' && game.winner === this.role);
    this.el.peerPanel.classList.toggle('is-win', game.phase === 'over' && game.winner === game.peerRole);

    if (game.phase === 'playing') {
      this.setHint(game.canGuess
        ? `轮到你出牌，输入你猜的数字（还差 ${count - this.buffer.length} 位）`
        : '等待对手出牌…');
      this.el.peerHint.textContent = game.canGuess ? '等待你出牌' : '对手正在猜你的数字';
    } else if (connected) {
      this.el.peerHint.textContent = '核对中';
    }
  }

  setKeysDisabled(disabled) {
    this.el.keypad.querySelectorAll('.key').forEach((key) => {
      key.disabled = disabled;
    });
  }

  setHint(text) {
    this.el.playerHint.textContent = text;
  }

  setJudge(text, tone) {
    this.el.judgeText.textContent = text;
    this.el.judgeText.classList.toggle('is-win', tone === 'win');
    this.el.judgeText.classList.toggle('is-lose', tone === 'lose');
    this.el.judgeText.classList.toggle('is-error', tone === 'error');
  }

  describe(entry) {
    if (entry.win) return '全部位置都正确！';
    const exactPart = `${entry.exact} 个位置正确`;
    return entry.present === null
      ? exactPart
      : `${exactPart}，${entry.present} 个数字对但位置错`;
  }

  summary(entry) {
    return entry.present === null ? `${entry.exact}A` : `${entry.exact}A${entry.present}B`;
  }

  renderVerify() {
    if (!this.game) return;
    const { state, reason } = this.game.verify;
    const badge = this.el.verifyBadge;
    badge.classList.toggle('is-pass', state === 'pass');
    badge.classList.toggle('is-fail', state === 'fail');

    if (state === 'pass') {
      badge.textContent = '校验通过：对方公开的数字与开局承诺一致，本局判定可复算。';
    } else if (state === 'fail') {
      badge.textContent = `校验失败：${reason}`;
    } else if (state === 'unavailable') {
      badge.textContent = `无法校验：${reason}`;
    } else {
      badge.textContent = '等待对方公开数字…';
    }
  }

  appendHistory(entry) {
    const isMine = entry.side === this.role;

    const item = document.createElement('li');
    item.className = 'hist';

    const roundEl = document.createElement('span');
    roundEl.className = 'hist__round';
    roundEl.textContent = `#${entry.round}`;

    const whoEl = document.createElement('span');
    whoEl.className = `hist__who hist__who--${isMine ? 'you' : 'ai'}`;
    whoEl.textContent = isMine ? '你' : '对手';

    const guessEl = document.createElement('span');
    guessEl.className = 'hist__guess';
    guessEl.textContent = spaced(entry.digits);

    const fbEl = document.createElement('span');
    fbEl.className = 'hist__fb';
    fbEl.textContent = this.summary(entry);

    const marksEl = document.createElement('span');
    marksEl.className = 'hist__marks';
    entry.marks.forEach((mark) => {
      const dot = document.createElement('i');
      dot.className = `mark-dot mark-dot--${mark}`;
      marksEl.appendChild(dot);
    });

    item.append(roundEl, whoEl, guessEl, fbEl, marksEl);
    this.el.historyList.appendChild(item);
    this.el.historyList.scrollTop = this.el.historyList.scrollHeight;
  }

  /* ---------- 操作 ---------- */

  notice(text, tone) {
    this.setJudge(text, tone);
    this.el.connectHint.textContent = text;
  }

  pressDigit(digit) {
    if (!this.game || !this.game.canGuess) return;
    if (this.buffer.length >= this.config.cardCount) return;
    this.buffer.push(digit);
    this.render();
  }

  backspace() {
    if (!this.game || !this.game.canGuess) return;
    if (this.buffer.pop() === undefined) return;
    this.render();
  }

  submit() {
    if (!this.game || !this.game.canGuess) return;
    if (this.buffer.length !== this.config.cardCount) return;

    const messages = this.game.submitGuess(this.buffer.join(''));
    if (messages.length === 0) return;
    messages.forEach((message) => this.link.send(message));
    this.buffer = [];
    this.setHint('已提交，等待对手判定…');
    this.render();
  }

  requestRematch() {
    if (!this.game || this.game.phase !== 'over') return;
    this.el.rematch.disabled = true;
    this.link.send(createMessage(MESSAGE.REMATCH));
    this.setJudge('已发出「再来一局」请求，等待对方确认…');
  }

  async copyCode() {
    const text = this.el.myCode.value;
    if (!text) return;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        // 局域网 http 下没有 navigator.clipboard，退回旧接口
        this.el.myCode.removeAttribute('readonly');
        this.el.myCode.select();
        document.execCommand('copy');
        this.el.myCode.setAttribute('readonly', '');
      }
      this.el.connectHint.textContent = '连接码已复制，发给对方即可。';
    } catch (error) {
      this.el.myCode.select();
      this.el.connectHint.textContent = '已全选连接码，请按 Ctrl+C 复制。';
    }
  }

  async reconnect() {
    await this.resetLink();
    this.el.connectPanel.classList.remove('is-connected');
    this.el.reconnect.hidden = true;
    this.el.peerNumber.textContent = spaced('*'.repeat(this.config.cardCount));
    this.el.roundNum.textContent = '1';
    this.el.historyList.textContent = '';
    this.resetMatchUI();
    this.setStatus('未连接');
    this.setJudge('已断开，请重新创建或加入房间。');
    this.toggleConnectButtons(false);
    this.render();
  }

  /* ---------- 事件 ---------- */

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
    this.el.create.addEventListener('click', () => this.createRoom());
    this.el.join.addEventListener('click', () => this.joinRoom());
    this.el.apply.addEventListener('click', () => this.applyAnswer());
    this.el.copy.addEventListener('click', () => this.copyCode());
    this.el.reconnect.addEventListener('click', () => this.reconnect());
    this.el.submit.addEventListener('click', () => this.submit());
    this.el.backspace.addEventListener('click', () => this.backspace());
    this.el.rematch.addEventListener('click', () => this.requestRematch());

    window.addEventListener('keydown', (event) => {
      const target = event.target;
      if (target && (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT')) return;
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

async function bootstrap() {
  const device = new Device();
  device.watch();

  const config = await GameConfig.load();
  new OnlineView(config).start();
}

bootstrap();
