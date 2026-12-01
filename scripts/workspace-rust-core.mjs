// Cargo rewriting for the Core crate lives in rust.core (scripts/framework-core.mjs); Harness only maps its check reports.

/** check 报告以 rustCore 声明宿主依赖的核心 crate 目录；该 crate 已迁入 framework 时改用共享库路径。 */
export function frameworkCoreReports(reports, usage) {
  return reports.map(report => {
    if (typeof report.rustCore !== 'string') return report;
    const facade = usage.usages.find(item => item.file === report.rustCore + '/Cargo.toml');
    const library = facade?.library ?? usage.libraries.find(item =>
      item.manifests.some(manifest => manifest.kind === 'rust' && manifest.name === report.rustCore) &&
      usage.usages.some(entry => entry.file === 'Cargo.toml' && entry.library === item.path))?.path;
    return library ? { ...report, frameworkCore: '../' + library + '/Cargo.toml' } : report;
  });
}
