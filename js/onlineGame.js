import { Judge, randomNumber } from './rules.js';
import { MESSAGE, createMessage, isDigits, makeSalt } from './net/protocol.js';
import { sha256Hex } from './net/sha256.js';

/**
 * 联机对局状态机：双方跑同一套逻辑，各自持有自己的数字，只判对方的猜测。
 * 不接触 DOM，也不直接持有连接——所有出入都是消息与事件，方便单测与替换传输层。
 */
export class OnlineGame {
  constructor({ cardCount, feedback, role }) {
    this.cardCount = cardCount;
    // 与单机一致的可见性配置：exact 必须开，present / absent 由 config.json 决定
    this.visibility = {
      exact: true,
      present: feedback.present.enabled,
      absent: feedback.absent.enabled,
    };
    this.role = role;
    this.peerRole = role === 'A' ? 'B' : 'A';
    this.game = 1;
    this.firstPlayer = 'A';
    this.resetState();
  }

  /* ---------- 只读状态 ---------- */

  get phase() {
    return this.state.phase;
  }

  get round() {
    return this.state.round;
  }

  get turn() {
    return this.state.turn;
  }

  get myTurn() {
    return this.state.phase === 'playing' && this.state.turn === this.role;
  }

  get canGuess() {
    return this.myTurn && !this.state.pendingGuess;
  }

  get winner() {
    return this.state.winner;
  }

  get history() {
    return this.state.history;
  }

  get verify() {
    return this.state.verify;
  }

  get mySecret() {
    return this.state.mySecret;
  }

  get myCommit() {
    return this.state.myCommit;
  }

  get peerLastGuess() {
    return this.state.peerLastGuess;
  }

  get myLastGuess() {
    return this.state.myLastGuess;
  }

  get peerSecret() {
    return this.state.peerRevealed ? this.state.peerSecret : '';
  }

  get pendingGuess() {
    return this.state.pendingGuess;
  }

  /* ---------- 开局 ---------- */

  /** 通道打开后发第一条消息：声明自己的规则参数，等对方比对 */
  hello() {
    return createMessage(MESSAGE.HELLO, {
      cardCount: this.cardCount,
      feedback: { present: this.visibility.present, absent: this.visibility.absent },
    });
  }

  /** 收到对方 hello 且参数一致后才发承诺：commit = sha256(salt + "." + secret) */
  commitMessage() {
    return createMessage(MESSAGE.COMMIT, { game: this.game, h: this.state.myCommit });
  }

  /** 进入下一局：交换先手、重新生成数字与承诺，历史清空 */
  beginNextGame() {
    this.game += 1;
    this.firstPlayer = this.firstPlayer === 'A' ? 'B' : 'A';
    this.resetState();
    this.state.commitSent = true;
    this.state.phase = 'handshake';
    return [this.commitMessage()];
  }

  /* ---------- 输入 ---------- */

  /** 轮到自己时提交猜测，返回要发出去的消息 */
  submitGuess(digits) {
    if (!this.canGuess) return [];
    if (!isDigits(digits, this.cardCount)) return [];

    this.state.pendingGuess = digits;
    this.state.myLastGuess = digits;
    return [
      createMessage(MESSAGE.GUESS, {
        game: this.game,
        round: this.state.round,
        digits,
      }),
    ];
  }

  /** 终局后公开自己的数字与盐 */
  revealMessage() {
    if (this.state.phase !== 'over' || this.state.revealed) return [];
    this.state.revealed = true;
    return [createMessage(MESSAGE.REVEAL, {
      game: this.game,
      secret: this.state.mySecret,
      salt: this.state.mySalt,
    })];
  }

  /** 对方超时未公开数字：标记为无法校验 */
  markRevealTimeout() {
    if (this.state.verify.state !== 'pending') return;
    this.state.verify = { state: 'unavailable', reason: '对方没有公开数字，本局无法校验' };
  }

  /** 本地同意再来一局 */
  acceptRematch() {
    const messages = this.beginNextGame();
    return { send: messages, effects: [{ type: 'rematch-result', accepted: true }] };
  }

  /* ---------- 消息入口 ---------- */

