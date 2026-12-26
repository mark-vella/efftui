import { defineRule } from "@oxlint/plugins";

import { imported, keyName, matchesImport, memberName } from "../shared/landmines-syntax.ts";
import { constValue, staticValue, unwrap } from "../shared/test-assertions.ts";

import type { ESTree, SourceCode } from "@oxlint/plugins";

const loggers: ReadonlyArray<string> = [
  "log",
  "logDebug",
  "logError",
  "logFatal",
  "logInfo",
  "logTrace",
  "logWarning",
];

function effectMember(source: SourceCode, node: ESTree.Node, name: string): boolean {
  const ref = imported(source, node);
  return (
    matchesImport(ref, ["effect/Effect"], name) || matchesImport(ref, ["effect"], `Effect.${name}`)
  );
}

/** Whether a callee logs its arguments: `Effect.logInfo`, or `Effect.logWithLevel("Info")`. */
function isEffectLogger(source: SourceCode, callee: ESTree.Node): boolean {
  if (callee.type === "CallExpression") {
    return effectMember(source, callee.callee, "logWithLevel");
  }
  return loggers.some((name) => effectMember(source, callee, name));
}

/** The value of `messages.closed` when this file shows `const messages = { closed: ... } as const`. */
function constField(source: SourceCode, node: ESTree.Node): ESTree.Node | undefined {
  if (node.type !== "MemberExpression") {
    return undefined;
  }
  const holder = constValue(source, unwrap(node.object));
  const name = memberName(node);
  if (holder?.type !== "TSAsExpression" || name === undefined) {
    return undefined;
  }
  const { expression, typeAnnotation } = holder;
  const isConst =
    typeAnnotation.type === "TSTypeReference" &&
    typeAnnotation.typeName.type === "Identifier" &&
    typeAnnotation.typeName.name === "const";
  if (!isConst || expression.type !== "ObjectExpression") {
    return undefined;
  }
  const field = expression.properties.find((property) => keyName(property) === name);
  return field?.type === "Property" ? field.value : undefined;
}

/** Whether every value `node` can take is a string this file spells out. */
function isFixedText(source: SourceCode, node: ESTree.Node, seen: ReadonlySet<ESTree.Node>): boolean {
  const current = unwrap(node);
  if (seen.has(current)) {
    return false;
  }
  const next = new Set([...seen, current]);
  if (current.type === "BinaryExpression" && current.operator === "+") {
    return isFixedText(source, current.left, next) && isFixedText(source, current.right, next);
  }
  if (current.type === "ConditionalExpression") {
    return (
      isFixedText(source, current.consequent, next) && isFixedText(source, current.alternate, next)
    );
  }
  const value = constValue(source, current) ?? constField(source, current);
  if (value !== undefined) {
    return isFixedText(source, value, next);
  }
  return typeof staticValue(source, current)?.value === "string";
}

/**
 * Require a fixed string as the message of `Effect.log*`. A logger's allow-list checks annotation
 * fields. Text built into the message goes past it, so it can carry personal data into the logs.
 *
 * A string literal passes. So does text that can only be literals of this file: a `const` that
 * holds one, a field of an object literal marked `as const`, two joined with `+`, or a conditional
 * between them.
 *
 * Not reported, on purpose:
 * - every argument after the message, since syntax cannot tell a cause from another value. So
 *   `Effect.logInfo("signed in", { email })` passes;
 * - a logger passed as a function (`Effect.tap(Effect.logInfo)`), which logs what it is given;
 * - values passed to `Effect.annotateLogs`, which the allow-list does check, and `Console.*`;
 * - a constant from another file is reported, since this file does not show its value.
 */
export const noDynamicLogMessageRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Require a string literal as the message of `Effect.log*`; put values in `Effect.annotateLogs`, where a logger can check each field.",
    },
    messages: {
      dynamicMessage:
        "This log message is not a string literal, so it can carry personal data past the logger's field allow-list. Fix: log a fixed message, and attach values with `Effect.annotateLogs({ ... })`. A cause can follow the message.",
    },
  },
  create(context) {
    const source = context.sourceCode;
    return {
      CallExpression(node) {
        const [message] = node.arguments;
        if (message === undefined || !isEffectLogger(source, node.callee)) {
          return;
        }
        if (!isFixedText(source, message, new Set())) {
          context.report({ node: message, messageId: "dynamicMessage" });
        }
      },
    };
  },
});
