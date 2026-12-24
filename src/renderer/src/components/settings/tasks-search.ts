import { getOrcaBuildProfile } from '../../../../shared/corporate-build-profile'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from './settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

// Share keywords between the pane and settings-search index.
const getCoreKeywords = createLocalizedCatalog(() => [
  ...translateSearchKeyword('auto.components.settings.tasks.search.2ec54bee51', 'tasks'),
  ...translateSearchKeyword('auto.components.settings.tasks.search.cf0e3e0c2f', 'provider'),
  ...translateSearchKeyword('auto.components.settings.tasks.search.3d81c26d78', 'source'),
  ...translateSearchKeyword('auto.components.settings.tasks.search.c10ac2125e', 'github'),
  ...translateSearchKeyword('auto.components.settings.tasks.search.11f001cdd4', 'gitlab'),
  ...translateSearchKeyword('auto.components.settings.tasks.search.5430396e11', 'jira'),
  ...translateSearchKeyword('auto.components.settings.tasks.search.604d8e4089', 'atlassian'),
  ...translateSearchKeyword('auto.components.settings.tasks.search.44083ae418', 'display'),
  ...translateSearchKeyword('auto.components.settings.tasks.search.58cda6f9c0', 'hide'),
  ...translateSearchKeyword('auto.components.settings.tasks.search.setup', 'setup'),
  ...translateSearchKeyword('auto.components.settings.tasks.search.apiKey', 'api key'),
  ...translateSearchKeyword('auto.components.settings.tasks.search.skill', 'skill'),
  ...translateSearchKeyword('auto.components.settings.tasks.search.connect', 'connect')
])

const getAllKeywords = createLocalizedCatalog(() => [
  ...getCoreKeywords(),
  ...translateSearchKeyword('auto.components.settings.tasks.search.412ec3c702', 'linear')
])

export function getTasksPaneSearchKeywords(profile = getOrcaBuildProfile()): string[] {
  return profile === 'devcrew' ? getCoreKeywords() : getAllKeywords()
}

export function getTasksPaneSearchEntries(profile = getOrcaBuildProfile()) {
  return [
    {
      title: translate('auto.components.settings.tasks.search.5b8e4aace5', 'Task Providers'),
      description:
        profile === 'devcrew'
          ? getTaskVisibilityDescription()
          : translate(
              'auto.components.settings.tasks.search.providersDescription',
              'Connect task providers, install the Linear agent skill, and choose what appears in Tasks.'
            ),
      keywords: getTasksPaneSearchKeywords(profile)
    }
  ]
}

export function getTaskVisibilityDescription(): string {
  return translate(
    'auto.hooks.useSettingsNavigationMetadata.5235c215ca',
    'Choose which task providers appear in the Tasks page and sidebar.'
  )
}
