import { i18n, translate } from '@/i18n/i18n'

// Apply branding to catalog text only. Never edit user scripts or interpolated project names.
export const translateProjectSetting: typeof translate = (key, fallback, options) => {
  if (options || !/orca|DEVCREW_|project\.yaml\./i.test(fallback + key)) {
    return translate(key, fallback, options)
  }
  const language = i18n.language?.split('-')[0]
  const ja = language === 'ja'
  const zh = language === 'zh'
  if (key === 'project.yaml.copy') {
    return translate(key, ja ? 'ファイル名をコピー' : zh ? '复制文件名' : fallback)
  }
  if (key === 'project.yaml.retry') {
    return translate(key, ja ? 'ファイル名を再コピー' : zh ? '重新复制文件名' : fallback)
  }
  const label = ja ? 'プロジェクト YAML' : zh ? '项目 YAML' : 'project YAML'
  return translate(key, fallback)
    .replace(/\ban `?orca\.yaml`?/gi, `a ${label}`)
    .replace(/`?orca\.yaml`?/gi, label)
    .replace(/ORCA_(ROOT_PATH|WORKTREE_PATH|WORKSPACE_NAME)/g, 'DEVCREW_$1')
    .replace(/pnpm install cp/g, 'pnpm install && cp')
    .replace(/\borca\b/gi, 'DevCrew')
}
