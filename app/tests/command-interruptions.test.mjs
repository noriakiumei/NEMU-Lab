import assert from "node:assert/strict";
import { test } from "node:test";
import { interruptForCommand } from "../src/command-interruptions.ts";

function record(command) {
  const calls = [];
  interruptForCommand(command, {
    stopScript: () => calls.push("stopScript"),
    nemu: { wake: () => calls.push("wake") },
    stroll: { cancel(reason) {
      calls.push(`cancelStroll:${reason}`);
    } },
  });
  return calls;
}

const stroll = "cancelStroll:指示が来た";
const usual = ["stopScript", "wake", stroll];
for (const [command, expected] of [
  [{ type: "jump" }, usual],
  [{ type: "setShadow", on: false }, []],
  [{ type: "motionLabel", on: true }, []],
  [{ type: "spokenTo" }, []],
  [{ type: "idle" }, ["stopScript", stroll]],
  [{ type: "react", kind: "success" }, ["stopScript", stroll]],
  [{ type: "task", doing: null }, ["stopScript", stroll]],
  [{ type: "strollNow" }, ["stopScript", "wake"]],
  [{ type: "status", state: "working" }, usual],
  [{ type: "status", state: "thinking" }, usual],
]) {
  test(`${command.type} を受けたときの中断対象と順序`, () => {
    assert.deepEqual(record(command), expected);
  });
}
