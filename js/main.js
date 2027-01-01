import { GameConfig } from './config.js';
import { GameView } from './ui.js';

async function bootstrap() {
  const config = await GameConfig.load();
  const view = new GameView(config);
  view.start();
}

bootstrap();
