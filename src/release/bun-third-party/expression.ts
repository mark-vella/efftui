import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Option from "effect/Option"

export type LicenceToken = { readonly id: string; readonly exception: boolean }

type Parsed = { readonly tokens: Array.NonEmptyReadonlyArray<LicenceToken>; readonly next: number }

const closers = /^(?:\s|\*\/|-->|["'],?|\\n)*$/

const lex = (text: string) => {
  const matches = Array.fromIterable(text.matchAll(/\s*([()/]|[A-Za-z0-9]+(?:[.:-][A-Za-z0-9]+)*\+?)/gy))

  return {
    lexemes: Array.map(matches, (match) => match[1] ?? ""),
    rest: text.slice(
      Function.pipe(
        matches,
        Array.last,
        Option.match({ onNone: () => 0, onSome: (last) => last.index + last[0].length }),
      ),
    ),
  }
}

const isWord = (lexeme: string | undefined, ...words: ReadonlyArray<string>) =>
  lexeme !== undefined && Array.contains(words, lexeme.toUpperCase())

const isIdentifier = (lexeme: string | undefined): lexeme is string =>
  lexeme !== undefined && /^[A-Za-z0-9]/.test(lexeme) && !isWord(lexeme, "AND", "OR", "WITH")

const term = (lexemes: ReadonlyArray<string>, at: number): Option.Option<Parsed> => {
  const first = lexemes[at]

  if (first === "(") {
    return expression(lexemes, at + 1).pipe(
      Option.filter((inner) => lexemes[inner.next] === ")"),
      Option.map((inner) => ({ tokens: inner.tokens, next: inner.next + 1 })),
    )
  }

  if (!isIdentifier(first)) {
    return Option.none()
  }

  const exception = lexemes[at + 2]

  return isWord(lexemes[at + 1], "WITH") && isIdentifier(exception)
    ? Option.some({
        tokens: [
          { id: first, exception: false },
          { id: exception, exception: true },
        ],
        next: at + 3,
      })
    : Option.some({ tokens: [{ id: first, exception: false }], next: at + 1 })
}

const expression = (lexemes: ReadonlyArray<string>, at: number): Option.Option<Parsed> =>
  Option.gen(function* () {
    const left = yield* term(lexemes, at)
    const operator = lexemes[left.next]

    if (operator !== "/" && !isWord(operator, "AND", "OR")) {
      return left
    }

    const right = yield* expression(lexemes, left.next + 1)

    return { tokens: Array.appendAll(left.tokens, right.tokens), next: right.next }
  })

/**
 * The identifiers of a whole SPDX expression, with whether each follows `WITH`, or none when any part of the statement
 * is not one. Reads operators in either case, the `/` of older crate metadata as `OR` and an opening quote, and accepts
 * after the expression only whitespace, the end of a C or HTML comment, a quote, with the comma that follows it in a list
 * of strings, and a string literal's escaped `\n`.
 */
export const licenceIds = (statement: string): Option.Option<Array.NonEmptyReadonlyArray<LicenceToken>> => {
  const { lexemes, rest } = lex(statement.replace(/^\s*["']/, ""))

  return expression(lexemes, 0).pipe(
    Option.filter((parsed) => parsed.next === lexemes.length && closers.test(rest)),
    Option.map((parsed) => parsed.tokens),
  )
}

/** The licence identifiers of an SPDX expression, without the exceptions after `WITH`; none when it is unreadable. */
export const licencesOf = (statement: string): ReadonlyArray<string> =>
  Option.match(licenceIds(statement), {
    onNone: () => [],
    onSome: (tokens) =>
      Function.pipe(
        tokens,
        Array.filter((token) => !token.exception),
        Array.map((token) => token.id),
      ),
  })
