// チャットの「カメラで見せる」（決定 109）：PC のカメラの映りを出して、使う人が押したときの 1 枚だけを撮る。
// カメラは映りを出しているあいだだけ開く。写真はファイルにも記録にも置かない。

/** 送る写真の、長いほうの辺の上限 */
export const LONGEST = 1280;
/** 映りを出したままにする長さの上限（ミリ秒）。閉じ忘れて、カメラが開いたままにならないように */
export const OPEN_LIMIT = 60_000;

export function fit(width: number, height: number): [number, number] {
  const scale = Math.min(1, LONGEST / Math.max(width, height, 1));
  return [Math.round(width * scale), Math.round(height * scale)];
}

type Stream = { getTracks(): { stop(): void }[] };

/** カメラを開く・閉じる。開いている途中（許可の確認など）で閉じたら、届いた映像もすぐ止める */
export function cameraSession<S extends Stream>(open: () => Promise<S>) {
  let stream: S | null = null;
  let round = 0;
  const release = (s: Stream | null) => s?.getTracks().forEach((track) => track.stop());
  const stop = () => {
    round++;
    release(stream);
    stream = null;
  };
  return {
    stop,
    async start(): Promise<S | null> {
      stop();
      const mine = round;
      const opened = await open();
      if (mine !== round) {
        release(opened);
        return null;
      }
      stream = opened;
      return opened;
    },
  };
}

/** 開けなかったわけを、使う人のことばで */
export function problemText(error: unknown): string {
  const name = error instanceof Error ? error.name : "";
  if (name === "NotAllowedError") return "カメラを使う許可がありません。Windows の設定の「プライバシー」の「カメラ」を確かめてください。";
  if (name === "NotFoundError") return "カメラが見つかりません。";
  if (name === "NotReadableError") return "カメラを開けません。ほかのアプリが使っているかもしれません。";
  return typeof error === "string" ? error : "カメラを開けませんでした。";
}

export function setupCamera(options: {
  /** 開いてよいかを聞く。だめなら、わけを投げる */
  ready: () => Promise<void>;
  /** 画面が見えているか */
  visible: () => Promise<boolean>;
  /** 撮った 1 枚（JPEG の base64）を見せる。いま送れないときは false */
  shot: (jpeg: string) => boolean;
}) {
  const button = document.querySelector<HTMLButtonElement>("#camera-now")!;
  const panel = document.querySelector<HTMLElement>("#camera")!;
  const note = document.querySelector<HTMLElement>("#camera-note")!;
  const video = document.querySelector<HTMLVideoElement>("#camera-video")!;
  const shoot = document.querySelector<HTMLButtonElement>("#camera-shoot")!;
  const session = cameraSession(() => navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false }));
  let allowed = false;
  let here = true;
  let watching = 0;
  let closing = 0;
  /** 開き直した・閉じた回数。待っているあいだに増えた開き方は、やめる */
  let turn = 0;

  /** 顔を読むしくみ（face-watch.ts）に、映りを出している・しまったと知らせる */
  const preview = (open: boolean) => document.dispatchEvent(new CustomEvent("camera-preview", { detail: open }));
  const release = () => {
    turn++;
    session.stop();
    video.srcObject = null;
    window.clearInterval(watching);
    window.clearTimeout(closing);
    shoot.disabled = true;
  };
  const close = () => {
    release();
    panel.hidden = true;
    preview(false);
  };
  const open = async () => {
    if (!allowed || !here) return;
    release();
    const mine = turn;
    panel.hidden = false;
    preview(true);
    video.hidden = false;
    note.textContent = "カメラを開いています。";
    try {
      await options.ready();
      if (mine !== turn) return;
      const stream = await session.start();
      if (!stream || mine !== turn) return;
      video.srcObject = stream;
      note.textContent = "映っているものを確かめてください。まだ、何も送っていません。";
      shoot.disabled = false;
      closing = window.setTimeout(close, OPEN_LIMIT);
      // 設定や家に移った・ウィンドウを隠した・小さくしたら、閉じる
      watching = window.setInterval(() => {
        if (!video.checkVisibility()) return close();
        void options.visible().then((visible) => visible || mine !== turn || close());
      }, 500);
    } catch (error) {
      if (mine !== turn) return;
      release();
      video.hidden = true;
      preview(false);
      note.textContent = problemText(error);
    }
  };

  button.addEventListener("click", () => (panel.hidden ? void open() : close()));
  document.querySelector("#camera-cancel")!.addEventListener("click", close);
  shoot.addEventListener("click", () => {
    if (!allowed || !video.videoWidth) return;
    const [width, height] = fit(video.videoWidth, video.videoHeight);
    const canvas = Object.assign(document.createElement("canvas"), { width, height });
    canvas.getContext("2d")!.drawImage(video, 0, 0, width, height);
    const jpeg = canvas.toDataURL("image/jpeg", 0.85).split(",")[1];
    if (options.shot(jpeg)) close();
    else note.textContent = "返事が終わってから、もう一度押してください。";
  });
  document.addEventListener("visibilitychange", () => document.hidden && close());
  window.addEventListener("pagehide", close);
  document.addEventListener("see-camera", (event) => {
    allowed = (event as CustomEvent<boolean>).detail;
    button.hidden = !allowed;
    if (!allowed) close();
  });
  return {
    /** 「カメラで見て」と頼まれた。スイッチの様子が届く前でも、開いてよいかは `ready` が聞く */
    open: () => {
      allowed = true;
      void open();
    },
    /** 見せるのは、ネムとの個チャだけ */
    room(nemu: boolean) {
      here = nemu;
      button.classList.toggle("is-elsewhere", !nemu);
      if (!nemu) close();
    },
  };
}
