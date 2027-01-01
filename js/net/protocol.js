/** 联机协议：连接码编解码 + 消息构造 + 基础校验 */

export const PROTOCOL_VERSION = 1;

export const CODE_PREFIX = 'GN1:';

export const MESSAGE = {
  HELLO: 'hello',
  COMMIT: 'commit',
  READY: 'ready',
  GUESS: 'guess',
  VERDICT: 'verdict',
  REVEAL: 'reveal',
  REMATCH: 'rematch',
  REMATCH_ACCEPT: 'rematchAccept',
  REMATCH_DECLINE: 'rematchDecline',
  ERROR: 'error',
};

function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(text) {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** { t, v, sdp } → "GN1:xxx"（base64url，去掉填充） */
export function encodeCode(payload) {
  const json = JSON.stringify({ ...payload, v: PROTOCOL_VERSION });
  const base64 = bytesToBase64(new TextEncoder().encode(json));
  return CODE_PREFIX + base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** "GN1:xxx" → { t, v, sdp }，格式不对抛出中文错误 */
export function decodeCode(text) {
  const raw = String(text || '').replace(/\s+/g, '');
  if (!raw) throw new Error('连接码是空的，请先把对方发来的连接码粘贴进来');

  // 允许对方连带前缀一起粘过来，但不带前缀时也尝试解析，减少手抖导致的失败
  const body = raw.startsWith(CODE_PREFIX) ? raw.slice(CODE_PREFIX.length) : raw;
  if (body.length < 16) throw new Error('连接码格式不对，请完整复制一次');

  let json;
  try {
    const padded = body.replace(/-/g, '+').replace(/_/g, '/');
    json = new TextDecoder().decode(base64ToBytes(padded + '='.repeat((4 - (padded.length % 4)) % 4)));
  } catch (error) {
    throw new Error('连接码格式不对，请在复制时包含完整的一整段');
  }

  let data;
  try {
    data = JSON.parse(json);
  } catch (error) {
    throw new Error('连接码内容无法解析，请重新复制一次');
  }

  if (!data || (data.t !== 'offer' && data.t !== 'answer')) {
    throw new Error('这不像是本游戏的连接码');
  }
  if (data.v !== PROTOCOL_VERSION) {
    throw new Error(`连接码版本不支持（对方 v${data.v}，本页 v${PROTOCOL_VERSION}）`);
  }
  if (typeof data.sdp !== 'string' || !data.sdp.trim()) {
    throw new Error('连接码里缺少连接描述，请重新复制一次');
  }
  return data;
}

/** 16 位十六进制随机盐；crypto.getRandomValues 在非安全上下文同样可用 */
export function makeSalt() {
  const bytes = new Uint8Array(8);
  if (globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** 校验是否为 length 位纯数字 */
export function isDigits(text, length) {
  return typeof text === 'string' && text.length === length && /^[0-9]+$/.test(text);
}

/** 所有消息统一带 t 与协议版本 */
export function createMessage(type, payload = {}) {
  return { t: type, v: PROTOCOL_VERSION, ...payload };
}
