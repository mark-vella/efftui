import type { SpanProps, TextProps } from "@opentui/react"
import { Predicate } from "effect"
import { Children, Fragment, isValidElement } from "react"
import type { ReactElement, ReactNode } from "react"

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
  <text {...props}>{printable(children)}</text>
)

export const SafeSpan = ({ children, ...props }: Omit<SpanProps, "content">) => (
  <span {...props}>{printable(children)}</span>
)
