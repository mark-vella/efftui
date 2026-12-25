import { eslintCompatPlugin } from "@oxlint/plugins"

import { noAliasedServiceConstructorImportsRule } from "./rules/no-aliased-service-constructor-imports.ts"
import { noAppActorImportRule } from "./rules/no-app-actor-import.ts"
import { noManualEffectRunInTestsRule } from "./rules/no-manual-effect-run-in-tests.ts"
import { noNestedYieldRule } from "./rules/no-nested-yield.ts"
import { noNonAsciiStringRawRule } from "./rules/no-non-ascii-string-raw.ts"
import { noPrivateConfigProviderInTestsRule } from "./rules/no-private-config-provider-in-tests.ts"
import { noRawTextElementsRule } from "./rules/no-raw-text-elements.ts"
import { noRawTimersRule } from "./rules/no-raw-timers.ts"
import { taggedErrorMessageRule } from "./rules/tagged-error-message.ts"
import { viewBoundariesRule } from "./rules/view-boundaries.ts"

const efftuiPlugin = eslintCompatPlugin({
  meta: { name: "efftui" },
  rules: {
    "no-aliased-service-constructor-imports": noAliasedServiceConstructorImportsRule,
    "no-app-actor-import": noAppActorImportRule,
    "no-manual-effect-run-in-tests": noManualEffectRunInTestsRule,
    "no-nested-yield": noNestedYieldRule,
    "no-non-ascii-string-raw": noNonAsciiStringRawRule,
    "no-private-config-provider-in-tests": noPrivateConfigProviderInTestsRule,
    "no-raw-text-elements": noRawTextElementsRule,
    "no-raw-timers": noRawTimersRule,
    "tagged-error-message": taggedErrorMessageRule,
    "view-boundaries": viewBoundariesRule
  }
})

export default efftuiPlugin
