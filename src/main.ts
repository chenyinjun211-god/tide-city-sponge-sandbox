import './styles.css';
import { TideCityApp } from './App';

const stage = document.getElementById('viewport');
if (!stage) {
  throw new Error('找不到 #viewport 容器');
}

const app = new TideCityApp(stage);

declare global {
  interface Window {
    __TIDE_CITY__?: {
      app: TideCityApp;
      version: string;
    };
  }
}

window.__TIDE_CITY__ = {
  app,
  version: '1.0.0'
};
