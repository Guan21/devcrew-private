import { isSettingsSectionEnabled } from './settings-section-visibility'
import {
  AzureDevOpsIntegrationCard,
  BitbucketIntegrationCard,
  GiteaIntegrationCard,
  GitHubIntegrationCard,
  GitLabIntegrationCard
} from './source-control-integration-cards'
import { JiraIntegrationCard, LinearIntegrationCard } from './task-tracker-integration-cards'
import { useIntegrationProviderStatusRefresh } from './use-integration-provider-status-refresh'
import { translate } from '@/i18n/i18n'
import { getOrcaBuildProfile } from '../../../../shared/corporate-build-profile'
import { getProductDisplayName } from '../../../../shared/product-display-name'
export { getIntegrationsPaneSearchEntries } from './integrations-search'

export function IntegrationsPane(): React.JSX.Element {
  useIntegrationProviderStatusRefresh()
  const productDisplayName = getProductDisplayName()

  return (
    <div className="space-y-5">
      <section className="space-y-3">
        <div className="space-y-1">
          <h3 className="text-sm font-semibold text-foreground">
            {translate('auto.components.settings.IntegrationsPane.298c65ecac', 'Review providers')}
          </h3>
          <p className="text-xs text-muted-foreground">
            {translate(
              'auto.components.settings.IntegrationsPane.1683acbac4',
              'Connect the source hosts {{value0}} can use for pull requests, merge requests, checks, and review status.',
              { value0: productDisplayName }
            )}
          </p>
        </div>
        <div className="space-y-3">
          <GitHubIntegrationCard />
          <GitLabIntegrationCard />
          <BitbucketIntegrationCard />
          <AzureDevOpsIntegrationCard />
          <GiteaIntegrationCard />
        </div>
      </section>

      <section className="space-y-3">
        <div className="space-y-1">
          <h3 className="text-sm font-semibold text-foreground">
            {translate('auto.components.settings.IntegrationsPane.70e885705b', 'Task providers')}
          </h3>
          <p className="text-xs text-muted-foreground">
            {translate(
              'auto.components.settings.IntegrationsPane.3ba07f933b',
              'Connect issue trackers {{value0}} can use to browse tasks and start workspaces with linked context.',
              { value0: productDisplayName }
            )}
          </p>
        </div>
        <div className="space-y-3">
          {getOrcaBuildProfile() === 'corporate' ? (
            <p className="text-xs text-muted-foreground">
              {translate(
                'corporate.integrations.authorization',
                'Jira and Linear require administrator authorization in DevCrew Corporate. Existing credentials are preserved; connection actions are unavailable.'
              )}
            </p>
          ) : (
            <>
              {isSettingsSectionEnabled('linear') && <LinearIntegrationCard />}
              <JiraIntegrationCard />
            </>
          )}
        </div>
      </section>
    </div>
  )
}
