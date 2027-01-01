import type { Dance } from "./dance";
import firstDances from "./first-dances.json";
import { watchedDances } from "./watched";

/** はじめから入っている踊り */
export const builtInDances: readonly Dance[] = [...(firstDances as Dance[]), ...watchedDances];
