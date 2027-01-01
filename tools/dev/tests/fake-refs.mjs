// 模擬の GitHub の refs と commits（claims.mjs の io に渡す）。本物の予約には触れない。
// Git と同じく、強制しない ref の更新は、新しいコミットが今のコミットの子孫のときだけ通す。
// 端末（client）ごとに、書き込みの前後へ割り込める（同時の操作・応答の喪失を試す）。
export function fakeRefs() {
  const commits = new Map(), refs = new Map(), log = [];
  let seq = 0;
  const fail = (text) => Object.assign(new Error(`gh api が失敗した：${text}`), { output: text });
  const descends = (from, to) => { // to が from の子孫（または同じ）か
    for (const stack = [to]; stack.length;) { const x = stack.pop(); if (x === from) return true; stack.push(...(commits.get(x)?.parents ?? [])); }
    return false;
  };
  function apply(method, path, body) {
    log.push(`${method} ${path}`);
    if (method === "GET" && path.startsWith("git/matching-refs/")) {
      const want = `refs/${path.slice("git/matching-refs/".length)}`;
      return [...refs].filter(([r]) => r.startsWith(want)).map(([ref, sha]) => ({ ref, object: { sha } }));
    }
    if (method === "GET" && path.startsWith("git/commits/")) {
      const c = commits.get(path.slice("git/commits/".length));
      if (!c) throw fail("HTTP 404: Not Found");
      return { sha: path.slice(12), message: c.message, parents: c.parents.map((sha) => ({ sha })) };
    }
    if (method === "POST" && path === "git/commits") {
      const sha = `c${++seq}`;
      commits.set(sha, { message: body.message, parents: body.parents });
      return { sha };
    }
    if (method === "POST" && path === "git/refs") {
      if (refs.has(body.ref)) throw fail("HTTP 422: Reference already exists");
      refs.set(body.ref, body.sha);
      return { ref: body.ref };
    }
    if (method === "PATCH" && path.startsWith("git/refs/")) {
      const name = `refs/${path.slice("git/refs/".length)}`, now = refs.get(name);
      if (!now) throw fail("HTTP 422: Reference does not exist");
      if (!body.force && !descends(now, body.sha)) throw fail("HTTP 422: Update is not a fast forward");
      refs.set(name, body.sha);
      return { ref: name };
    }
    if (method === "DELETE" && path.startsWith("git/refs/")) { refs.delete(`refs/${path.slice(9)}`); return null; }
    throw new Error(`模擬にない API：${method} ${path}`);
  }
  let clock = Date.parse("2026-12-20T00:00:00Z");
  /** 1 台の端末。before(method, path, body)・after(...) は割り込み（投げれば通信の失敗） */
  function client(name, hooks = {}) {
    let ids = 0;
    return {
      api(method, path, body) {
        hooks.before?.(method, path, body);
        const res = apply(method, path, body);
        hooks.after?.(method, path, body, res);
        return res;
      },
      tree: () => "tree",
      now: () => new Date((clock += 1000)).toISOString(),
      newId: () => `${name}-${++ids}`,
      hooks,
    };
  }
  const message = (n) => JSON.parse(commits.get(refs.get(`refs/claims/issue-${n}`)).message);
  /** 中身を直に置く（前の形・読めない予約を試す） */
  const put = (n, text) => { const sha = `c${++seq}`; commits.set(sha, { message: text, parents: [] }); refs.set(`refs/claims/issue-${n}`, sha); return sha; };
  return { client, refs, commits, log, message, put };
}

export const network = () => Object.assign(new Error("gh api が失敗した：dial tcp: connection reset"), { output: "dial tcp: connection reset" });
