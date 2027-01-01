import { decodeCode, encodeCode } from './protocol.js';

const ICE_TIMEOUT_MS = 3000;
const OPEN_TIMEOUT_MS = 12000;

/** 一条点对点的数据通道：封装 RTCPeerConnection + RTCDataChannel + 手工交换的连接码 */
export class PeerLink {
  constructor(handlers = {}) {
    this.onOpen = handlers.onOpen || (() => {});
    this.onMessage = handlers.onMessage || (() => {});
    this.onState = handlers.onState || (() => {});
    this.onError = handlers.onError || (() => {});

    this.pc = null;
    this.dc = null;
    this.state = 'idle';
    // waitOpen 的挂起回调：通道打开或失败时逐个通知
    this.dcListeners = { open: [], failed: [] };
  }

  get isOpen() {
    return Boolean(this.dc && this.dc.readyState === 'open');
  }

  /** 创建房间方：生成 offer 连接码，等对方回帖 */
  async createOffer() {
    this.setup();
    this.attachChannel(this.pc.createDataChannel('gn', { ordered: true }));

    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription(offer);
    await this.waitIce();
    return encodeCode({ t: 'offer', sdp: this.pc.localDescription.sdp });
  }

  /** 加入房间方：贴上对方的 offer，产出应答码 */
  async acceptOffer(text) {
    const data = decodeCode(text);
    if (data.t !== 'offer') throw new Error('这是应答码，请把它交回创建房间的一方');

    this.setup();
    this.pc.ondatachannel = (event) => this.attachChannel(event.channel);
    await this.pc.setRemoteDescription({ type: 'offer', sdp: data.sdp });

    const answer = await this.pc.createAnswer();
    await this.pc.setLocalDescription(answer);
    await this.waitIce();
    return encodeCode({ t: 'answer', sdp: this.pc.localDescription.sdp });
  }

  /** 创建房间方：贴上对方的应答码，完成握手 */
  async acceptAnswer(text) {
    const data = decodeCode(text);
    if (data.t !== 'answer') throw new Error('这是连接码，应交给加入房间的一方');
    if (!this.pc) throw new Error('请先创建房间再粘贴应答码');
    await this.pc.setRemoteDescription({ type: 'answer', sdp: data.sdp });
  }

  /** 等通道真正打开；超时或失败时抛出可读错误 */
  waitOpen(timeout = OPEN_TIMEOUT_MS) {
    if (this.isOpen) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        reject(
          new Error(
            '连接超时：请确认两台设备在同一局域网、都用 Chrome / Edge 打开，且路由器没有开启 AP 隔离'
          )
        );
      }, timeout);

      const onOpen = () => {
        cleanup();
        resolve();
      };
      const onFailed = (state) => {
        if (state !== 'failed') return;
        cleanup();
        reject(new Error('连接失败：两台设备之间无法直连，请确认在同一网段并关闭 AP 隔离'));
      };

      const cleanup = () => {
        clearTimeout(timer);
        this.dcListeners.open = this.dcListeners.open.filter((fn) => fn !== onOpen);
        this.dcListeners.failed = this.dcListeners.failed.filter((fn) => fn !== onFailed);
      };

      this.dcListeners.open.push(onOpen);
      this.dcListeners.failed.push(onFailed);
    });
  }

  send(message) {
    if (!this.isOpen) {
      this.onError('连接还没建立，消息没有发出去');
      return false;
    }
    this.dc.send(JSON.stringify(message));
    return true;
  }

  close() {
    if (this.dc) {
      try {
        this.dc.close();
      } catch (error) {
        /* 已经关闭，忽略 */
      }
    }
    if (this.pc) {
      try {
        this.pc.close();
      } catch (error) {
        /* 已经关闭，忽略 */
      }
    }
    this.dc = null;
    this.pc = null;
    this.setState('closed');
  }

  /* ---------- 内部 ---------- */

  setup() {
    if (typeof RTCPeerConnection !== 'function') {
      throw new Error('当前浏览器不支持 WebRTC，请换用 Chrome / Edge 最新版');
    }
    // 同网段直连：不需要 STUN / TURN，也就不会碰公网
    this.pc = new RTCPeerConnection({ iceServers: [] });
    this.setState('connecting');

    this.pc.addEventListener('connectionstatechange', () => {
      const state = this.pc ? this.pc.connectionState : 'closed';
      if (state === 'connected') this.setState('connected');
      else if (state === 'disconnected') this.setState('disconnected');
      else if (state === 'failed') this.setState('failed');
      else if (state === 'closed' && this.state !== 'closed') this.setState('closed');
      else this.setState('connecting');
    });

    this.pc.addEventListener('icecandidateerror', (event) => {
      // 常见于 mDNS 解析失败或路由器 AP 隔离，交给上层提示
      console.warn('ICE 候选收集出错', event && event.errorText, event && event.address);
    });
  }

  attachChannel(channel) {
    this.dc = channel;

    channel.onopen = () => {
      this.setState('connected');
      this.onOpen();
    };

    channel.onclose = () => {
      this.dcListeners.open = [];
      this.setState('closed');
    };

    channel.onerror = () => {
      this.onError('数据通道出错，连接可能已断开');
    };

    channel.onmessage = (event) => {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch (error) {
        console.warn('收到无法解析的消息', event.data);
        return;
      }
      this.onMessage(message);
    };
  }

  setState(state) {
    if (this.state === state) return;
    this.state = state;
    if (state === 'connected') {
      this.dcListeners.open.forEach((fn) => fn());
    }
    if (state === 'failed' || state === 'closed') {
      this.dcListeners.failed.forEach((fn) => fn(state));
    }
    this.onState(state);
  }

  /** 等 ICE 候选收集完（只有 host candidate，通常几百毫秒） */
  waitIce(timeout = ICE_TIMEOUT_MS) {
    if (this.pc.iceGatheringState === 'complete') return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.pc.removeEventListener('icegatheringstatechange', onChange);
        resolve();
      };
      const onChange = () => {
        if (this.pc.iceGatheringState === 'complete') done();
      };
      const timer = setTimeout(done, timeout);
      this.pc.addEventListener('icegatheringstatechange', onChange);
    });
  }
}