  handle(message) {
    const send = [];
    const effects = [];
    if (!message || typeof message.t !== 'string') return { send, effects };

    switch (message.t) {
      case MESSAGE.HELLO:
        return this.onHello(message);

      case MESSAGE.COMMIT:
        if (!this.isCurrentGame(message)) break;
        this.state.peerCommit = String(message.h || '');
        this.state.commitReceived = true;
        if (!this.state.readySent) {
          this.state.readySent = true;
          send.push(createMessage(MESSAGE.READY, { game: this.game }));
        }
        this.maybeStart(send, effects);
        break;

      case MESSAGE.READY:
        if (!this.isCurrentGame(message)) break;
        this.state.peerReady = true;
        this.maybeStart(send, effects);
        break;

      case MESSAGE.GUESS:
        this.onPeerGuess(message, send, effects);
        break;

      case MESSAGE.VERDICT:
        this.onVerdict(message, send, effects);
        break;

      case MESSAGE.REVEAL:
        this.onReveal(message, effects);
        break;

      case MESSAGE.REMATCH:
        effects.push({ type: 'rematch-request' });
        break;

      case MESSAGE.REMATCH_ACCEPT: {
        const result = this.acceptRematch();
        send.push(...result.send);
        effects.push(...result.effects);
        break;
      }

      case MESSAGE.REMATCH_DECLINE:
        effects.push({ type: 'rematch-result', accepted: false });
        break;

      case MESSAGE.ERROR:
        this.state.phase = 'error';
        effects.push({ type: 'error', reason: message.reason || 'peer_error' });
        break;

      default:
        break;
    }

    return { send, effects };
  }

  /* ---------- 各消息处理 ---------- */

  onHello(message) {
    const send = [];
    const effects = [];
    const config = message.feedback || {};
    const same =
      message.cardCount === this.cardCount &&
      Boolean(config.present) === this.visibility.present &&
      Boolean(config.absent) === this.visibility.absent;

    if (!same) {
      this.state.phase = 'error';
      send.push(createMessage(MESSAGE.ERROR, { reason: 'config_mismatch' }));
      effects.push({ type: 'error', reason: 'config_mismatch' });
      return { send, effects };
    }

    if (this.state.phase === 'idle') this.state.phase = 'handshake';
    if (!this.state.commitSent) {
      this.state.commitSent = true;
      send.push(this.commitMessage());
    }
    effects.push({ type: 'peer-ready' });
    return { send, effects };
  }

  onPeerGuess(message, send, effects) {
    if (!this.isCurrentGame(message)) return;

    const desync =
      message.round !== this.state.round ||
      this.state.turn !== this.peerRole ||
      !isDigits(message.digits, this.cardCount);

    if (desync) {
      this.state.phase = 'error';
      send.push(createMessage(MESSAGE.ERROR, { reason: 'desync' }));
      effects.push({ type: 'error', reason: 'desync' });
      return;
    }

    const feedback = new Judge(this.state.mySecret, this.visibility).evaluate(message.digits);
    const entry = {
      round: this.state.round,
      side: this.peerRole,
      digits: message.digits,
      exact: feedback.exact,
      present: feedback.present,
      marks: feedback.marks,
      win: feedback.isWin,
    };
    this.state.history.push(entry);
    this.state.peerLastGuess = message.digits;

    send.push(createMessage(MESSAGE.VERDICT, {
      game: this.game,
      round: entry.round,
      digits: entry.digits,
      exact: feedback.exact,
      present: feedback.present,
      marks: feedback.marks,
    }));
    effects.push({ type: 'guess', entry });

    if (feedback.isWin) {
      this.state.phase = 'over';
      this.state.winner = this.peerRole;
      effects.push({ type: 'over', winner: this.peerRole });
      send.push(...this.revealMessage());
    } else {
      this.advanceTurn();
    }
  }

