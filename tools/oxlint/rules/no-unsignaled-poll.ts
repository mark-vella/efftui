import { defineRule } from "@oxlint/plugins";

import {
  hasImport,
  imported,
  isCallback,
  matchesImport,
  memberName,
  vitest,
} from "../shared/landmines-syntax.ts";

import type { ESTree, SourceCode } from "@oxlint/plugins";

const spyMatchers =
  /^(?:toHaveBeenCalled|toHaveBeenCalledOnce|toHaveBeenCalledTimes|toHaveBeenCalledWith|toHaveBeenCalledExactlyOnceWith|toHaveBeenLastCalledWith|toHaveBeenNthCalledWith|toHaveReturned|toHaveReturnedTimes|toHaveReturnedWith|toHaveLastReturnedWith|toHaveNthReturnedWith|toHaveResolved|toHaveResolvedTimes|toHaveResolvedWith|toHaveLastResolvedWith|toHaveNthResolvedWith)$/u;

const mockFields: ReadonlySet<string> = new Set([
  "calls",
  "contexts",
  "instances",
  "invocationCallOrder",
  "lastCall",
  "results",
  "settledResults",
]);

const defaultRecorders: readonly string[] = [
  "requests",
  "recordedRequests",
  "requestedChunks",
  "requestLog",
  "recordedCalls",
];

function readRecorderNames(option: unknown): readonly string[] {
  if (typeof option !== "object" || option === null || !("recorderNames" in option)) {
    return defaultRecorders;
  }
  const { recorderNames } = option;
  if (!Array.isArray(recorderNames)) {
    return defaultRecorders;
  }
  return recorderNames.filter((name): name is string => typeof name === "string");
}

function memberPath(node: ESTree.Node): string[] | undefined {
  if (node.type === "ChainExpression") {
    return memberPath(node.expression);
  }
  if (node.type === "Identifier") {
    return [node.name];
  }
  if (node.type === "MemberExpression") {
    const object = memberPath(node.object);
    return object === undefined ? undefined : [...object, memberName(node) ?? "[]"];
  }
  return undefined;
}

function readsRecorder(
  node: ESTree.Node,
  recorders: ReadonlySet<string>,
  matcher?: string,
): boolean {
  const names = memberPath(node);
  if (names === undefined || names.includes("current")) {
    return false;
  }
  const last = names.at(-1) ?? "";
  return (
    names.some(
      (part, index) => part === "mock" && mockFields.has(names[index + 1] ?? ""),
    ) ||
    ((last === "length" || last === "size") && recorders.has(names.at(-2) ?? "")) ||
    (matcher === "toHaveLength" && recorders.has(last))
  );
}

function polledValue(callback: ESTree.Node | undefined): ESTree.Node | undefined {
  if (!isCallback(callback)) {
    return undefined;
  }
  if (callback.body.type !== "BlockStatement") {
    return callback.body;
  }
  const [statement, ...rest] = callback.body.body;
  if (rest.length > 0 || statement === undefined) {
    return undefined;
  }
  if (statement.type === "ReturnStatement") {
    return statement.argument ?? undefined;
  }
  return statement.type === "ExpressionStatement" ? statement.expression : undefined;
}

function matcherCall(node: ESTree.MemberExpression): ESTree.MemberExpression {
  return node.parent.type === "MemberExpression" && memberName(node) === "not"
    ? node.parent
    : node;
}

function assertsSpy(node: ESTree.Node, matcher: string): boolean {
  const names = memberPath(node);
  return names !== undefined && !names.includes("current") && spyMatchers.test(matcher);
}

function assertsRecorder(
  source: SourceCode,
  node: ESTree.Node,
  recorders: ReadonlySet<string>,
): boolean {
  if (node.type !== "CallExpression" || node.callee.type !== "MemberExpression") {
    return false;
  }
  const matcher = memberName(node.callee) ?? "";
  const subject =
    node.callee.object.type === "MemberExpression" &&
    memberName(node.callee.object) === "not"
      ? node.callee.object.object
      : node.callee.object;
  if (
    subject.type !== "CallExpression" ||
    !matchesImport(imported(source, subject.callee), vitest, "expect")
  ) {
    return false;
  }
  const [target] = subject.arguments;
  return (
    target !== undefined &&
    (assertsSpy(target, matcher) || readsRecorder(target, recorders, matcher))
  );
}

/** Disallow polling spies or request recorders against a deadline with `expect.poll` or `vi.waitFor`. */
export const noUnsignaledPollRule = defineRule({
  meta: {
    type: "problem",
    schema: [
      {
        type: "object",
        properties: {
          recorderNames: {
            type: "array",
            items: { type: "string", minLength: 1 },
            uniqueItems: true,
          },
        },
        additionalProperties: false,
      },
    ],
    defaultOptions: [{ recorderNames: [...defaultRecorders] }],
    docs: {
      description:
        "Disallow deadline-bound polls of spies or request recorders with expect.poll or vi.waitFor.",
    },
    messages: {
      poll:
        "This test polls a spy or recorder against a deadline. Polling a call count or recorder does not signal when the producer has finished. Fix: await the producer directly or complete a `Deferred` from the recording callback.",
    },
  },
  create(context) {
    const recorders = new Set(readRecorderNames(context.options?.[0]));
    const source = context.sourceCode;
    if (!hasImport(source, vitest)) {
      return {};
    }
    return {
      CallExpression(node) {
        if (node.callee.type !== "MemberExpression") {
          return;
        }
        const method = memberName(node.callee);
        if (method !== "poll" && method !== "waitFor") {
          return;
        }
        const poll = method === "poll";
        if (
          !matchesImport(
            imported(source, node.callee.object),
            vitest,
            poll ? "expect" : "vi",
          )
        ) {
          return;
        }
        const value = polledValue(node.arguments[0]);
        if (value === undefined) {
          return;
        }
        const matcher =
          poll && node.parent.type === "MemberExpression"
            ? memberName(matcherCall(node.parent))
            : undefined;
        if (
          readsRecorder(value, recorders, matcher) ||
          (poll
            ? assertsSpy(value, matcher ?? "")
            : assertsRecorder(source, value, recorders))
        ) {
          context.report({ node, messageId: "poll" });
        }
      },
    };
  },
});
