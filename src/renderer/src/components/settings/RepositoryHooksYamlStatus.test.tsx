// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { i18n } from '@/i18n/i18n'
import { getLocalHookFields } from './repository-hook-settings-draft'
import { RepositoryHooksYamlStatus } from './RepositoryHooksYamlStatus'
import { translateProjectSetting } from './translate-project-setting'

afterEach(async () => {
  cleanup()
  vi.unstubAllGlobals()
  await i18n.changeLanguage('en')
})

it('uses the correct article when replacing the legacy filename in English', () => {
  expect(translateProjectSetting('project.yaml.example', 'Add an `orca.yaml` file')).toBe(
    'Add a project YAML file'
  )
})

it.each([
  ['en', 'Copy filename', 'project YAML'],
  ['zh', '复制文件名', '项目 YAML'],
  ['ja', 'ファイル名をコピー', 'プロジェクト YAML']
])(
  'keeps project settings branded and copies the compatible filename in %s',
  async (locale, button, label) => {
    await i18n.changeLanguage(locale)
    const writeClipboardText = vi
      .fn()
      .mockRejectedValueOnce(new Error('clipboard unavailable'))
      .mockResolvedValue(undefined)
    vi.stubGlobal('api', { ui: { writeClipboardText } })
    const setup = 'echo "$ORCA_ROOT_PATH/orca.yaml"'
    const { container } = render(
      <RepositoryHooksYamlStatus
        yamlState="loaded"
        yamlHooks={{ scripts: { setup } }}
        copiedTemplate={false}
        onCopyTemplate={vi.fn()}
      />
    )
    expect(container.querySelector('pre')?.textContent).toContain(setup)
    expect(container.querySelector('p')?.textContent).toContain(label)
    const copy = screen.getByRole('button', { name: button })
    fireEvent.click(copy)
    await vi.waitFor(() => expect(copy.textContent).not.toBe(button))
    fireEvent.click(copy)
    await vi.waitFor(() =>
      expect(writeClipboardText.mock.calls).toEqual([['orca.yaml'], ['orca.yaml']])
    )
    const [start, archive] = getLocalHookFields()
    expect(start.placeholder).toContain('$DEVCREW_ROOT_PATH')
    expect(start.placeholder).toContain('$DEVCREW_WORKTREE_PATH')
    expect(archive.placeholder).toContain('$DEVCREW_WORKSPACE_NAME')
  }
)
