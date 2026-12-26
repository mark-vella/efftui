import { eslintCompatPlugin } from "@oxlint/plugins";

import { globalDataRule } from "./rules/global-data.ts";
import { hoistSchemaCompileRule } from "./rules/hoist-schema-compile.ts";
import { noArrayFilterMapRule } from "./rules/no-array-filter-map.ts";
import { noChainedTypeAssertionsRule } from "./rules/no-chained-type-assertions.ts";
import { noConditionalEmptyObjectSpreadRule } from "./rules/no-conditional-empty-object-spread.ts";
import { noCrossPackageInternalsRule } from "./rules/no-cross-package-internals.ts";
import { noDisabledTypeAssertionRulesRule } from "./rules/no-disabled-type-assertion-rules.ts";
import { noDynamicLogMessageRule } from "./rules/no-dynamic-log-message.ts";
import { noEagerAcquireRule } from "./rules/no-eager-acquire.ts";
import { noEffectRunInTestsRule } from "./rules/no-effect-run-in-tests.ts";
import { noExistenceOnlyTestsRule } from "./rules/no-existence-only-tests.ts";
import { noFixedWaitInTestsRule } from "./rules/no-fixed-wait-in-tests.ts";
import { noFlakeMaskingRule } from "./rules/no-flake-masking.ts";
import { noGlobalWritesInTestsRule } from "./rules/no-global-writes-in-tests.ts";
import { noHandRolledHexRule } from "./rules/no-hand-rolled-hex.ts";
import { noInlineDisableRule } from "./rules/no-inline-disable.ts";
import { noInstanceofRule } from "./rules/no-instanceof.ts";
import { noKnownValueWideningRule } from "./rules/no-known-value-widening.ts";
import { noLayerMockRule } from "./rules/no-layer-mock.ts";
import { noManagedRuntimeInEffectRule } from "./rules/no-managed-runtime-in-effect.ts";
import { noManualEffectErrorTagRule } from "./rules/no-manual-effect-error-tag.ts";
import { noManualTagComparisonRule } from "./rules/no-manual-tag-comparison.ts";
import { noManualTaggedConstructionRule } from "./rules/no-manual-tagged-construction.ts";
import { noManualTaggedTypeRule } from "./rules/no-manual-tagged-type.ts";
import { noModuleMockingRule } from "./rules/no-module-mocking.ts";
import { noObjectParametersRule } from "./rules/no-object-parameters.ts";
import { noOnlyTestsRule } from "./rules/no-only-tests.ts";
import { noPerCallCacheConstructionRule } from "./rules/no-per-call-cache-construction.ts";
import { noPointFreeLogRule } from "./rules/no-point-free-log.ts";
import { noRawRuntimeInputRule } from "./rules/no-raw-runtime-input.ts";
import { noReduceAccumulatorCopyRule } from "./rules/no-reduce-accumulator-copy.ts";
import { noReflectApplyRule } from "./rules/no-reflect-apply.ts";
import { noReflectGetRule } from "./rules/no-reflect-get.ts";
import { noRunCollectOnUnboundedStreamRule } from "./rules/no-run-collect-on-unbounded-stream.ts";
import { noRuntimeTypeofRule } from "./rules/no-runtime-typeof.ts";
import { noServiceConstructorImportsRule } from "./rules/no-service-constructor-imports.ts";
import { noServiceParametersRule } from "./rules/no-service-parameters.ts";
import { noForbiddenTermInSymbolNamesRule } from "./rules/no-shape-in-symbol-names.ts";
import { noSourceTextAssertionsRule } from "./rules/no-source-text-assertions.ts";
import { noStaticEffectServiceForwardersRule } from "./rules/no-static-effect-service-forwarders.ts";
import { noTautologicalAssertionsRule } from "./rules/no-tautological-assertions.ts";
import { noTestCodeInSrcRule } from "./rules/no-test-code-in-src.ts";
import { noUnboundedConcurrencyRule } from "./rules/no-unbounded-concurrency.ts";
import { noUnboundedRetryRule } from "./rules/no-unbounded-retry.ts";
import { noUndeclaredPackageImportRule } from "./rules/no-undeclared-package-import.ts";
import { noUnknownParametersRule } from "./rules/no-unknown-parameters.ts";
import { noUnknownReturnsRule } from "./rules/no-unknown-returns.ts";
import { noUnknownTypeAliasesRule } from "./rules/no-unknown-type-aliases.ts";
import { noUnsafeDictionaryTypeRule } from "./rules/no-unsafe-dictionary-type.ts";
import { noUnsignaledPollRule } from "./rules/no-unsignaled-poll.ts";
import { noWidenThenAssertRule } from "./rules/no-widen-then-assert.ts";
import { preferEffectMatchRule } from "./rules/prefer-effect-match.ts";
import { preferTaggedErrorHandlingRule } from "./rules/prefer-tagged-error-handling.ts";
import { repeatedSwitchesRule } from "./rules/repeated-switches.ts";
import { requireCauseWhenNarrowingRule } from "./rules/require-cause-when-narrowing.ts";
import { requireEffectTestAssertionRule } from "./rules/require-effect-test-assertion.ts";
import { requireForceKillAfterRule } from "./rules/require-force-kill-after.ts";
import { requireReadableSpacingRule } from "./rules/require-readable-spacing.ts";
import { requireSafetyCommentForTypeAssertionRule } from "./rules/require-safety-comment-for-type-assertion.ts";
import { requireUseEffectArgumentsRule } from "./rules/require-use-effect-arguments.ts";
import { taggedErrorNoMessageOnlyRule } from "./rules/tagged-error-no-message-only.ts";
import { throwInEffectGenRule } from "./rules/throw-in-effect-gen.ts";

