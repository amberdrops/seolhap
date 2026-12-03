import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../styles/tokens.css';
import '../styles/base.css';
import '../styles/paper.css';
import './settings.css';
import { applyAssets } from '../lib/assets';
import { SettingsWindow } from './SettingsWindow';

// 설정 창 (docs/02-ux-spec.md 8절). 화면은 SettingsWindow.tsx에 있다.

// 가져오기 창의 종이와 색 미리보기가 서랍과 같은 에셋으로 그려지게 한다.
applyAssets(undefined);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <SettingsWindow />
  </StrictMode>,
);
