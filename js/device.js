/** 设备识别：判断是否为手机用户，并给 <html> 打上布局标记 */
export class Device {
  static MOBILE_PATTERN = /Android|iPhone|iPod|iPad|Windows Phone|HarmonyOS|BlackBerry|Opera Mini|IEMobile|Mobile/i;

  static NARROW_WIDTH = 820;

  constructor(win = window) {
    this.win = win;
  }

  /** 手机 / 平板（含 iPadOS 13+ 伪装成 macOS 的情况） */
  get isMobile() {
    const nav = this.win.navigator || {};
    const ua = nav.userAgent || '';

    const byUA = Device.MOBILE_PATTERN.test(ua);
    const iPadOS = nav.platform === 'MacIntel' && (nav.maxTouchPoints || 0) > 1;

    const coarsePointer = this.coarsePointer;
    const narrow = this.win.innerWidth <= Device.NARROW_WIDTH;

    return byUA || iPadOS || (coarsePointer && narrow);
  }

  get coarsePointer() {
    const query = this.win.matchMedia ? this.win.matchMedia('(pointer: coarse)') : null;
    return query ? query.matches : false;
  }

  /** 把结果写到 <html class="is-mobile"> / <html class="is-desktop">，供 CSS 使用 */
  apply(root = this.win.document.documentElement) {
    const mobile = this.isMobile;
    root.classList.toggle('is-mobile', mobile);
    root.classList.toggle('is-desktop', !mobile);
    return mobile;
  }

  /** 旋屏或改窗口大小时重新判定，模式变化时回调 */
  watch(onChange, root = this.win.document.documentElement) {
    let current = this.apply(root);
    const handler = () => {
      const next = this.apply(root);
      if (next !== current) {
        current = next;
        if (typeof onChange === 'function') onChange(next);
      }
    };
    this.win.addEventListener('resize', handler);
    this.win.addEventListener('orientationchange', handler);
    return handler;
  }
}