/** The project's Oxlint rules: anti-slop checks, Effect architecture checks, and test hygiene. */
const effectrcPlugin = eslintCompatPlugin({
	meta: { name: "effectrc" },
	rules: {
		"global-data": globalDataRule,
		"hoist-schema-compile": hoistSchemaCompileRule,
		"no-array-filter-map": noArrayFilterMapRule,
		"no-chained-type-assertions": noChainedTypeAssertionsRule,
		"no-conditional-empty-object-spread": noConditionalEmptyObjectSpreadRule,
		"no-cross-package-internals": noCrossPackageInternalsRule,
		"no-disabled-type-assertion-rules": noDisabledTypeAssertionRulesRule,
		"no-dynamic-log-message": noDynamicLogMessageRule,
		"no-eager-acquire": noEagerAcquireRule,
		"no-effect-run-in-tests": noEffectRunInTestsRule,
		"no-existence-only-tests": noExistenceOnlyTestsRule,
		"no-fixed-wait-in-tests": noFixedWaitInTestsRule,
		"no-flake-masking": noFlakeMaskingRule,
		"no-global-writes-in-tests": noGlobalWritesInTestsRule,
		"no-hand-rolled-hex": noHandRolledHexRule,
		"no-inline-disable": noInlineDisableRule,
		"no-instanceof": noInstanceofRule,
		"no-known-value-widening": noKnownValueWideningRule,
		"no-layer-mock": noLayerMockRule,
		"no-managed-runtime-in-effect": noManagedRuntimeInEffectRule,
		"no-manual-effect-error-tag": noManualEffectErrorTagRule,
		"no-manual-tag-comparison": noManualTagComparisonRule,
		"no-manual-tagged-construction": noManualTaggedConstructionRule,
		"no-manual-tagged-type": noManualTaggedTypeRule,
		"no-module-mocking": noModuleMockingRule,
		"no-object-parameters": noObjectParametersRule,
		"no-only-tests": noOnlyTestsRule,
		"no-per-call-cache-construction": noPerCallCacheConstructionRule,
		"no-point-free-log": noPointFreeLogRule,
		"no-raw-runtime-input": noRawRuntimeInputRule,
		"no-reduce-accumulator-copy": noReduceAccumulatorCopyRule,
		"no-reflect-apply": noReflectApplyRule,
		"no-reflect-get": noReflectGetRule,
		"no-run-collect-on-unbounded-stream": noRunCollectOnUnboundedStreamRule,
		"no-runtime-typeof": noRuntimeTypeofRule,
		"no-service-constructor-imports": noServiceConstructorImportsRule,
		"no-service-parameters": noServiceParametersRule,
		"no-shape-in-symbol-names": noForbiddenTermInSymbolNamesRule,
		"no-source-text-assertions": noSourceTextAssertionsRule,
		"no-static-effect-service-forwarders": noStaticEffectServiceForwardersRule,
		"no-tautological-assertions": noTautologicalAssertionsRule,
		"no-test-code-in-src": noTestCodeInSrcRule,
		"no-unbounded-concurrency": noUnboundedConcurrencyRule,
		"no-unbounded-retry": noUnboundedRetryRule,
		"no-undeclared-package-import": noUndeclaredPackageImportRule,
		"no-unknown-parameters": noUnknownParametersRule,
		"no-unknown-returns": noUnknownReturnsRule,
		"no-unknown-type-aliases": noUnknownTypeAliasesRule,
		"no-unsafe-dictionary-type": noUnsafeDictionaryTypeRule,
		"no-unsignaled-poll": noUnsignaledPollRule,
		"no-widen-then-assert": noWidenThenAssertRule,
		"prefer-effect-match": preferEffectMatchRule,
		"prefer-tagged-error-handling": preferTaggedErrorHandlingRule,
		"repeated-switches": repeatedSwitchesRule,
		"require-cause-when-narrowing": requireCauseWhenNarrowingRule,
		"require-effect-test-assertion": requireEffectTestAssertionRule,
		"require-force-kill-after": requireForceKillAfterRule,
		"require-readable-spacing": requireReadableSpacingRule,
		"require-safety-comment-for-type-assertion": requireSafetyCommentForTypeAssertionRule,
		"require-use-effect-arguments": requireUseEffectArgumentsRule,
		"tagged-error-no-message-only": taggedErrorNoMessageOnlyRule,
		"throw-in-effect-gen": throwInEffectGenRule,
	},
});

export default effectrcPlugin;
