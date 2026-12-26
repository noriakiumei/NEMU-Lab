import { readShots, readVideo } from "./video";

// dance-video.html の中身。開いた側（video-frame.ts）が、この関数を呼ぶ
declare global {
  interface Window {
    readDanceVideo?: typeof readVideo;
    readDanceShots?: typeof readShots;
  }
}
window.readDanceVideo = readVideo;
window.readDanceShots = readShots;
window.dispatchEvent(new Event("dance-video-ready"));
