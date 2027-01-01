import { GameConfig } from './config.js';
import { Device } from './device.js';
import { GameView } from './ui.js';

async function bootstrap() {
  // 先判定设备并标记 <html>，让手机的布局在首帧就生效
  const device = new Device();
  device.watch();

  const config = await GameConfig.load();
  const view = new GameView(config);
  view.start();
}

bootstrap();