  onVerdict(message, send, effects) {
    if (!this.isCurrentGame(message)) return;
    if (message.digits !== this.state.pendingGuess || message.round !== this.state.round) {
      this.state.phase = 'error';
      send.push(createMessage(MESSAGE.ERROR, { reason: 'desync' }));
      effects.push({ type: 'error', reason: 'desync' });
      return;
    }

    const exact = Number(message.exact);
    const present = this.visibility.present ? Number(message.present) : null;
    const marks = Array.isArray(message.marks) && message.marks.length === this.cardCount
      ? message.marks
      : new Array(this.cardCount).fill('unknown');
    const win = exact === this.cardCount;

    const entry = {
      round: this.state.round,
      side: this.role,
      digits: message.digits,
      exact,
      present,
      marks,
      win,
    };
    this.state.history.push(entry);
    this.state.pendingGuess = '';
    effects.push({ type: 'verdict', entry });

    if (win) {
      this.state.phase = 'over';
      this.state.winner = this.role;
      effects.push({ type: 'over', winner: this.role });
      send.push(...this.revealMessage());
    } else {
      this.advanceTurn();
    }
  }

  onReveal(message, effects) {
    if (!this.isCurrentGame(message)) return;
    if (this.state.peerRevealed) return;

    // 对方认为已经结束而本地还在对局中：判定被动过手脚，直接中止并标记校验失败
    if (this.state.phase !== 'over') {
      this.state.peerRevealed = true;
      this.state.peerSecret = String(message.secret || '');
      this.state.verify = { state: 'fail', reason: '双方对局结果不一致：对方声称本局已结束' };
      this.state.phase = 'error';
      effects.push({ type: 'verify' }, { type: 'error', reason: 'desync' });
      return;
    }

    const secret = String(message.secret || '');
    const salt = String(message.salt || '');
    this.state.peerRevealed = true;
    this.state.peerSecret = secret;

    if (!isDigits(secret, this.cardCount)) {
      this.state.verify = { state: 'fail', reason: '对方公开的数字格式不对' };
      effects.push({ type: 'verify' });
      return;
    }

    // ① 数字必须与开局的哈希承诺一致
    if (sha256Hex(`${salt}.${secret}`) !== this.state.peerCommit) {
      this.state.verify = { state: 'fail', reason: '对方公开的数字与开局承诺不一致' };
      effects.push({ type: 'verify' });
      return;
    }

    // ② 用公开的数字复算对方给过的全部判定
    const judge = new Judge(secret, this.visibility);
    const tampered = this.state.history
      .filter((entry) => entry.side === this.role)
      .find((entry) => {
        const recomputed = judge.evaluate(entry.digits);
        if (recomputed.exact !== entry.exact) return true;
        return this.visibility.present && recomputed.present !== entry.present;
      });

    if (tampered) {
      this.state.verify = {
        state: 'fail',
        reason: `对方第 ${tampered.round} 回合的判定与公开数字不一致`,
      };
    } else {
      this.state.verify = { state: 'pass', reason: '' };
    }
    effects.push({ type: 'verify' });
  }

  /* ---------- 内部 ---------- */

  resetState() {
    const secret = randomNumber(this.cardCount);
    const salt = makeSalt();
    this.state = {
      phase: 'idle',
      round: 1,
      turn: this.firstPlayer,
      winner: null,
      history: [],
      mySecret: secret,
      mySalt: salt,
      myCommit: sha256Hex(`${salt}.${secret}`),
      peerCommit: '',
      peerSecret: '',
      peerRevealed: false,
      verify: { state: 'pending', reason: '' },
      pendingGuess: '',
      myLastGuess: '',
      peerLastGuess: '',
      commitSent: false,
      readySent: false,
      commitReceived: false,
      peerReady: false,
      revealed: false,
      started: false,
    };
  }

  maybeStart(send, effects) {
    if (this.state.started) return;
    if (!this.state.commitReceived || !this.state.peerReady || !this.state.readySent) return;

    this.state.started = true;
    this.state.phase = 'playing';
    this.state.round = 1;
    this.state.turn = this.firstPlayer;
    effects.push({ type: 'start' });
  }

  advanceTurn() {
    this.state.turn = this.state.turn === 'A' ? 'B' : 'A';
    if (this.state.turn === this.firstPlayer) this.state.round += 1;
  }

  isCurrentGame(message) {
    return (message.game === undefined || message.game === this.game) && this.state.phase !== 'error';
  }
}
