/**
 * Structured diagnostic construction for Effect-first lint rules.
 *
 * Wraps the oxlint `Diagnostic` type with builder helpers.
 *
 * @since 0.1.0
 */
import type {
  Diagnostic as OxlintDiagnostic,
  DiagnosticData,
  Ranged,
} from "@oxlint/plugins";

// ---------------------------------------------------------------------------
// Re-exports
// ---------------------------------------------------------------------------

/**
 * The raw oxlint diagnostic type.
 *
 * @since 0.1.0
 */
export type { OxlintDiagnostic as Diagnostic };

// ---------------------------------------------------------------------------
// Constructors
// ---------------------------------------------------------------------------

/**
 * Create a diagnostic with a message and node location.
 *
 * @since 0.1.0
 */
export const make = (opts: {
  readonly node: Ranged;
  readonly message: string;
  readonly data?: DiagnosticData;
}): OxlintDiagnostic => ({
  node: opts.node,
  message: opts.message,
  data: opts.data,
});
