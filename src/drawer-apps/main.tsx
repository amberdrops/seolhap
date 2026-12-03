import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../styles/tokens.css';
import '../styles/base.css';
import '../styles/wood.css';
import '../styles/paper.css';
import './apps.css';
import { applyAssets } from '../lib/assets';
import { AppsDrawer } from './AppsDrawer';

// 그리기 전에 기본 나무 종류의 에셋을 입혀 둔다. 설정을 읽으면 서랍 틀이 그 종류로 다시 입힌다.
applyAssets(undefined);

// 앱 서랍 창. 화면은 AppsDrawer.tsx다.
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppsDrawer />
  </StrictMode>,
);
