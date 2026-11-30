
export function describeWorkspaceProject(root, record) {
  const { project, purpose, verified } = record;
  const components = verified.map(report => {
    const component = report.workspace;
    if (!component || !Array.isArray(component.technologies) || !component.technologies.length ||
        !Array.isArray(component.development) || !component.development.length) {
      throw new Error(report.capability + ' 的 check 应提供 workspace 技术栈和开发入口数组');
    }
    return component;
  });
  return {
    id: project.projectId,
    directory: project.projectId,
    name: project.nameZh,
    purpose,
    technologies: [...new Set(components.flatMap(component => component.technologies))],
    targetPlatforms: project.targetPlatforms,
    development: components.flatMap(component => component.development),
  };
}
