import path from 'node:path';

// Compatibility for catalog snapshots published before adapter-owned detection.
const tauriOptions = {
  system_tray: 'system-tray', system_notification: 'system-notifications', autostart: 'autostart',
  about_page: 'about', sponsor_page: 'sponsor', single_instance: 'single-instance',
  deep_link: 'deep-link', global_shortcut: 'global-shortcut',
};

function tauri({ cargoFacts, configPath, files }) {
  const profile = files.readText('docs/GUI_APP_PROFILE.md');
  const block = profile?.match(/```gui-initialization-config[ \t]*\r?\n([\s\S]*?)\r?\n```/u)?.[1] ?? '';
  const selection = new Set(['tauri.adapter']);
  for (const [, key] of block.matchAll(/^([a-z_]+)\s*[:=]\s*enabled\s*$/gmu)) {
    if (Object.hasOwn(tauriOptions, key)) selection.add('tauri.' + tauriOptions[key]);
  }
  const reason = !cargoFacts.interfaces.includes('gui') || !configPath
    ? '需要 Harness Cargo 工作区接口元数据及宿主配置'
    : profile === null ? '缺少 docs/GUI_APP_PROFILE.md 中的 Tauri 桌面配置' : undefined;
  return { selection: [...selection], targets: cargoFacts.platforms, ...(reason ? { reason } : {}) };
}

function nsh({ cargoFacts, configPath, directory, files }) {
  const config = configPath ? files.readJson(configPath) : null;
  const targets = cargoFacts.list('nsh-targets');
  const selection = ['desktop', 'mobile', 'web', 'tui'].filter(name => targets.includes(name)).map(name => 'nsh.' + name);
  if (selection.includes('nsh.desktop')) {
    if (config?.singleInstance === true) selection.push('nsh.single-instance');
    if (cargoFacts.projectId && Array.isArray(config?.schemes) &&
        config.schemes.includes('app-' + cargoFacts.projectId.replaceAll('_', '-'))) selection.push('nsh.deep-link');
    if (config?.application?.quitMode === 'explicit') selection.push('nsh.tray');
    if (files.mark(path.posix.join(directory, 'about.tsx'))) selection.push('nsh.about');
    if (files.mark(path.posix.join(directory, 'sponsor.tsx'))) selection.push('nsh.sponsor');
  }
  const ready = configPath && selection.length && cargoFacts.interfaces.includes('nsh');
  return { selection, targets: cargoFacts.platforms, ...(ready ? {} : {
    reason: '需要 Harness Cargo 工作区接口元数据及宿主配置，并声明 NSH 目标',
  }) };
}

export const legacyDesktopDetectors = new Map([['tauri.adapter', tauri], ['nsh.adapter', nsh]]);
