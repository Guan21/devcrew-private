import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getHarnessStarters = createLocalizedCatalog(() => [
  {
    label: translate('harness.starterFeatureLabel', 'Feature with tests'),
    goal: translate(
      'harness.starterFeatureGoal',
      'Add a case-insensitive name filter to the list.'
    ),
    acceptance: translate(
      'harness.starterFeatureAcceptance',
      'Test partial names, mixed case and no matches. Clearing the filter must restore the original order.'
    ),
    constraints: translate(
      'harness.starterFeatureConstraints',
      'Use the existing list data and controls. Preserve other filters.'
    )
  },
  {
    label: translate('harness.starterRegressionLabel', 'Fix a regression'),
    goal: translate(
      'harness.starterRegressionGoal',
      'Fix pagination so removing the last item on a page returns the user to a valid page.'
    ),
    acceptance: translate(
      'harness.starterRegressionAcceptance',
      'Reproduce the bug with a failing test. Verify the fix on the last page and when the list becomes empty.'
    ),
    constraints: translate(
      'harness.starterRegressionConstraints',
      'Keep the page size and sorting behavior unchanged. Retain the regression test.'
    )
  },
  {
    label: translate('harness.starterRefactorLabel', 'Refactor safely'),
    goal: translate(
      'harness.starterRefactorGoal',
      'Extract the repeated list sorting logic into a single function.'
    ),
    acceptance: translate(
      'harness.starterRefactorAcceptance',
      'Run the same tests before and after extraction. Compare the order of tied values and missing names in both directions.'
    ),
    constraints: translate(
      'harness.starterRefactorConstraints',
      'Preserve the public API and visible behavior. Avoid unrelated cleanup.'
    )
  }
])
