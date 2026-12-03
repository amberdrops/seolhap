// 소리 (선택 기능, 기본은 꺼짐. docs/02-ux-spec.md 8절).
// 소리 파일은 에셋이다 (`assets/processed/common/sound-open.ogg`, `sound-flip.ogg`).
// 파일이 없거나 설정에서 꺼 두었으면 아무 일도 하지 않는다.

import { assetUrl, hasAsset } from './assets';

export type SoundId = 'sound-open' | 'sound-flip';

const SOUNDS: SoundId[] = ['sound-open', 'sound-flip'];
const VOLUME = 0.5;
const players = new Map<string, HTMLAudioElement>();

/** 소리 파일이 하나라도 있는가. 없으면 설정 창이 소리를 켤 수 없게 한다 */
export function soundsAvailable(): boolean {
  return SOUNDS.some(hasAsset);
}

export function playSound(id: SoundId, on: boolean): void {
  if (!on) return;
  const url = assetUrl(id);
  if (!url) return;
  let player = players.get(url);
  if (!player) {
    player = new Audio(url);
    player.volume = VOLUME;
    players.set(url, player);
  }
  player.currentTime = 0;
  // 창을 한 번도 누르지 않았으면 브라우저가 소리를 막기도 한다. 그때는 조용히 넘어간다.
  player.play().catch(() => undefined);
}
