import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Bubble } from "./bubble";
import { CUE_SHOW_TEXT, cueEase, cuePageAngle, type CuePose } from "./cue-board";
import type { CueSnapshot } from "./cue-session";

const REVEAL_MS = 1600;
const FLIP_MS = 280;
const READ_MS = 12000;
type Target = HTMLButtonElement;

export class CueView {
  private topics: string[] = [];
  private remaining: string[] = [];
  private readonly seen = new Set<string>();
  private revision = -1;
  private enabled = false;
  private quiet = false;
  private autoReady = false;
  private manualReady = false;
  private previous: string | undefined;
  private held: { raised: boolean; startedAt: number; expiresAt: number } | undefined;
  private flip: { startedAt: number; applied: boolean } | undefined;
  private queuedFlips = 0;
  private readonly bubble: Bubble;
  private readonly text: HTMLSpanElement;
  private readonly reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  private buttonDown = false;
  private pressed: Target | undefined;
  private lastActivation: { target: Target; source: "dom" | "native"; time: number } | undefined;

  constructor(readonly mark: HTMLButtonElement, readonly card: HTMLButtonElement) {
    this.bubble = new Bubble(mark);
    this.text = card.querySelector("span")!;
    mark.addEventListener("click", () => this.activate(mark, "dom"));
    card.addEventListener("click", () => this.activate(card, "dom"));
  }

  async connect() {
    await listen<CueSnapshot>("cue-session", ({ payload }) => this.sync(payload));
    this.sync(await invoke<CueSnapshot>("cue_status"));
  }

  request() {
    if (!this.enabled || !this.topics.length) return false;
    this.manualReady = true;
    this.close();
    return true;
  }

  desktopPointer(x: number, y: number, inside: boolean, down: boolean) {
    if (this.buttonDown === down) return;
    this.buttonDown = down;
    const target = inside ? [this.card, this.mark].find(button => {
      if (button.hidden) return false;
      const bounds = button.getBoundingClientRect();
      return x >= bounds.left && x < bounds.right && y >= bounds.top && y < bounds.bottom;
    }) : undefined;
    if (down) {
      this.pressed = target;
    } else {
      if (target && target === this.pressed) this.activate(target, "native");
      this.pressed = undefined;
    }
  }

  stop() {
    this.enabled = this.quiet = this.autoReady = this.manualReady = false;
    this.topics = [];
    this.remaining = [];
    this.seen.clear();
    this.previous = undefined;
    this.close();
  }

  preview(topics: string[], raised: boolean) {
    this.stop();
    this.setTopics(topics);
    this.enabled = true;
    this.open(raised);
  }

  pose(now: number): CuePose | null {
    const held = this.held;
    if (!held) return null;
    if (now >= held.expiresAt) {
      this.close();
      return null;
    }

    const raw = Math.max(0, Math.min(1, (now - held.startedAt) / REVEAL_MS));
    const progress = this.reducedMotion.matches ? 1 : raw;
    let flipProgress = 0;
    if (this.flip) {
      flipProgress = Math.max(0, Math.min(1, (now - this.flip.startedAt) / FLIP_MS));
      if (flipProgress >= 0.5 && !this.flip.applied) {
        this.advance();
        this.flip.applied = true;
      }
      if (flipProgress === 1) {
        this.flip = this.queuedFlips > 0 ? { startedAt: now, applied: false } : undefined;
        this.queuedFlips = Math.max(0, this.queuedFlips - 1);
      }
    }
    return { progress, raised: held.raised, flip: flipProgress };
  }

  place(x: number, headY: number, bounds: { left: number; top: number; width: number; height: number } | null, pose: CuePose | null) {
    this.bubble.place(x, headY - 12);
    this.card.hidden = !bounds || !pose || pose.progress < CUE_SHOW_TEXT;
    if (!bounds || !pose || this.card.hidden) return;
    this.card.style.transform = `translate(${bounds.left}px, ${bounds.top}px)`;
    this.card.style.width = `${bounds.width}px`;
    this.card.style.height = `${bounds.height}px`;
    this.card.style.fontSize = `${Math.max(11, Math.min(20, pose.raised ? bounds.height / 9 : bounds.width / 9.5))}px`;
    const scale = Math.cos(cuePageAngle(pose.flip));
    this.text.style.transform = `translateY(${-bounds.height * 0.46 * (1 - scale)}px) scaleY(${scale})`;
    this.text.style.opacity = String(cueEase(pose.progress, CUE_SHOW_TEXT, 1));
  }

  private sync(snapshot: CueSnapshot) {
    if (snapshot.revision <= this.revision) return;
    this.revision = snapshot.revision;
    if (!snapshot.config) {
      this.stop();
      return;
    }

    this.enabled = true;
    const topics = snapshot.config.topics;
    if (topics.length !== this.topics.length || topics.some((topic, i) => topic !== this.topics[i])) this.setTopics(topics);
    if (snapshot.quiet && !this.quiet) this.autoReady = true;
    if (!snapshot.quiet) this.autoReady = false;
    this.quiet = snapshot.quiet;
    this.updateMark();
  }

  private setTopics(topics: string[]) {
    this.topics = [...new Set(topics)];
    this.remaining = this.topics.filter(topic => !this.seen.has(topic));
  }

  private activate(target: Target, source: "dom" | "native") {
    const now = performance.now();
    const last = this.lastActivation;
    // WebView と Windows のボタン通知が同じクリックを届けることがある。
    if (last?.target === target && last.source !== source && now - last.time < 100) return;
    if (target === this.mark) {
      if (this.mark.hidden || !this.topics.length) return;
      this.open(Math.random() < 0.1);
    } else {
      if (this.card.hidden || !this.held || this.topics.length < 2) return;
      this.held.expiresAt = now + READ_MS;
      if (this.reducedMotion.matches) this.advance();
      else if (this.flip) this.queuedFlips++;
      else this.flip = { startedAt: now, applied: false };
    }
    this.lastActivation = { target, source, time: now };
  }

  private open(raised: boolean) {
    const now = performance.now();
    this.held = { raised, startedAt: now, expiresAt: now + READ_MS };
    this.card.classList.toggle("vertical", raised);
    this.autoReady = this.manualReady = false;
    this.advance();
    this.updateMark();
  }

  private advance() {
    if (!this.held || !this.topics.length) return;
    if (!this.remaining.length) {
      this.seen.clear();
      this.remaining = this.topics.filter(topic => topic !== this.previous);
      if (this.previous && this.topics.includes(this.previous)) this.remaining.push(this.previous);
    }
    const topic = this.remaining.shift()!;
    this.seen.add(topic);
    this.previous = topic;
    this.text.textContent = topic;
    this.card.setAttribute("aria-label", `${topic}　クリックで次のお題`);
  }

  private close() {
    this.held = undefined;
    this.flip = undefined;
    this.queuedFlips = 0;
    this.card.hidden = true;
    this.updateMark();
  }

  private updateMark() {
    this.mark.hidden = !(this.autoReady || this.manualReady) || Boolean(this.held);
  }
}
