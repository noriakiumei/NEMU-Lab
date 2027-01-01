type Action = "read" | "enable" | "retry";
type Status = "on" | "off" | "pending" | "skip";

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** 初回と送信直後だけ IME を確認する。入力やフォーカス移動の後に古い要求を実行しない。 */
export function createChatIme(call: (action: Action) => Promise<Status>, focused: () => boolean) {
  let first = true;
  let generation = 0;
  const current = (id: number) => id === generation && focused();
  const request = (action: Action) => call(action).catch(() => "skip" as const);

  async function check(id: number, initial: boolean) {
    // WebView2 にフォーカスが届くまで少しかかることがある。
    for (let attempt = 0; attempt < 6 && current(id); attempt++) {
      const status = await request("enable");
      if (!current(id)) return;
      if (status === "pending") {
        await wait(80);
        continue;
      }
      if (initial) first = false;
      if (status === "skip") return;
      // オンになった直後や、入力欄を空にした直後にオフに戻る環境がある。
      await wait(500);
      if (current(id)) await request(status === "off" ? "retry" : "enable");
      return;
    }
  }

  return {
    focus() {
      if (first && focused()) void check(++generation, true);
    },
    cancel() {
      generation++;
    },
    interact() {
      first = false;
      generation++;
    },
    async beforeSend() {
      const id = ++generation;
      if (!focused()) return;
      // IME が応答しなくても、メッセージを送れるようにする。
      const status = await Promise.race([request("read"), wait(120)]);
      if (status !== "on" || !current(id)) return;
      return async () => {
        await wait(40);
        if (current(id)) await check(id, false);
      };
    },
  };
}
