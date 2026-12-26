import * as Predicate from "effect/Predicate"
import { Children, Fragment, isValidElement } from "react"
import type { ReactElement, ReactNode } from "react"

import type { SpanProps, TextProps } from "@opentui/react"

import { displayText } from "./display-text.ts"

const isFragment = (child: ReactNode): child is ReactElement<{ readonly children?: ReactNode }> =>
  isValidElement(child) && child.type === Fragment

const printable = (children: ReactNode): ReactNode =>
  Children.map(children, (child) => {
    if (Predicate.isString(child)) {
      return displayText(child)
    }

    if (isFragment(child)) {
      return printable(child.props.children)
    }

    return child
  })

/**
 * Writes every string child, and every string inside a fragment child, through `displayText`. A component child
 * renders its own text.
 */
export const SafeText = ({ children, ...props }: Omit<TextProps, "content">) => (
  // oxlint-disable-next-line react/forbid-elements -- SafeText is the sanitising wrapper the rule points to, so it renders the <text> forbidden elsewhere
  <text {...props}>{printable(children)}</text>
)

export const SafeSpan = ({ children, ...props }: Omit<SpanProps, "content">) => (
  // oxlint-disable-next-line react/forbid-elements -- SafeSpan is the sanitising wrapper the rule points to, so it renders the <span> forbidden elsewhere
  <span {...props}>{printable(children)}</span>
)
