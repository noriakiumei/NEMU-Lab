import { readVideo } from "./video";

// dance-video.html の中身。開いた側（video-frame.ts）が、この関数を呼ぶ
declare global {
  interface Window {
    readDanceVideo?: typeof readVideo;
  }
}
window.readDanceVideo = readVideo;
window.dispatchEvent(new Event("dance-video-ready"));
